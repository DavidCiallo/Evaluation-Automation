import Repository from "../../lib/repository";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import type { ConfirmationEntity } from "../../../shared/modules/confirmation/confirmation.entity";
import type { PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import { evaluateStoredForms } from "../form/form-check";
import {
    outputGaps,
    isRegistrationDone,
    isVisaStatusReady,
    visaProgressLabel,
} from "../../../shared/modules/account-pool/account-pool.entity";
import {
    ORDER_STAGES,
    ORDER_REQUIREMENT_LABEL,
    type OrderStageView,
    type OrderRequirementView,
    type OrderRequirementKey,
    type OrderStageId,
    type OrderStageState,
    type StageWaiver,
} from "../../../shared/modules/order/stage";
import {
    STANDARD_PLUGIN_ID,
    type StandardPluginData,
    type OrderCustomerInfo,
    type FormAssignment,
} from "../../../shared/modules/order/plugins/standard.manifest";

const confirmationRepo: Repository<ConfirmationEntity> = Repository.instance("Confirmation");
const accountPoolRepo: Repository<PoolAccountEntity> = Repository.instance("AccountPool");

export type StageWaivers = Partial<Record<OrderStageId, StageWaiver>>;

export function getStageWaivers(order: OrderEntity): StageWaivers {
    const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
    return (std.stageWaivers || {}) as StageWaivers;
}

function stdData(order: OrderEntity): StandardPluginData {
    return (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
}

function effectiveCustomers(order: OrderEntity): OrderCustomerInfo[] {
    const std = stdData(order);
    return std.draft?.customers || std.confirmed?.customers || [];
}

const REQUIRED_CUSTOMER_FIELDS: Array<{ key: keyof OrderCustomerInfo; label: string }> = [
    { key: "name", label: "姓名" },
    { key: "visa_type", label: "签证类型" },
    { key: "departure", label: "出发地" },
    { key: "destination", label: "目的地" },
];

async function evalRequirement(
    key: OrderRequirementKey,
    ctx: { order: OrderEntity; accounts: PoolAccountEntity[]; confirmations: ConfirmationEntity[] },
): Promise<OrderRequirementView> {
    const { order, accounts, confirmations } = ctx;
    const customers = effectiveCustomers(order);
    const base = { key, label: ORDER_REQUIREMENT_LABEL[key] };
    const done = (met: boolean, detail: string | null = null): OrderRequirementView => ({ ...base, met, detail });

    switch (key) {
        case "customers_present": {
            return customers.length > 0 ? done(true) : done(false, "尚无客户名单");
        }

        case "customers_complete": {
            if (customers.length === 0) return done(false, "尚无客户名单");
            const gaps: string[] = [];
            customers.forEach((c, i) => {
                const miss = REQUIRED_CUSTOMER_FIELDS.filter((f) => !String(c[f.key] ?? "").trim()).map((f) => f.label);
                if (miss.length > 0) gaps.push(`${c.name || `客户${i + 1}`}缺 ${miss.join("/")}`);
            });
            return gaps.length === 0 ? done(true) : done(false, gaps.join("；"));
        }

        case "forms_assigned": {
            if (customers.length === 0) return done(false, "尚无客户名单");
            const forms: FormAssignment[] = stdData(order).forms || [];
            const covered = new Set(forms.map((f) => f.customer_id));
            const missing = customers.filter((c) => !covered.has(c.id));
            if (missing.length === 0) return done(true);
            return done(
                false,
                `缺少 ${missing.length} 位客户的表单：${missing.map((c) => c.name || "未命名").join("、")}`,
            );
        }

        case "forms_valid": {
            if (customers.length === 0) return done(false, "尚无客户名单");
            const checked = evaluateStoredForms(customers, stdData(order).forms || []);
            const gaps: string[] = [];
            for (const c of customers) {
                const name = c.name || "未命名";
                const hit = checked.get(c.id);
                if (!hit?.submitted) gaps.push(`${name}尚未提交表单`);
                else if (hit.result && !hit.result.ok) gaps.push(`${name}：${hit.result.reason}`);
            }
            return gaps.length === 0 ? done(true) : done(false, gaps.join("；"));
        }

        case "confirmations_signed": {
            const rows = confirmations;
            const signed = new Set(rows.filter((r) => r.status === "signed").map((r) => r.customer_id));
            const pending = customers.filter((c) => !signed.has(c.id));
            if (customers.length === 0) return done(false, "尚无客户名单");
            if (pending.length === 0) return done(true);
            const revoked = new Set(rows.filter((r) => r.status === "revoked").map((r) => r.customer_id));
            const noTicket = pending.filter((c) => !rows.some((r) => r.customer_id === c.id && r.status !== "revoked"));
            const parts = [`待回签 ${pending.length} 位：${pending.map((c) => c.name || "未命名").join("、")}`];
            if (noTicket.length > 0) parts.push(`其中 ${noTicket.length} 位尚未签发确认单`);
            if (revoked.size > 0) parts.push(`含 ${revoked.size} 份已撤销`);
            return done(false, parts.join("；"));
        }

        case "accounts_allocated": {
            const activeAccounts = accounts.filter((a) => !a.archived);
            if (customers.length === 0) return done(false, "尚无客户名单，先确认客户");
            if (activeAccounts.length === 0) return done(false, "尚未建立办签账号");

            const byCustomer = new Map<string, PoolAccountEntity>();
            for (const a of activeAccounts) {
                for (const cid of a.customer_ids || []) {
                    if (!byCustomer.has(cid)) byCustomer.set(cid, a);
                }
            }
            const missing: string[] = [];
            const noBox = customers.filter((c) => !byCustomer.has(c.id));
            if (noBox.length > 0) {
                missing.push(`${noBox.length} 位客户没有办签账号：${noBox.map((c) => c.name || "未命名").join("、")}`);
            }
            for (const customer of customers) {
                const acct = byCustomer.get(customer.id);
                if (acct && (acct.platforms || []).length === 0) {
                    missing.push(`${customer.name || "未命名"} 的账号还没选平台`);
                }
            }
            if (missing.length === 0) return done(true);
            return done(false, missing.join("；"));
        }

        case "accounts_registered": {
            const activeAccounts = accounts.filter((a) => !a.archived);
            if (activeAccounts.length === 0) return done(false, "尚未建立办签账号");

            const names = new Map((customers || []).map((c) => [c.id, c.name || "未命名"]));
            // 检测是否存在多国并行轨道：若同一客户已有一条完整注册好的国家线，加刷第二国时不把主进度倒退回注册填表
            const dests = new Set(activeAccounts.map((a) => (a.destination || "").trim() || (a.platforms || []).join(",")));
            const isParallel = dests.size > 1 && (stdData(order).country_tracks || []).filter((t) => t.status === "primary" || t.status === "parallel").length > 1;

            if (isParallel && customers.length > 0) {
                const readyCustomers = customers.filter((c) => {
                    const cAccts = activeAccounts.filter((a) => (a.customer_ids || []).includes(c.id));
                    if (cAccts.length === 0) return false;
                    // 按目的国分组：只要至少有一个国家下的所有账号都已注册完成，就算该客户已可进入预约
                    const byDest = new Map<string, PoolAccountEntity[]>();
                    for (const a of cAccts) {
                        const key = (a.destination || "").trim() || (a.platforms || []).join(",");
                        const arr = byDest.get(key) || [];
                        arr.push(a);
                        byDest.set(key, arr);
                    }
                    for (const group of byDest.values()) {
                        if (group.every((a) => isRegistrationDone(a as any))) return true;
                    }
                    return false;
                });
                if (readyCustomers.length === customers.length) return done(true);
            }

            const missing = activeAccounts.filter((a) => !a.email || !a.password);
            const gaps = activeAccounts.flatMap((a) => outputGaps(a as any, (id) => names.get(id) || id));
            const unfinished = activeAccounts.filter((a) => !isRegistrationDone(a as any));

            if (unfinished.length === 0) return done(true);

            const parts: string[] = [];
            if (missing.length > 0) parts.push(`${missing.length} 个账号缺邮箱或密码`);
            parts.push(...gaps);
            const noCustomer = unfinished.filter((a) => (a.customer_ids || []).length === 0);
            if (noCustomer.length > 0 && gaps.length === 0) {
                parts.push(`${noCustomer.length} 个账号还没挂客户`);
            }

            return done(false, parts.join("；"));
        }

        case "appointments_booked": {
            const activeAccounts = accounts.filter((a) => !a.archived);
            if (activeAccounts.length === 0) return done(false, "尚未建立办签账号");
            const centerAccounts = activeAccounts.filter((a) =>
                (a.platforms || []).some((p) => p === "tls" || p === "vfs" || p === "bls" || p === "es"),
            );
            const target = centerAccounts.length > 0 ? centerAccounts : activeAccounts;

            // 多国并行竞速模式（First-Hit-Wins）：按客户判断，每位客户只要任一签证中心账号约到位置即达标
            if (customers.length > 0) {
                const bookedCustomers = customers.filter((c) =>
                    target.some((a) => (a.customer_ids || []).includes(c.id) && String(a.actual_place || "").trim()),
                );
                if (bookedCustomers.length === customers.length) return done(true);
            }

            const booked = target.filter((a) => String(a.actual_place || "").trim());
            if (booked.length === target.length) return done(true);

            const parallelTracks = (stdData(order).country_tracks || []).filter(
                (t) => t.status === "primary" || t.status === "parallel",
            );
            if (parallelTracks.length > 1) {
                const labels = parallelTracks.map((t) => t.country).join(" / ");
                return done(false, `多国并行刷位中（${labels}），任一国出号即自动推进`);
            }

            const pending = target.filter((a) => !String(a.actual_place || "").trim());
            const asked = pending.filter((a) => String(a.expected_place || "").trim()).length;
            const detail =
                asked > 0
                    ? `已约到 ${booked.length}/${target.length} 个账号的位置（另有 ${asked} 个已填预期位置待约）`
                    : `已约到 ${booked.length}/${target.length} 个账号的位置`;
            return done(false, detail);
        }

        case "materials_ready": {
            if (customers.length === 0) return done(false, "尚无客户名单");
            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const matMap = std.materials_by_customer || {};
            let total = 0;
            let ready = 0;
            const incomplete: string[] = [];
            for (const c of customers) {
                const items = matMap[c.id] || [];
                if (items.length === 0) {
                    incomplete.push(`${c.name || "未命名"}（未初始化）`);
                    continue;
                }
                total += items.length;
                const cReady = items.filter(
                    (it) =>
                        it.status === "ready" &&
                        !it.needs_replacement &&
                        (!it.file_url || (it.review_status !== "pending_review" && it.review_status !== "rejected")),
                ).length;
                ready += cReady;
                if (cReady < items.length) {
                    incomplete.push(`${c.name || "未命名"} ${cReady}/${items.length}`);
                }
            }
            if (total > 0 && incomplete.length === 0) return done(true);
            if (total === 0) return done(false, "尚未初始化材料清单");
            return done(false, `已就绪 ${ready}/${total} 项（待完成：${incomplete.join("、")}）`);
        }

        case "visa_status_ready": {
            const activeAccounts = accounts.filter((a) => !a.archived);
            if (activeAccounts.length === 0) return done(false, "尚未建立办签账号");
            const centerAccounts = activeAccounts.filter((a) =>
                (a.platforms || []).some((p) => p === "tls" || p === "vfs" || p === "bls" || p === "es"),
            );
            const pool = centerAccounts.length > 0 ? centerAccounts : activeAccounts;
            // 多国并行时，只追踪实际已约到位置的递签账号，避免备选国未约号卡住签证状态
            const bookedOnly = pool.filter((a) => String(a.actual_place || "").trim());
            const target = bookedOnly.length > 0 ? bookedOnly : pool;
            const ready = target.filter((a) => isVisaStatusReady(a.visa_status));
            if (ready.length === target.length) return done(true);
            const pending = target.filter((a) => !isVisaStatusReady(a.visa_status));
            const summary = pending
                .map((a) => `${a.label || `账号 ${a.seq}`}：${visaProgressLabel(a.visa_status)}`)
                .join("；");
            return done(false, summary);
        }

        case "applications_finished": {
            const activeAccounts = accounts.filter((a) => !a.archived);
            if (customers.length === 0) return done(false, "尚无客户名单");
            if (activeAccounts.length === 0) return done(false, "尚未建立办签账号");
            const centerAccounts = activeAccounts.filter((a) =>
                (a.platforms || []).some((p) => p === "tls" || p === "vfs" || p === "bls" || p === "es"),
            );
            const pool = centerAccounts.length > 0 ? centerAccounts : activeAccounts;
            const bookedOnly = pool.filter((a) => String(a.actual_place || "").trim());
            const target = bookedOnly.length > 0 ? bookedOnly : pool;
            const finished = target.filter((a) => a.visa_status === "completed");
            if (finished.length === target.length) return done(true);
            return done(false, `已取回 ${finished.length}/${target.length} 个账号`);
        }

        default:
            return done(true);
    }
}

export interface OrderStageEvaluation {
    stages: OrderStageView[];
    current: OrderStageId;
    all_done: boolean;
    duration_ms: number;
}

function latestOf(ts: Array<number | null | undefined>): number | null {
    const nums = ts.filter((t): t is number => typeof t === "number" && t > 0);
    return nums.length > 0 ? Math.max(...nums) : null;
}

function deriveStageTimes(
    order: OrderEntity,
    accounts: PoolAccountEntity[],
    confs: ConfirmationEntity[],
    waivers: StageWaivers,
): Map<OrderStageId, number> {
    const out = new Map<OrderStageId, number>();
    const std = stdData(order);

    const after = (ts: number | null | undefined): number | null =>
        ts != null && ts > order.create_time ? ts : null;

    out.set("order_info", order.create_time);
    const forms = latestOf((std.forms || []).map((f) => after(f.bound_time || f.completed_time)));
    if (forms) out.set("form_collection", forms);
    const signed = latestOf(
        confs.flatMap((c) => [after(c.signed_time), after(c.revoked_time)]),
    );
    if (signed) out.set("info_confirmation", signed);
    const visaReadyTime = latestOf(
        accounts.filter((a) => isVisaStatusReady(a.visa_status)).map((a) => after(a.visa_status_time)),
    );
    if (visaReadyTime) out.set("visa_status", visaReadyTime);
    const doneTime = latestOf(
        accounts.filter((a) => a.visa_status === "completed").map((a) => after(a.visa_status_time)),
    );
    if (doneTime) out.set("completion", doneTime);

    for (const [id, w] of Object.entries(waivers)) {
        if (w?.time) out.set(id as OrderStageId, w.time);
    }
    return out;
}


export async function evaluateOrderStages(
    order: OrderEntity,
    preloaded?: { accounts?: PoolAccountEntity[]; confirmations?: ConfirmationEntity[] },
): Promise<OrderStageEvaluation> {
    const accounts = preloaded?.accounts ?? (await accountPoolRepo.find({ order_id: order.id }));
    const waivers = getStageWaivers(order);
    const confs = preloaded?.confirmations ?? (await confirmationRepo.find({ order_id: order.id }));
    const stageTimes = deriveStageTimes(order, accounts, confs, waivers);
    const clockEnd = order.cancelled_at ?? Date.now();

    const stageResults: Array<{ id: OrderStageId; reqs: OrderRequirementView[] }> = [];
    for (const stage of ORDER_STAGES) {
        const reqs: OrderRequirementView[] = [];
        for (const key of stage.requirements) {
            reqs.push(await evalRequirement(key, { order, accounts, confirmations: confs }));
        }
        stageResults.push({ id: stage.id, reqs });
    }

    const stages: OrderStageView[] = [];
    let blockedBy: OrderStageId | null = null;
    let lastDoneId: OrderStageId | null = null;

    for (const meta of ORDER_STAGES) {
        const result = stageResults.find((r) => r.id === meta.id)!;
        const missing = result.reqs.filter((r) => !r.met).length;
        const waiver = waivers[meta.id] || null;
        let state: OrderStageState;

        if (waiver) {
            state = "skipped";
        } else if (blockedBy) {
            state = "blocked";
        } else if (missing === 0) {
            state = "done";
        } else {
            state = "ready";
        }

        const reached = state === "done" || state === "skipped";
        const completedTime = reached ? (stageTimes.get(meta.id) ?? null) : null;
        const prevTime = (lastDoneId && stageTimes.get(lastDoneId)) || order.create_time;
        const stepMs = completedTime != null ? Math.max(0, completedTime - prevTime) : null;
        const running = state === "ready" ? Math.max(0, clockEnd - order.create_time) : null;
        stages.push({
            id: meta.id,
            label: meta.label,
            description: meta.description,
            optional: meta.optional,
            waivable: meta.waivable,
            state,
            requirements: result.reqs,
            blocked_by: state === "blocked" ? blockedBy : null,
            missing,
            waiver,
            completed_time: completedTime,
            elapsed_ms: stepMs,
            running_ms: running,
        });

        if (!blockedBy && state !== "done" && state !== "skipped") blockedBy = meta.id;
        if (completedTime != null) lastDoneId = meta.id;
    }

    const currentStage = stages.find((s) => s.state === "ready") || stages[stages.length - 1];
    const allDone = stages.every((s) => s.state === "done" || s.state === "skipped");
    const lastDone = allDone
        ? Math.max(
              order.create_time,
              ...stages.map((s) => s.completed_time || 0),
          )
        : clockEnd;
    return {
        stages,
        current: currentStage.id,
        all_done: allDone,
        duration_ms: Math.max(0, lastDone - order.create_time),
    };
}

export async function checkActionGate(
    order: OrderEntity,
    gate: { at: OrderStageId; require?: OrderRequirementKey[] } | undefined,
): Promise<string | null> {
    if (!gate?.at) return null;
    const evaluation = await evaluateOrderStages(order);
    const target = evaluation.stages.find((s) => s.id === gate.at);
    if (!target) return null;

    if (target.state === "blocked") {
        const blocker = evaluation.stages.find((s) => s.id === target.blocked_by);
        if (blocker) {
            const gap = blocker.requirements.find((r) => !r.met);
            return `需先完成「${blocker.label}」阶段${gap?.detail ? `：${gap.detail}` : ""}`;
        }
        return `需先完成「${target.label}」之前的阶段`;
    }

    const targetIdx = evaluation.stages.findIndex((s) => s.id === gate.at);
    for (const key of gate.require || []) {
        for (let i = 0; i <= targetIdx; i++) {
            const stage = evaluation.stages[i];
            const req = stage.requirements.find((r) => r.key === key);
            if (req && !req.met) {
                return `需先满足「${req.label}」${req.detail ? `：${req.detail}` : ""}`;
            }
        }
    }
    return null;
}

export async function evaluateOrderStagesBatch(orders: OrderEntity[]): Promise<Map<string, OrderStageEvaluation>> {
    const out = new Map<string, OrderStageEvaluation>();
    if (orders.length === 0) return out;
    const ids = new Set(orders.map((o) => o.id));
    const [allAccounts, allConfs] = await Promise.all([
        accountPoolRepo.find({}, { limit: 5000 }),
        confirmationRepo.find({}, { limit: 5000 }),
    ]);
    const acctsByOrder = new Map<string, PoolAccountEntity[]>();
    for (const a of allAccounts) {
        if (!ids.has(a.order_id)) continue;
        const arr = acctsByOrder.get(a.order_id) || [];
        arr.push(a);
        acctsByOrder.set(a.order_id, arr);
    }
    const confsByOrder = new Map<string, ConfirmationEntity[]>();
    for (const c of allConfs) {
        if (!ids.has(c.order_id)) continue;
        const arr = confsByOrder.get(c.order_id) || [];
        arr.push(c);
        confsByOrder.set(c.order_id, arr);
    }
    for (const o of orders) {
        out.set(
            o.id,
            await evaluateOrderStages(o, {
                accounts: acctsByOrder.get(o.id) || [],
                confirmations: confsByOrder.get(o.id) || [],
            }),
        );
    }
    return out;
}

export function isOrderComplete(evaluation: OrderStageEvaluation): boolean {
    return evaluation.all_done;
}
