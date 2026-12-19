import { flushVisagoProgress } from "./visago-progress";
import { nanoid } from "nanoid";
import Repository from "../../lib/repository";
import { visagoClient, type VisagoOrder, type VisagoPassport } from "../../lib/visago-client";
import { onIntegrationChanged } from "../../lib/integration-settings";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import type { PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import { STANDARD_PLUGIN_ID, type StandardPluginData } from "../../../shared/modules/order/plugins/standard.manifest";
import { applyVisaStatusUpdate } from "../account-pool/visa-status.service";
import { appendRemark } from "../order/order.service";

const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
const accountRepo: Repository<PoolAccountEntity> = Repository.instance("AccountPool");
const seqRepo: Repository<{ id: string; value: string }> = Repository.instance("SyncSeq");

const CURSOR_ID = "visago";
/** 第一次跑只回看这么久，避免把几年前的死单全导进来 */
const LOOKBACK_MS = 30 * 86400_000;
/** 每次同步回看 24 小时重叠窗口（external_id 去重），兜住状态变更或偶发写入失败 */
const OVERLAP_MS = 24 * 60 * 60 * 1000;

const SCHENGEN = new Set([
    "DE", "NL", "IT", "CH", "NO", "SE", "DK", "FI", "IS", "AT", "BE", "PT",
    "GR", "CZ", "PL", "HU", "HR", "SK", "SI", "LT", "LV", "EE", "MT", "LU",
]);

/** VisaGo 用 ISO 国家码，这里用 fr / schengen / es 这套 */
function visaTypeOf(countryCode: string | undefined): string | null {
    const c = String(countryCode || "").toUpperCase();
    if (c === "FR") return "fr";
    if (c === "ES") return "es";
    if (SCHENGEN.has(c)) return "schengen";
    return null;
}

function passportName(p: VisagoPassport): string {
    const last = String(p.last_name || "").trim();
    const first = String(p.first_name || "").trim();
    if (!last && !first) return "";
    // 中文姓名姓在前，其余按「名 姓」拼
    return /[\u4e00-\u9fa5]/.test(last + first) ? `${last}${first}` : [first, last].filter(Boolean).join(" ");
}

function customerVisaTypeOf(raw: unknown): string {
    const v = String(raw || "").trim();
    if (!v) return "旅游";
    if (/商务|business/i.test(v)) return "商务";
    if (/探亲|访友|family|visit/i.test(v)) return "探亲访友";
    if (/旅游|tourist|tourism/i.test(v)) return "旅游";
    return v;
}

function buildAppointmentNote(o: VisagoOrder): string {
    const dates = (o.appointment_dates || []).filter(Boolean);
    const noteParts: string[] = [];
    if (o.appointment_city) noteParts.push(`预期位置：${o.appointment_city}`);
    if (dates.length > 0) noteParts.push(`递签日期：${dates.join("、")}`);
    if (o.travel_date) noteParts.push(`出行日期：${o.travel_date}${o.trip_days ? `（${o.trip_days} 天）` : ""}`);
    if (o.appointment_note) noteParts.push(o.appointment_note);
    return noteParts.join("\n").trim();
}

function buildOrderFields(o: VisagoOrder): Parameters<typeof orderRepo.insert>[0] {
    const customerVisaType = customerVisaTypeOf((o as any).visa);
    const customers = (o.passports || [])
        .map((p, i) => ({
            id: nanoid(8),
            customer_id: null,
            // 主申请人用订单上的中文名：护照里的 first/last 拼出来是全大写拼音
            name: (i === 0 ? String(o.customer_name || "").trim() : "") || passportName(p),
            visa_type: customerVisaType,
            departure: o.origin_code === "UK" ? "英国" : "中国",
            destination: o.country_name || null,
        }))
        .filter((c) => c.name);

    const orderName = `${o.country_name || "签证"}-${o.customer_name || customers[0]?.name || "未命名"}`;
    const draft = {
        order_name: orderName,
        price: typeof o.total === "number" ? o.total : null,
        currency: o.origin_code === "UK" ? "GBP" : "CNY",
        customers,
        raw: null,
    };

    const appointmentNote = buildAppointmentNote(o);

    const std: StandardPluginData = {
        draft,
        stageNotes: appointmentNote ? { appointment: appointmentNote } : undefined,
    };

    return {
        order_name: orderName,
        source: "visago" as const,
        external_id: o.id,
        chat_id: "",
        private_chat_id: "",
        customer_id: "",
        customer_name: o.customer_name || customers[0]?.name || "",
        customer_remark: o.customer_phone || "",
        agent_ids: [],
        visa_type: visaTypeOf(o.country_code) || "",
        status: "active",
        remarks: [
            {
                id: nanoid(6),
                time: Date.now(),
                content: `【VisaGo】订单 ${o.id} 自动同步创建`,
                source: "manual" as const,
            },
        ],
        data: {
            [STANDARD_PLUGIN_ID]: std,
            ...(appointmentNote ? { _visago_appointment_note: appointmentNote } : {}),
        },
    } as Parameters<typeof orderRepo.insert>[0];
}

async function syncExistingVisagoOrder(existing: OrderEntity, o: VisagoOrder): Promise<boolean> {
    if (existing.delete_time) return false;
    let changed = false;

    // 1. 增量同步预约偏好备注（appointment_city / appointment_dates / appointment_note），避免覆盖人工编辑
    const hasApptFields =
        Boolean(String(o.appointment_city || "").trim()) ||
        (o.appointment_dates || []).filter(Boolean).length > 0 ||
        Boolean(String(o.appointment_note || "").trim());
    const nextVisagoNote = buildAppointmentNote(o);
    if (hasApptFields && nextVisagoNote) {
        const std = (existing.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData;
        const curNote = String(std.stageNotes?.appointment || "").trim();
        const prevSynced = String((existing.data as any)?._visago_appointment_note || "").trim();

        if (curNote !== nextVisagoNote && prevSynced !== nextVisagoNote) {
            let mergedNote: string;
            if (!curNote || curNote === prevSynced) {
                mergedNote = nextVisagoNote;
            } else if (prevSynced && curNote.includes(prevSynced)) {
                mergedNote = curNote.replace(prevSynced, nextVisagoNote);
            } else if (!curNote.includes(nextVisagoNote)) {
                mergedNote = `${curNote}\n[VisaGo 更新]\n${nextVisagoNote}`;
            } else {
                mergedNote = curNote;
            }

            const nextData = {
                ...(existing.data || {}),
                [STANDARD_PLUGIN_ID]: {
                    ...std,
                    stageNotes: {
                        ...(std.stageNotes || {}),
                        appointment: mergedNote,
                    },
                },
                _visago_appointment_note: nextVisagoNote,
            };
            await orderRepo.update({ id: existing.id }, { data: nextData, update_time: Date.now() });
            changed = true;
        }
    }

    const visagoStatus = String(o.status || "").trim().toLowerCase();

    // 2. VisaGo 已完结/已交付：自动推进未归档且无异常提醒的办签账号至 completed
    if (!existing.cancelled_at && (visagoStatus === "completed" || visagoStatus === "delivered")) {
        const accounts = await accountRepo.find({ order_id: existing.id }, { limit: 200 });
        const targets = accounts.filter(
            (acc) => !acc.archived && !acc.delete_time && acc.visa_status !== "completed" && !acc.visa_alert,
        );
        for (const acc of targets) {
            const res = await applyVisaStatusUpdate(acc.id, {
                status: "completed",
                syncToVisago: false,
                source: "auto",
                summary: "VisaGo 状态已完结，自动同步",
                matched_by: "rule",
            });
            if (res.updated) changed = true;
        }
    }

    // 3. VisaGo 已取消：追加去重提醒备注，交由人工确认是否同步取消评估台订单
    if (visagoStatus === "cancelled" && !existing.cancelled_at) {
        const hasCancelRemark = (existing.remarks || []).some((r) =>
            String(r?.content || "").includes("[VisaGo 取消]"),
        );
        if (!hasCancelRemark) {
            await appendRemark(
                existing.id,
                "[VisaGo 取消] 客户/管理员已在 VisaGo 取消此订单，请确认是否同步取消评估台订单",
                "auto",
            );
            changed = true;
        }
    }

    return changed;
}

let syncRunning = false;

export async function syncVisagoOrders(): Promise<{ created: number; updated: number; scanned: number }> {
    if (syncRunning || !visagoClient.isConfigured()) return { created: 0, updated: 0, scanned: 0 };
    syncRunning = true;
    try {
        const orders = await visagoClient.listOrders();
        if (orders.length === 0) return { created: 0, updated: 0, scanned: 0 };

        const cursorRow = await seqRepo.findOne({ id: CURSOR_ID });
        const since = Number(cursorRow?.value || 0);
        const cutoff = since > 0 ? Math.max(0, since - OVERLAP_MS) : Date.now() - LOOKBACK_MS;

        const existingVisagoOrders = await orderRepo.find({ source: "visago" }, { limit: 2000 });
        const existingByExternalId = new Map<string, OrderEntity>();
        for (const eo of existingVisagoOrders) {
            if (eo.external_id) existingByExternalId.set(eo.external_id, eo);
        }

        let latest = since;
        let created = 0;
        let updated = 0;
        let hadError = false;
        for (const o of orders) {
            if (!o.id) continue;
            const t = Number(o.create_time) || 0;
            try {
                const existing =
                    existingByExternalId.get(o.id) ||
                    (t >= cutoff ? await orderRepo.findOne({ external_id: o.id }) : null);
                if (existing) {
                    const didUpdate = await syncExistingVisagoOrder(existing, o);
                    if (didUpdate) updated++;
                    if (t >= cutoff) latest = Math.max(latest, t);
                    continue;
                }
                if (t < cutoff) continue;
                // 已取消的单没有作业价值，别在 EA 里留一条垃圾
                if (String(o.status || "").trim().toLowerCase() === "cancelled") continue;

                const order = await orderRepo.insert(buildOrderFields(o));
                const { tryAutomationEvent } = await import("../job/event-bus");
                void tryAutomationEvent(order.id, "order_created");
                void tryAutomationEvent(order.id, "visago_synced");
                const { emitEvent } = await import("../automation/automation.service");
                void emitEvent({
                    type: "visago.order_created",
                    source: "visago",
                    order_id: order.id,
                    dedupe_key: "visago:order:" + o.id,
                    payload: { order_id: order.id, visago_id: o.id },
                }).catch(() => {});
                latest = Math.max(latest, t);
                created++;
            } catch (e) {
                hadError = true;
                console.error(`[visago] 同步订单 ${o.id} 失败:`, e);
            }
        }

        if (!hadError && latest > since) {
            if (cursorRow) await seqRepo.update({ id: CURSOR_ID }, { value: String(latest) });
            else await seqRepo.insert({ id: CURSOR_ID, value: String(latest) });
        }
        if (created > 0 || updated > 0) console.log(`[visago] 新建 ${created} 个订单，增量更新 ${updated} 个订单`);
        return { created, updated, scanned: orders.length };
    } finally {
        syncRunning = false;
    }
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startVisagoSync(): void {
    if (timer) return;
    if (!visagoClient.isConfigured()) {
        console.log("[visago] 未配置，跳过订单同步");
        return;
    }
    const ms = visagoClient.intervalMs();
    void flushVisagoProgress();
    void syncVisagoOrders().catch((e) => console.error("[visago] 首次同步失败", e));
    timer = setInterval(() => {
        void flushVisagoProgress();
        void syncVisagoOrders().catch((e) => console.error("[visago] 同步失败", e));
    }, ms);
    console.log(`[visago] 订单同步已启动（interval=${ms}ms）`);
}

export function stopVisagoSync(): void {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
}

export function restartVisagoSync(): void {
    stopVisagoSync();
    startVisagoSync();
}

onIntegrationChanged((id) => {
    if (id === "visago") restartVisagoSync();
});
