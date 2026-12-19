import { nanoid } from "nanoid";
import Repository from "../../lib/repository";
import { emailClient, type EmailDetail, type EmailListItem } from "../../lib/email-client";
import { pushOrderProgress } from "../../lib/visago-client";
import { isLlmConfigured, llmChat, extractJson } from "../../lib/llm";
import { getIntegration, onIntegrationChanged } from "../../lib/integration-settings";
import { extractEmailAddress } from "../email/email.service";
import { appendRemark } from "../order/order.service";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import {
    type PoolAccountEntity,
    type VisaProgressStatus,
    type VisaStatusAlert,
    type VisaStatusEvent,
    visaProgressLabel,
    visaProgressRank,
} from "../../../shared/modules/account-pool/account-pool.entity";
import type { VisaStatusSyncResult } from "../../../shared/modules/account-pool/account-pool.interface";

const accountRepo: Repository<PoolAccountEntity> = Repository.instance("AccountPool");
const orderRepo: Repository<OrderEntity> = Repository.instance("Order");

const VISA_SENDER_HINTS = [
    "tlscontact.com",
    "vfsglobal.com",
    "interieur.gouv.fr",
    "france-visas",
    "diplomatie.gouv.fr",
    "blsspain",
    "blsitaly",
    "visas-fr",
    "embassy",
    "consulat",
    "royalmail",
    "ups.com",
    "dhl.com",
    "ems.com",
    "sf-express",
];

const IGNORE_SENDER_PATTERNS = [
    /^survey@/i,
    /survey@tlscontact\.com/i,
    /contact\.sch@tlscontact\.com/i,
];

const IGNORE_SUBJECT_PATTERNS = [
    /activate your .* account/i,
    /registration confirmation/i,
    /reset your password/i,
    /^welcome$/i,
    /création de votre compte/i,
    /create your france-visas account/i,
    /confirmation de votre demande de visa/i,
    /services payment confirmation/i,
    /confirmation de paiement/i,
    /payment required within/i,
    /your appointment has been confirmed/i,
    /^appointment confirmation$/i,
    /appointment reschedule confirmation/i,
    /visa appointment is confirmed/i,
    /your opinion is very important/i,
    /how did we do\?/i,
    /thank you for contacting us/i,
    /one time password|\botp\b|verification code|验证码/i,
];

export type RuleClassification =
    | { kind: "ignore" }
    | { kind: "unknown" }
    | {
          kind: "status";
          status: VisaProgressStatus;
          summary: string;
          courier?: string | null;
          tracking_no?: string | null;
          needs_detail?: boolean;
      }
    | {
          kind: "alert";
          message: string;
      };

export function stripHtml(html: string): string {
    return String(html || "")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&rsquo;|&apos;/gi, "'")
        .replace(/&eacute;/gi, "é")
        .replace(/&egrave;/gi, "è")
        .replace(/&ecirc;/gi, "ê")
        .replace(/&agrave;/gi, "à")
        .replace(/\s+/g, " ")
        .trim();
}

export function extractCourierInfo(text: string): { courier: string | null; tracking_no: string | null } {
    const src = String(text || "");
    let courier: string | null = null;
    if (/\bUPS\b/i.test(src)) courier = "UPS";
    else if (/Royal Mail/i.test(src)) courier = "Royal Mail";
    else if (/\bDHL\b/i.test(src)) courier = "DHL";
    else if (/\bFedEx\b/i.test(src)) courier = "FedEx";
    else if (/\bEMS\b/i.test(src)) courier = "EMS";
    else if (/SF\s*Express|顺丰/i.test(src)) courier = "顺丰";
    else if (/\bDX\b/i.test(src)) courier = "DX";

    let tracking_no: string | null = null;
    // UPS standard 1Z... 18-char tracking number
    const upsMatch = src.match(/\b(1Z[0-9A-Z]{16})\b/);
    if (upsMatch) {
        tracking_no = upsMatch[1];
    } else {
        const genericMatch = src.match(
            /(?:shipp?ment|tracking|waybill|awb|courier)\s*(?:number|no\.?|id|#)?\s*(?:provided to you|is|:)?\s*([A-Z0-9-]{8,26})\b/i,
        );
        if (genericMatch && /\d{4,}/.test(genericMatch[1])) {
            tracking_no = genericMatch[1];
        }
    }
    return { courier, tracking_no };
}

export function isVisaRelevantSender(from: string, subject: string): boolean {
    const f = String(from || "").toLowerCase();
    const s = String(subject || "").toLowerCase();
    if (VISA_SENDER_HINTS.some((h) => f.includes(h))) return true;
    if (/\btlscontact\b|\bvfs\b|\bconsular authority\b|\bembassy\b/.test(s)) return true;
    return false;
}

/**
 * 第 1 层确定性规则分类（基于 studio.noworrytourism.cn 真实 TLS / VFS 邮件模板）
 * - 0 Token、毫秒级、幂等可测
 */
export function classifyVisaEmailByRules(input: {
    from: string;
    subject: string;
    body?: string;
}): RuleClassification {
    const from = String(input.from || "").trim();
    const subject = String(input.subject || "").trim();
    const body = String(input.body || "").trim();
    const combined = `${subject}\n${body}`;

    if (IGNORE_SENDER_PATTERNS.some((re) => re.test(from))) return { kind: "ignore" };
    if (IGNORE_SUBJECT_PATTERNS.some((re) => re.test(subject))) return { kind: "ignore" };

    // 0. 快递已签收 / 护照已领取（需匹配快递或签证投递上下文）
    const hasDeliveryContext =
        /\b(ups|dhl|fedex|royal\s*mail|ems|dx|courier|parcel|shipment|delivery|tracking|passport|tlscontact|vfs|visa|blsspain|blsitaly)\b/i.test(
            `${from}\n${combined}`,
        ) || /快递|顺丰|护照|签证|签收|包裹|快件|领馆|签证中心/.test(`${from}\n${combined}`);

    if (
        hasDeliveryContext &&
        (/has been delivered/i.test(combined) ||
            /parcel.*delivered/i.test(combined) ||
            /successfully delivered/i.test(combined) ||
            /signed for/i.test(combined) ||
            /已签收/.test(combined) ||
            /passport has been collected/i.test(combined) ||
            /已领取护照/.test(combined))
    ) {
        const { courier, tracking_no } = extractCourierInfo(combined);
        const detail = [courier, tracking_no].filter(Boolean).join(" ");
        return {
            kind: "status",
            status: "completed",
            summary: /passport has been collected|已领取护照/i.test(combined)
                ? "护照已领取"
                : detail
                  ? `护照快递已签收（${detail}）`
                  : "护照快递已签收",
            courier,
            tracking_no,
        };
    }

    // 1. 移交大使馆
    if (
        /transferred to the (consular authority|embassy|consulate)/i.test(subject) ||
        /sent to the (consular authority|embassy|consulate)/i.test(subject) ||
        /forwarded to the (embassy|consulate)/i.test(subject) ||
        /已移交.*(使馆|领馆|领事)/.test(combined) ||
        /visa application has been (sent|transferred|forwarded) to the (consular authority|embassy|consulate)/i.test(body) ||
        /dispatched to the (embassy|consulate)/i.test(combined)
    ) {
        return {
            kind: "status",
            status: "transferred_to_embassy",
            summary: "申请已移交使领馆审理",
        };
    }

    // 2. 等待邮寄 / 自取（明确已寄出，或明确可直接到中心自取）
    if (
        /return by courier/i.test(subject) ||
        /exp[ée]dition de vos documents par courrier/i.test(subject) ||
        /sending your documents by mail/i.test(subject) ||
        /dispatched via courier/i.test(combined) ||
        /passport has now been sent to you by courier/i.test(body) ||
        /have been returned to you by post/i.test(body)
    ) {
        const { courier, tracking_no } = extractCourierInfo(body);
        const detail = [courier, tracking_no].filter(Boolean).join(" ");
        return {
            kind: "status",
            status: "awaiting_delivery",
            summary: detail ? `护照已通过快递寄出（${detail}）` : "护照已交快递寄出，等待签收",
            courier,
            tracking_no,
            needs_detail: !body,
        };
    }

    if (
        /your passport is available at tlscontact/i.test(subject) ||
        /votre passeport est disponible chez tlscontact/i.test(subject) ||
        /ready for pickup/i.test(subject) ||
        /可前往.*领取护照|护照已可领取/.test(combined)
    ) {
        return {
            kind: "status",
            status: "awaiting_delivery",
            summary: "护照已就绪，等待自取",
        };
    }

    // 3. 返回 TLS / 签证中心中（如 TLS 英国："Application ready for collection"，正文写已从法国使馆退回 TLS，若选邮寄 24h 内寄出）
    if (
        /application ready for collection/i.test(subject) ||
        /returned from the .* (authorities|embassy|consulate) to (tlscontact|vfs)/i.test(body) ||
        /returned to (tlscontact|vfs|visa application cent)/i.test(combined) ||
        /返回.*(签证中心|TLS|VFS)/i.test(combined)
    ) {
        return {
            kind: "status",
            status: "returned_to_center",
            summary: "护照已从使领馆返回签证中心（等待邮寄出件或自取）",
        };
    }

    // 4. 异常提醒类邮件
    if (
        /appointment has now been cancelled/i.test(subject) ||
        /rendez-vous est d[ée]sormais annul[ée]/i.test(subject)
    ) {
        return {
            kind: "alert",
            message: "签证预约已被取消（请核对支付状态或重新预约）",
        };
    }

    if (
        /additional documents|missing documents|complementary documents|further documents/i.test(combined) ||
        /补充材料|补材料|补交材料/.test(combined)
    ) {
        return {
            kind: "alert",
            message: "使馆/签证中心通知补充材料，请尽快查看原邮件",
        };
    }

    if (/interview invitation|invited for an interview|预约面试|领馆面试/.test(combined)) {
        return {
            kind: "alert",
            message: "收到使领馆面试通知，请查看原邮件",
        };
    }

    return { kind: "unknown" };
}

/**
 * 第 2 层 LLM 兜底分类（仅针对白名单发件人且第 1 层未识别的新模板/异常邮件）
 */
async function classifyVisaEmailByLlm(detail: EmailDetail): Promise<RuleClassification> {
    if (!isLlmConfigured()) return { kind: "ignore" };
    const body = (detail.text && detail.text.length > 160 ? detail.text : stripHtml(detail.html || detail.text)).slice(0, 3000);
    const systemPrompt = `你是签证进度追踪助手。请阅读一封发往办签邮箱的通知邮件，判断它是否反映签证审理进度变化或重要异常，只输出 JSON，不要任何解释。

可选 status 值：
- "transferred_to_embassy": 申请已递交并移交至大使馆/领事馆审理
- "returned_to_center": 护照/申请已从使领馆返回签证中心（TLS/VFS等），尚未寄出
- "awaiting_delivery": 护照已通过快递寄出，或签证中心明确通知可直接前来自取
- "ignore": 无关邮件（注册激活、验证码、缴费确认、预约确认、满意度调查、广告等）

如果邮件是重要异常（如补材料、面试、拒签、预约取消），设 is_alert=true 并写明 alert_message。

输出 schema：
{
  "status": "transferred_to_embassy | returned_to_center | awaiting_delivery | ignore",
  "is_alert": false,
  "alert_message": null,
  "courier": null,
  "tracking_no": null,
  "summary": "一句简短中文摘要"
}`;

    try {
        const raw = await llmChat(
            [
                { role: "system", content: systemPrompt },
                {
                    role: "user",
                    content: `发件人：${detail.from}\n收件人：${detail.to}\n主题：${detail.subject}\n\n正文：\n${body}`,
                },
            ],
            { temperature: 0.1, maxTokens: 500 },
        );
        const parsed = extractJson(raw);
        if (!parsed || typeof parsed !== "object") return { kind: "ignore" };
        if (parsed.is_alert && parsed.alert_message) {
            return { kind: "alert", message: String(parsed.alert_message).slice(0, 120) };
        }
        const status = String(parsed.status || "ignore");
        if (
            status === "transferred_to_embassy" ||
            status === "returned_to_center" ||
            status === "awaiting_delivery"
        ) {
            return {
                kind: "status",
                status,
                summary: String(parsed.summary || visaProgressLabel(status)).slice(0, 120),
                courier: parsed.courier ? String(parsed.courier).trim() : null,
                tracking_no: parsed.tracking_no ? String(parsed.tracking_no).trim() : null,
            };
        }
        return { kind: "ignore" };
    } catch (e: any) {
        console.error("[visa-status] LLM classify failed:", e?.message || e);
        return { kind: "ignore" };
    }
}

function extractFvRefs(text: string): string[] {
    const matches = String(text || "").match(/\bFRA[A-Z0-9]{8,22}\b/gi) || [];
    return [...new Set(matches.map((m) => m.toUpperCase()))];
}

function matchAccountsForEmail(
    email: EmailListItem,
    byEmail: Map<string, PoolAccountEntity[]>,
    byLocal: Map<string, PoolAccountEntity[]>,
    byFv: Map<string, PoolAccountEntity[]>,
): PoolAccountEntity[] {
    const matched = new Map<string, PoolAccountEntity>();
    const toAddr = extractEmailAddress(email.to);
    if (toAddr && byEmail.has(toAddr)) {
        for (const a of byEmail.get(toAddr)!) matched.set(a.id, a);
    }
    const accKey = String(email.account_id || "").trim().toLowerCase();
    if (matched.size === 0 && accKey && byLocal.has(accKey)) {
        const list = byLocal.get(accKey)!;
        if (list.length === 1) matched.set(list[0].id, list[0]);
    }
    for (const ref of extractFvRefs(email.subject)) {
        for (const a of byFv.get(ref) || []) matched.set(a.id, a);
    }
    return [...matched.values()];
}

export async function applyVisaStatusUpdate(
    accountId: string,
    update: {
        status: VisaProgressStatus;
        source: "email" | "manual" | "auto";
        summary?: string;
        email_id?: string | null;
        email_from?: string | null;
        email_subject?: string | null;
        courier?: string;
        tracking_no?: string;
        matched_by?: "rule" | "llm" | "manual";
    },
): Promise<{ updated: boolean; reason?: string }> {
    const acct = await accountRepo.findOne({ id: accountId });
    if (!acct) return { updated: false, reason: "账号不存在" };

    const curStatus: VisaProgressStatus = acct.visa_status || "pending";
    if (visaProgressRank(update.status) <= visaProgressRank(curStatus)) {
        return { updated: false, reason: `当前状态「${visaProgressLabel(curStatus)}」已不低于「${visaProgressLabel(update.status)}」` };
    }

    const now = Date.now();
    const event: VisaStatusEvent = {
        id: nanoid(8),
        status: update.status,
        time: now,
        source: update.source as VisaStatusEvent["source"],
        email_id: update.email_id ?? null,
        email_from: update.email_from ?? null,
        email_subject: update.email_subject ?? null,
        summary: update.summary || visaProgressLabel(update.status),
        courier: update.courier || null,
        tracking_no: update.tracking_no || null,
        matched_by: update.matched_by || (update.source === "manual" ? "manual" : "rule"),
    };
    const events = [...(acct.visa_events || []), event].sort((a, b) => a.time - b.time);

    const patch: Partial<PoolAccountEntity> = {
        visa_status: update.status,
        visa_status_time: now,
        visa_events: events,
        version: (acct.version || 1) + 1,
    };
    if (update.courier) patch.visa_courier = update.courier;
    if (update.tracking_no) patch.visa_tracking_no = update.tracking_no;

    await accountRepo.update({ id: accountId }, patch);

    const extra = [update.courier, update.tracking_no].filter(Boolean).join(" ");
    await appendRemark(
        acct.order_id,
        `【签证状态】${acct.label || `账号 ${acct.seq}`}（${acct.email || "未填邮箱"}）→ ${visaProgressLabel(update.status)}${extra ? `（${extra}）` : ""}`,
        "auto",
    ).catch(() => {});

    try {
        void orderRepo
            .findOne({ id: acct.order_id })
            .then((order) => {
                const extId = String(order?.external_id || "").trim();
                if (!extId) return;
                return pushOrderProgress(extId, { visa_status: update.status });
            })
            .catch((e) => {
                console.warn("[visa-status] pushOrderProgress(visa_status) failed:", e);
            });
    } catch (e) {
        console.warn("[visa-status] pushOrderProgress(visa_status) failed:", e);
    }

    return { updated: true };
}

function parseAppointmentTimestamp(actualPlace: string | null | undefined): number | null {
    const raw = String(actualPlace || "").trim();
    if (!raw) return null;
    const m = raw.match(/(\d{4}-\d{2}-\d{2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (!m) return null;
    const datePart = m[1];
    const hour = m[2] ? m[2].padStart(2, "0") : "00";
    const minute = m[3] ?? "00";
    const ts = Date.parse(`${datePart}T${hour}:${minute}:00`);
    return Number.isFinite(ts) ? ts : null;
}

export async function autoCompleteSubmittedAccounts(hours = 48): Promise<{
    scanned: number;
    completed: number;
    skipped_alert: number;
    order_ids: string[];
}> {
    const orders = await orderRepo.find({}, { limit: 2000 });
    const visagoOrderIds = new Set(
        orders
            .filter((o) => !o.cancelled_at && !o.delete_time && o.source === "visago")
            .map((o) => o.id),
    );
    const activeOrderIds = new Set(
        orders
            .filter((o) => !o.cancelled_at && !o.delete_time && !o.data?.standard?.stageWaivers?.completion)
            .map((o) => o.id),
    );
    const allAccounts = await accountRepo.find({}, { limit: 5000 });
    // 仅对 VisaGo 来源或 VFS 平台订单执行「递签 48h 自动完结」；法签/TLS 有真实送馆与可取件邮件，不盲目 48h 完结
    const candidates = allAccounts.filter(
        (a) =>
            activeOrderIds.has(a.order_id) &&
            !a.archived &&
            !a.delete_time &&
            a.visa_status !== "completed" &&
            (visagoOrderIds.has(a.order_id) || (Array.isArray(a.platforms) && a.platforms.includes("vfs"))),
    );

    const now = Date.now();
    const thresholdMs = hours * 3600_000;
    let scanned = 0;
    let completed = 0;
    let skipped_alert = 0;
    const orderIdSet = new Set<string>();

    for (const acc of candidates) {
        scanned++;
        const appointmentTs = parseAppointmentTimestamp(acc.actual_place);
        if (appointmentTs === null) continue;
        if (now - appointmentTs < thresholdMs) continue;
        if (acc.visa_alert) {
            skipped_alert++;
            continue;
        }
        const summary =
            hours === 48
                ? "线下递签已满 48 小时，自动推为完结"
                : `线下递签已满 ${hours} 小时，自动推为完结`;
        const res = await applyVisaStatusUpdate(acc.id, {
            status: "completed",
            source: "auto",
            summary,
            matched_by: "rule",
        });
        if (res.updated) {
            completed++;
            orderIdSet.add(acc.order_id);
        }
    }

    if (completed > 0 || skipped_alert > 0) {
        console.log(
            `[visa-status] autoCompleteSubmittedAccounts(${hours}h): scanned=${scanned}, completed=${completed}, skipped_alert=${skipped_alert}`,
        );
    }

    return {
        scanned,
        completed,
        skipped_alert,
        order_ids: [...orderIdSet],
    };
}

export async function syncVisaStatusFromEmails(opts?: {
    orderId?: string;
    limit?: number;
}): Promise<VisaStatusSyncResult> {
    if (!emailClient.isConfigured()) {
        return { scanned_emails: 0, matched_emails: 0, updated_accounts: 0, llm_calls: 0, alerts: 0 };
    }

    let accounts: PoolAccountEntity[];
    if (opts?.orderId) {
        accounts = await accountRepo.find({ order_id: opts.orderId }, { limit: 200 });
    } else {
        const orders = await orderRepo.find({}, { limit: 1000 });
        const activeOrderIds = new Set(
            orders.filter((o) => !o.cancelled_at && !o.delete_time).map((o) => o.id),
        );
        const allAccounts = await accountRepo.find({}, { limit: 2000 });
        accounts = allAccounts.filter(
            (a) => activeOrderIds.has(a.order_id) && a.visa_status !== "completed" && !!a.email,
        );
    }

    if (accounts.length === 0) {
        return { scanned_emails: 0, matched_emails: 0, updated_accounts: 0, llm_calls: 0, alerts: 0 };
    }

    const byEmail = new Map<string, PoolAccountEntity[]>();
    const byLocal = new Map<string, PoolAccountEntity[]>();
    const byFv = new Map<string, PoolAccountEntity[]>();

    for (const a of accounts) {
        const addr = String(a.email || "").trim().toLowerCase();
        if (addr) {
            byEmail.set(addr, [...(byEmail.get(addr) || []), a]);
            const local = addr.split("@")[0];
            if (local) byLocal.set(local, [...(byLocal.get(local) || []), a]);
        }
        for (const fv of Object.values(a.fv_numbers || {})) {
            const norm = String(fv || "").trim().toUpperCase();
            if (norm) byFv.set(norm, [...(byFv.get(norm) || []), a]);
        }
    }

    // 一次全局拉取最新邮件（兼容上游邮箱 API 忽略 account/page 的情况）
    const limit = opts?.limit ?? 100;
    const emailMap = new Map<string, EmailListItem>();
    const globalBatch = await emailClient.listEmails({ page: 1, limit });
    for (const item of globalBatch.list) emailMap.set(item.id, item);

    // 若是针对单个订单手动刷新，顺带按邮箱尝试拉一次（若上游支持按 account 筛选可覆盖历史更早邮件）
    if (opts?.orderId) {
        for (const a of accounts) {
            if (!a.email) continue;
            try {
                const sub = await emailClient.listEmails({ account: a.email, page: 1, limit: 30 });
                for (const item of sub.list) emailMap.set(item.id, item);
            } catch {
                // 单账号失败不影响全局结果
            }
        }
    }

    const allEmails = [...emailMap.values()];
    const perAccountEmails = new Map<string, EmailListItem[]>();
    let matchedEmails = 0;

    for (const email of allEmails) {
        if (!isVisaRelevantSender(email.from, email.subject)) continue;
        const targets = matchAccountsForEmail(email, byEmail, byLocal, byFv);
        if (targets.length === 0) continue;
        matchedEmails++;
        for (const acc of targets) {
            const arr = perAccountEmails.get(acc.id) || [];
            arr.push(email);
            perAccountEmails.set(acc.id, arr);
        }
    }

    const now = Date.now();
    const detailCache = new Map<string, EmailDetail | null>();
    const loadDetail = async (id: string): Promise<EmailDetail | null> => {
        if (detailCache.has(id)) return detailCache.get(id)!;
        const d = await emailClient.getEmailDetail(id).catch(() => null);
        detailCache.set(id, d);
        return d;
    };

    let updatedAccounts = 0;
    let llmCalls = 0;
    let alertsCount = 0;

    for (const acc of accounts) {
        const incoming = (perAccountEmails.get(acc.id) || []).sort((a, b) => a.time - b.time);
        const checkedSet = new Set<string>(acc.visa_checked_email_ids || []);
        const events: VisaStatusEvent[] = [...(acc.visa_events || [])];
        const existingEventEmails = new Set(events.map((e) => e.email_id).filter(Boolean) as string[]);

        let curStatus: VisaProgressStatus = acc.visa_status || "pending";
        let curTime: number | null = acc.visa_status_time ?? null;
        let curCourier = acc.visa_courier || "";
        let curTracking = acc.visa_tracking_no || "";
        let curAlert: VisaStatusAlert | null = acc.visa_alert ? { ...acc.visa_alert } : null;
        let changed = false;
        let checkedChanged = false;
        const remarkNotes: string[] = [];

        for (const item of incoming) {
            if (checkedSet.has(item.id)) continue;

            // 先用发件人+主题快速规则判一次
            let res = classifyVisaEmailByRules({ from: item.from, subject: item.subject });
            let matchedBy: "rule" | "llm" = "rule";

            // 需要读正文提取快递单号，或主题规则未命中时读详情再判
            if (res.kind === "unknown" || (res.kind === "status" && res.needs_detail)) {
                const detail = await loadDetail(item.id);
                if (detail) {
                    const plainBody =
                        detail.text && detail.text.length > 160
                            ? detail.text
                            : stripHtml(detail.html || detail.text);
                    const detailRule = classifyVisaEmailByRules({
                        from: detail.from || item.from,
                        subject: detail.subject || item.subject,
                        body: plainBody,
                    });
                    if (detailRule.kind !== "unknown") {
                        res = detailRule;
                    } else if (res.kind === "unknown") {
                        llmCalls++;
                        res = await classifyVisaEmailByLlm(detail);
                        matchedBy = "llm";
                    }
                }
            }

            checkedSet.add(item.id);
            checkedChanged = true;

            if (res.kind === "status") {
                const emailTime = item.time || now;
                if (!existingEventEmails.has(item.id)) {
                    events.push({
                        id: nanoid(8),
                        status: res.status,
                        time: emailTime,
                        source: "email",
                        email_id: item.id,
                        email_from: item.from,
                        email_subject: item.subject,
                        summary: res.summary,
                        courier: res.courier || null,
                        tracking_no: res.tracking_no || null,
                        matched_by: matchedBy,
                    });
                    existingEventEmails.add(item.id);
                    changed = true;
                }
                if (res.courier && !curCourier) {
                    curCourier = res.courier;
                    changed = true;
                }
                if (res.tracking_no && !curTracking) {
                    curTracking = res.tracking_no;
                    changed = true;
                }
                // 单调推进：只往前走，不因旧邮件回退状态
                if (visaProgressRank(res.status) > visaProgressRank(curStatus)) {
                    curStatus = res.status;
                    curTime = emailTime;
                    changed = true;
                    const extra = [res.courier, res.tracking_no].filter(Boolean).join(" ");
                    remarkNotes.push(
                        `【签证状态】${acc.label || `账号 ${acc.seq}`}（${acc.email}）→ ${visaProgressLabel(res.status)}${extra ? `（${extra}）` : ""}`,
                    );
                }
            } else if (res.kind === "alert") {
                const emailTime = item.time || now;
                if (!curAlert || emailTime > curAlert.time) {
                    curAlert = {
                        message: res.message,
                        email_id: item.id,
                        email_subject: item.subject,
                        time: emailTime,
                    };
                    changed = true;
                    alertsCount++;
                    remarkNotes.push(
                        `【签证提醒】${acc.label || `账号 ${acc.seq}`}（${acc.email}）：${res.message}`,
                    );
                }
            }
        }

        if (changed || checkedChanged || opts?.orderId) {
            const nextChecked = [...checkedSet].slice(-200);
            const sortedEvents = events.sort((a, b) => a.time - b.time);
            await accountRepo.update(
                { id: acc.id },
                {
                    visa_status: curStatus,
                    visa_status_time: curTime,
                    visa_courier: curCourier,
                    visa_tracking_no: curTracking,
                    visa_alert: curAlert,
                    visa_events: sortedEvents,
                    visa_checked_email_ids: nextChecked,
                    visa_last_mail_sync: now,
                    ...(changed ? { version: (acc.version || 1) + 1 } : {}),
                },
            );
            if (changed) {
                updatedAccounts++;
                for (const note of remarkNotes) {
                    await appendRemark(acc.order_id, note, "auto").catch(() => {});
                }
            }
        }
    }

    if (updatedAccounts > 0 || alertsCount > 0) {
        console.log(
            `[visa-status] scanned=${allEmails.length}, matched=${matchedEmails}, updated=${updatedAccounts}, alerts=${alertsCount}, llm=${llmCalls}`,
        );
    }

    return {
        scanned_emails: allEmails.length,
        matched_emails: matchedEmails,
        updated_accounts: updatedAccounts,
        llm_calls: llmCalls,
        alerts: alertsCount,
    };
}

let pollTimer: ReturnType<typeof setInterval> | null = null;
let activeIntervalMs = 0;

export function startVisaStatusJob(): void {
    if (pollTimer) return;
    const cfg = getIntegration("email");
    if (!cfg.enabled || !emailClient.isConfigured()) return;
    const intervalMs = cfg.intervalMs ?? 15 * 60 * 1000;
    const run = () =>
        syncVisaStatusFromEmails({ limit: 100 }).catch((e) =>
            console.error("[visa-status] sync failed:", e?.message || e),
        );
    setTimeout(run, 15_000);
    activeIntervalMs = intervalMs;
    pollTimer = setInterval(run, intervalMs);
    console.log(`[visa-status] scheduled every ${intervalMs / 1000}s`);
}

export function stopVisaStatusJob(): void {
    if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
    }
    activeIntervalMs = 0;
}

export function restartVisaStatusJob(): void {
    const cfg = getIntegration("email");
    const wantMs = cfg.enabled && emailClient.isConfigured() ? cfg.intervalMs ?? 15 * 60 * 1000 : 0;
    if (wantMs === activeIntervalMs) return;
    stopVisaStatusJob();
    startVisaStatusJob();
}

onIntegrationChanged((id) => {
    if (id === "email") restartVisaStatusJob();
});
