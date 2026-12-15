import { nanoid } from "nanoid";
import Repository from "../../lib/repository";
import { isLlmConfigured, llmChat } from "../../lib/llm";
import { emailClient } from "../../lib/email-client";
import type {
    AutomationEventEntity,
    AutomationEventStatus,
    AutomationEventType,
    AutomationPipelineEntity,
    EventActionLog,
    PipelineActionStep,
} from "../../../shared/modules/automation/automation.entity";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import type { PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import { STANDARD_PLUGIN_ID, effectiveCustomers, type StandardPluginData } from "../../../shared/modules/order/plugins/standard.manifest";

const eventRepo: Repository<AutomationEventEntity> = Repository.instance("AutomationEvent");
const pipelineRepo: Repository<AutomationPipelineEntity> = Repository.instance("AutomationPipeline");
const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
const accountPoolRepo: Repository<PoolAccountEntity> = Repository.instance("AccountPool");

const BUILTIN_PIPELINES: Array<Omit<AutomationPipelineEntity, "create_time" | "update_time" | "delete_time">> = [
    {
        id: "builtin_survey_progress",
        name: "表单提交/同步 → 自动校验进度并签发 3 天确认单",
        description: "内置填表或麦客增量同步写入后，自动刷新关联订单的表单校验进度；全部必填字段通过时自动签发有效期 3 天的确认单。",
        enabled: true,
        is_builtin: true,
        trigger_event: "survey.submitted",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "refresh_order_forms" }, { type: "auto_issue_confirmation" }],
    },
    {
        id: "builtin_email_ai_update",
        name: "新邮件到达 → AI 识别预约/签证状态并更新订单",
        description: "每 2 分钟自动捕获 Email-Typer 新邮件，通过收件邮箱定位办签账号与订单，调用 AI 识别预约确认/移交使馆/返回中心/等待自取/补件异常并自动更新。",
        enabled: true,
        is_builtin: true,
        trigger_event: "email.received",
        match_keyword: "",
        mode: "ai",
        ai_prompt: "分析这封签证相关邮件，判断是否包含：1) 预约成功的时间/地点；2) 签证审理进度变化（submitted/to_embassy/returning/ready_pickup/completed）；3) 补件、改期或拒签异常。只返回 JSON。",
        actions: [{ type: "ai_email_order_update" }],
    },
    {
        id: "builtin_visago_created",
        name: "VisaGo 新单 → 自动记录来源并刷新表单匹配",
        description: "当 VisaGo 新建订单同步过来时，记录事件流并自动尝试匹配内置表单与刷新进度。",
        enabled: true,
        is_builtin: true,
        trigger_event: "visago.order_created",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "refresh_order_forms" }],
    },
    {
        id: "builtin_material_packed",
        name: "材料打包完成 → 写入订单备注留痕",
        description: "材料打包为 ZIP 并推送给客户后，在订单备注中记录打包文件数与下载链接，方便客服追溯。",
        enabled: true,
        is_builtin: true,
        trigger_event: "material.packed",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "add_order_remark", params: { template: "已打包材料压缩包（{file_count} 份）：{zip_name}" } }],
    },
    {
        id: "builtin_error_ai_diag",
        name: "系统异常/校验报错 → AI 自动诊断并记入备注",
        description: "当订单流转或外部接口发生异常时，自动调用 AI 分析根因并写入订单备注提醒客服处理。",
        enabled: true,
        is_builtin: true,
        trigger_event: "system.error",
        match_keyword: "",
        mode: "ai",
        ai_prompt: "用一句话总结这个系统异常的原因，并给出给签证客服的具体处理建议。",
        actions: [{ type: "ai_diagnose_error" }],
    },
];

export async function seedDefaultPipelines(): Promise<{ seeded: number; total: number }> {
    const existing = await pipelineRepo.find({}, { limit: 500 });
    const existingIds = new Set(existing.map((p) => p.id));
    const now = Date.now();
    let seeded = 0;
    for (const bp of BUILTIN_PIPELINES) {
        if (existingIds.has(bp.id)) continue;
        await pipelineRepo.insert({
            ...bp,
            create_time: now,
            update_time: now,
            delete_time: null,
        });
        seeded++;
    }
    return { seeded, total: existing.length + seeded };
}

export async function emitEvent(input: {
    type: AutomationEventType;
    source?: string;
    order_id?: string | null;
    dedupe_key?: string;
    payload?: Record<string, any>;
}): Promise<{ event: AutomationEventEntity; deduped?: boolean }> {
    const dedupeKey = String(input.dedupe_key || "").trim();
    if (dedupeKey) {
        const dup = await eventRepo.findOne({ dedupe_key: dedupeKey });
        if (dup) return { event: dup, deduped: true };
    }
    const now = Date.now();
    const doc: AutomationEventEntity = {
        id: `ev_${nanoid(8)}`,
        type: input.type,
        source: input.source || "system",
        dedupe_key: dedupeKey || undefined,
        order_id: input.order_id || null,
        payload: input.payload || {},
        status: "pending",
        attempts: 0,
        max_attempts: 3,
        error: null,
        actions_taken: [],
        create_time: now,
        update_time: now,
        delete_time: null,
    };
    await eventRepo.insert(doc);
    return { event: doc };
}

export async function listEvents(filter?: { status?: AutomationEventStatus; type?: string; limit?: number }) {
    const q: Record<string, any> = {};
    if (filter?.status) q.status = filter.status;
    if (filter?.type) q.type = filter.type;
    const all = await eventRepo.find(q, { limit: Math.min(200, Math.max(10, Number(filter?.limit || 50))) });
    all.sort((a, b) => (b.create_time || 0) - (a.create_time || 0));
    return { list: all, total: all.length };
}

export async function retryEvent(id: string): Promise<{ ok: boolean }> {
    const ev = await eventRepo.findOne({ id });
    if (!ev) throw "event not found";
    await eventRepo.update({ id }, { status: "pending", error: null, attempts: 0 });
    return { ok: true };
}

export async function listPipelines(): Promise<AutomationPipelineEntity[]> {
    const list = await pipelineRepo.find({}, { limit: 200 });
    list.sort((a, b) => Number(b.is_builtin) - Number(a.is_builtin) || (a.create_time || 0) - (b.create_time || 0));
    return list;
}

export async function savePipeline(input: {
    id?: string;
    name: string;
    description?: string;
    enabled?: boolean;
    trigger_event: AutomationEventType;
    match_keyword?: string;
    mode: "rule" | "ai";
    ai_prompt?: string;
    actions: PipelineActionStep[];
}): Promise<AutomationPipelineEntity> {
    const name = String(input.name || "").trim();
    if (!name) throw "流水线名称不能为空";
    const now = Date.now();
    if (input.id) {
        const cur = await pipelineRepo.findOne({ id: input.id });
        if (!cur) throw "流水线不存在";
        const next: AutomationPipelineEntity = {
            ...cur,
            name,
            description: input.description ?? cur.description,
            enabled: input.enabled ?? cur.enabled,
            trigger_event: input.trigger_event || cur.trigger_event,
            match_keyword: input.match_keyword ?? cur.match_keyword,
            mode: input.mode || cur.mode,
            ai_prompt: input.ai_prompt ?? cur.ai_prompt,
            actions: Array.isArray(input.actions) ? input.actions : cur.actions,
            update_time: now,
        };
        await pipelineRepo.update({ id: cur.id }, next);
        return next;
    }
    const created: AutomationPipelineEntity = {
        id: `pl_${nanoid(8)}`,
        name,
        description: String(input.description || ""),
        enabled: input.enabled !== false,
        is_builtin: false,
        trigger_event: input.trigger_event,
        match_keyword: String(input.match_keyword || ""),
        mode: input.mode || "rule",
        ai_prompt: String(input.ai_prompt || ""),
        actions: Array.isArray(input.actions) ? input.actions : [],
        create_time: now,
        update_time: now,
        delete_time: null,
    };
    await pipelineRepo.insert(created);
    return created;
}

export async function togglePipeline(id: string, enabled: boolean): Promise<{ ok: boolean }> {
    const cur = await pipelineRepo.findOne({ id });
    if (!cur) throw "流水线不存在";
    await pipelineRepo.update({ id }, { enabled: Boolean(enabled) });
    return { ok: true };
}

export async function deletePipeline(id: string): Promise<{ ok: boolean }> {
    const cur = await pipelineRepo.findOne({ id });
    if (!cur) throw "流水线不存在";
    if (cur.is_builtin) throw "内置流水线不可删除，可选择关闭启用状态";
    await pipelineRepo.delete({ id });
    return { ok: true };
}

function renderTemplate(tpl: string, payload: Record<string, any>): string {
    return String(tpl || "").replace(/\{(\w+)\}/g, (_, k) => String(payload?.[k] ?? ""));
}

async function runActionStep(
    ev: AutomationEventEntity,
    pl: AutomationPipelineEntity,
    step: PipelineActionStep,
): Promise<EventActionLog> {
    const now = Date.now();
    const base = { pipeline_id: pl.id, pipeline_name: pl.name, action: step.type, time: now };
    try {
        switch (step.type) {
            case "refresh_order_forms": {
                const itemId = String(ev.payload?.item_id || "").trim();
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                const { refreshFormExtractions } = await import("../form/form-check");
                const targets = orderId
                    ? [await orderRepo.findOne({ id: orderId })].filter(Boolean) as OrderEntity[]
                    : (await orderRepo.find({}, { limit: 500 })).filter((o) => {
                          if (o.cancelled_at || o.delete_time) return false;
                          const forms = ((o.data?.[STANDARD_PLUGIN_ID] as StandardPluginData)?.forms) || [];
                          return itemId ? forms.some((f) => f.item_id === itemId) : false;
                      });
                let updated = 0;
                for (const o of targets) {
                    const std = (o.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                    const forms = std.forms || [];
                    if (forms.length === 0) continue;
                    const customers = effectiveCustomers(o);
                    const { forms: checked } = await refreshFormExtractions(customers, forms);
                    await orderRepo.update(
                        { id: o.id },
                        { data: { ...(o.data || {}), [STANDARD_PLUGIN_ID]: { ...std, forms: checked } }, version: (o.version || 1) + 1 },
                    );
                    updated++;
                }
                return { ...base, status: updated > 0 ? "ok" : "skipped", detail: `已刷新 ${updated} 个订单的表单进度` };
            }

            case "auto_issue_confirmation": {
                const itemId = String(ev.payload?.item_id || "").trim();
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                const { issueForOrder } = await import("../confirmation/confirmation.service");
                const targets = orderId
                    ? [await orderRepo.findOne({ id: orderId })].filter(Boolean) as OrderEntity[]
                    : (await orderRepo.find({}, { limit: 500 })).filter((o) => {
                          if (o.cancelled_at || o.delete_time) return false;
                          const forms = ((o.data?.[STANDARD_PLUGIN_ID] as StandardPluginData)?.forms) || [];
                          return itemId ? forms.some((f) => f.item_id === itemId) : false;
                      });
                let issued = 0;
                for (const o of targets) {
                    const std = (o.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                    if (std.stageWaivers?.info_confirmation) continue;
                    const readyCids = (std.forms || [])
                        .filter((f) => f.status === "completed" && f.extraction && !f.extraction.error && (f.extraction.missing || []).length === 0)
                        .map((f) => f.customer_id);
                    if (readyCids.length === 0) continue;
                    const res = await issueForOrder(o.id, readyCids);
                    issued += res.created;
                }
                return { ...base, status: issued > 0 ? "ok" : "skipped", detail: issued > 0 ? `自动签发 ${issued} 份 3 天确认单` : "无需新签发确认单" };
            }

            case "ai_email_order_update": {
                const toAddr = String(ev.payload?.to || "").toLowerCase();
                const subject = String(ev.payload?.subject || "");
                const snippet = String(ev.payload?.text || ev.payload?.snippet || "").slice(0, 1200);
                if (!toAddr) return { ...base, status: "skipped", detail: "邮件无收件人地址" };

                const accounts = await accountPoolRepo.find({}, { limit: 1000 });
                const matched = accounts.filter((a) => a.email && toAddr.includes(a.email.toLowerCase()));
                if (matched.length === 0) {
                    return { ...base, status: "skipped", detail: `收件箱 ${toAddr} 未匹配到办签账号` };
                }

                let visaStatus: string | null = null;
                let note = "";
                if (isLlmConfigured()) {
                    const prompt = `${pl.ai_prompt || "分析这封签证邮件"}\n\n邮件标题：${subject}\n邮件正文：${snippet}\n\n请只返回 JSON：{"visa_status": "submitted|to_embassy|returning|ready_pickup|completed|null", "alert": "若有补件/异常/预约确认则简短总结，否则空字符串"}`;
                    const raw = await llmChat([{ role: "user", content: prompt }], { maxTokens: 200 }).catch(() => "");
                    const m = raw.match(/\{[\s\S]*\}/);
                    if (m) {
                        try {
                            const parsed = JSON.parse(m[0]);
                            if (parsed.visa_status && parsed.visa_status !== "null") visaStatus = String(parsed.visa_status);
                            if (parsed.alert) note = String(parsed.alert);
                        } catch {}
                    }
                } else {
                    const hay = `${subject} ${snippet}`.toLowerCase();
                    if (/ready for collection|ready to collect|passport.*ready/.test(hay)) visaStatus = "ready_pickup";
                    else if (/returned to.*tls|returned to.*vfs|on its way back/.test(hay)) visaStatus = "returning";
                    else if (/transferred to.*embassy|transferred to.*consulate/.test(hay)) visaStatus = "to_embassy";
                    else if (/appointment confirmation|payment required/.test(hay)) note = `收到预约确认邮件：${subject}`;
                }

                if (!visaStatus && !note) {
                    return { ...base, status: "skipped", detail: `邮件「${subject.slice(0, 40)}」无需更新订单状态` };
                }

                const { appendRemark } = await import("../order/order.service");
                for (const acc of matched) {
                    if (visaStatus) {
                        await accountPoolRepo.update({ id: acc.id }, { visa_status: visaStatus as any, visa_status_time: now });
                    }
                    if (note && acc.order_id) {
                        await appendRemark(acc.order_id, `[AI 邮件识别] ${note}`, "auto").catch(() => {});
                    }
                }
                return {
                    ...base,
                    status: "ok",
                    detail: `匹配 ${matched.length} 个账号` + (visaStatus ? `，状态→${visaStatus}` : "") + (note ? `，备注：${note}` : ""),
                };
            }

            case "add_order_remark": {
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                if (!orderId) return { ...base, status: "skipped", detail: "事件未关联 order_id" };
                const { appendRemark } = await import("../order/order.service");
                const content = renderTemplate(step.params?.template || "自动化事件：{type}", { ...ev.payload, type: ev.type });
                await appendRemark(orderId, `[自动化] ${content}`, "auto");
                return { ...base, status: "ok", detail: `已写入订单 ${orderId} 备注` };
            }

            case "ai_diagnose_error": {
                const errMsg = String(ev.payload?.error || ev.payload?.message || JSON.stringify(ev.payload));
                let summary = errMsg.slice(0, 120);
                if (isLlmConfigured()) {
                    const out = await llmChat(
                        [{ role: "user", content: `${pl.ai_prompt || "简短诊断报错并给建议"}\n\n报错内容：${errMsg.slice(0, 800)}` }],
                        { maxTokens: 160 },
                    ).catch(() => "");
                    if (out.trim()) summary = out.trim();
                }
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                if (orderId) {
                    const { appendRemark } = await import("../order/order.service");
                    await appendRemark(orderId, `[AI 异常诊断] ${summary}`, "auto").catch(() => {});
                }
                return { ...base, status: "ok", detail: summary };
            }

            case "webhook": {
                const url = String(step.params?.url || "").trim();
                if (!url) return { ...base, status: "skipped", detail: "未配置 Webhook URL" };
                const resp = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ event: ev.type, order_id: ev.order_id, payload: ev.payload }),
                    signal: AbortSignal.timeout(5000),
                });
                return { ...base, status: resp.ok ? "ok" : "error", detail: `Webhook HTTP ${resp.status}` };
            }

            default:
                return { ...base, status: "skipped", detail: `未知动作类型: ${step.type}` };
        }
    } catch (e: any) {
        return { ...base, status: "error", detail: e instanceof Error ? e.message : String(e) };
    }
}

let workerRunning = false;

export async function processNextPendingEvents(): Promise<number> {
    if (workerRunning) return 0;
    workerRunning = true;
    let processed = 0;
    try {
        const pending = await eventRepo.find({ status: "pending" }, { limit: 10 });
        if (pending.length === 0) return 0;
        const pipelines = (await pipelineRepo.find({ enabled: true }, { limit: 200 }));

        for (const ev of pending) {
            await eventRepo.update({ id: ev.id }, { status: "processing", attempts: (ev.attempts || 0) + 1 });
            const payloadStr = JSON.stringify(ev.payload || {}).toLowerCase();
            const matchedPipelines = pipelines.filter((p) => {
                if (p.trigger_event !== "*" && p.trigger_event !== ev.type) return false;
                if (p.match_keyword && !payloadStr.includes(p.match_keyword.toLowerCase())) return false;
                return true;
            });

            const logs: EventActionLog[] = [...(ev.actions_taken || [])];
            let hasError = false;
            let lastErr = "";

            for (const pl of matchedPipelines) {
                for (const step of pl.actions || []) {
                    const log = await runActionStep(ev, pl, step);
                    logs.push(log);
                    if (log.status === "error") {
                        hasError = true;
                        lastErr = log.detail;
                    }
                }
            }

            const attempts = (ev.attempts || 0) + 1;
            const finalStatus: AutomationEventStatus = hasError
                ? (attempts >= (ev.max_attempts || 3) ? "failed" : "pending")
                : "done";

            await eventRepo.update(
                { id: ev.id },
                { status: finalStatus, error: hasError ? lastErr : null, actions_taken: logs },
            );
            processed++;
        }
    } finally {
        workerRunning = false;
    }
    return processed;
}

async function pollRecentEmailsToEvents(): Promise<void> {
    try {
        const res: any = await emailClient.listEmails({ limit: 10 });
        const list = res?.list || [];
        for (const m of list) {
            if (!m?.id) continue;
            await emitEvent({
                type: "email.received",
                source: "email-typer",
                dedupe_key: `email:${m.id}`,
                payload: {
                    email_id: m.id,
                    from: m.from || "",
                    to: m.to || "",
                    subject: m.subject || "",
                    snippet: String(m.text || m.snippet || "").slice(0, 500),
                },
            });
        }
    } catch {
        // 静默忽略邮箱轮询瞬时失败
    }
}

let started = false;
export function startAutomationEngine(): void {
    if (started) return;
    started = true;
    void seedDefaultPipelines().then((r) => {
        if (r.seeded > 0) console.log(`[Automation] seeded ${r.seeded} built-in pipelines (total=${r.total})`);
    });
    setInterval(() => {
        void processNextPendingEvents().catch((e) => console.error("[Automation] worker error:", e));
    }, 5000);
    setInterval(() => {
        void pollRecentEmailsToEvents();
    }, 120_000);
    console.log("[Automation] Event Bus & persistent queue worker started (5s tick, 2m email bridge)");
}
