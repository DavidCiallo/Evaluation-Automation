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
import type { PoolAccountEntity, PoolPlatform } from "../../../shared/modules/account-pool/account-pool.entity";
import { STANDARD_PLUGIN_ID, effectiveCustomers, type StandardPluginData } from "../../../shared/modules/order/plugins/standard.manifest";

const mailCursorRepo: Repository<{ id: string; value: string }> = Repository.instance("SyncSeq");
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
        id: "builtin_vfs_appointment_pdf",
        name: "VFS 预约确认信 PDF → 按人名/护照号自动精准归单",
        description: "支持一邮多单（共享 VFS 账号）：收到 VFS Appointment Confirmation 邮件后自动下载 PDF 附件，提取申请人姓名、护照号与预约时间，精准匹配到对应客户订单并写入预约时间与预约信凭证。",
        enabled: true,
        is_builtin: true,
        trigger_event: "email.received",
        match_keyword: "Appointment Confirmation",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "vfs_pdf_match" }],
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
        description: "当 VisaGo 新建订单同步过来时，记录事件流、自动豁免信息确认并尝试匹配内置表单与刷新进度。",
        enabled: true,
        is_builtin: true,
        trigger_event: "visago.order_created",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "refresh_order_forms" }, { type: "waive_visago_confirmation" }],
    },
    {
        id: "builtin_confirmation_allocate",
        name: "确认单全部回签 → 自动分配办签账号并挂接客户",
        description: "当订单内所有客户确认单全部回签后，自动从邮箱池分配办签账号并挂接客户。",
        enabled: true,
        is_builtin: true,
        trigger_event: "confirmation.signed",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "auto_allocate_accounts" }],
    },
    {
        id: "builtin_appointment_init_materials",
        name: "预约成功 → 自动初始化材料清单并归入预约信",
        description: "当订单获取到实际预约时间后，自动按签证类型初始化标准材料清单并将已有预约信 PDF 归入。",
        enabled: true,
        is_builtin: true,
        trigger_event: "appointment.booked",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "init_materials" }],
    },
    {
        id: "builtin_materials_auto_pack",
        name: "材料全部就绪 → 自动打包 ZIP 并推送至 VisaGo",
        description: "当订单所有客户的材料清单全部就绪后，自动打包为 ZIP 压缩包并推送至 VisaGo。",
        enabled: true,
        is_builtin: true,
        trigger_event: "materials.ready",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "pack_push_materials" }],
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
    {
        id: "builtin_sla_radar",
        name: "定时巡检 → SLA 临期递签与阶段滞留预警",
        description: "每 30 分钟自动巡检在办订单：检测 0~5 天内即将递签但材料未就绪的紧急订单，以及在单个阶段滞留超时的订单，按日去重写入预警备注并触发 order.sla_alert 事件。",
        enabled: true,
        is_builtin: true,
        trigger_event: "timer.tick",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "sla_radar_scan" }],
    },
    {
        id: "builtin_post_submission_complete",
        name: "定时巡检 → 递签满 48h 自动完结（保留异常提醒）",
        description: "每 30 分钟自动巡检在办订单账号：实际递签日期已满 48 小时且无补件/拒签/面试/取消等异常提醒时，自动将签证状态推为已完结。",
        enabled: true,
        is_builtin: true,
        trigger_event: "timer.tick",
        match_keyword: "",
        mode: "rule",
        ai_prompt: "",
        actions: [{ type: "auto_complete_submitted" }],
    },
];

export async function seedDefaultPipelines(): Promise<{ seeded: number; total: number }> {
    const existing = await pipelineRepo.find({}, { limit: 500 });
    const existingById = new Map(existing.map((p) => [p.id, p]));
    const now = Date.now();
    let seeded = 0;
    for (const bp of BUILTIN_PIPELINES) {
        const cur = existingById.get(bp.id);
        if (cur) {
            // 幂等升级既有 builtin_visago_created：补齐 waive_visago_confirmation 动作，保留用户启用状态
            if (
                bp.id === "builtin_visago_created" &&
                cur.is_builtin &&
                !(cur.actions || []).some((a) => a.type === "waive_visago_confirmation")
            ) {
                await pipelineRepo.update(
                    { id: cur.id },
                    { actions: [...(cur.actions || []), { type: "waive_visago_confirmation" }], update_time: now },
                );
            }
            continue;
        }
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

export async function getEvent(id: string): Promise<AutomationEventEntity | null> {
    return eventRepo.findOne({ id });
}

export async function retryEvent(id: string): Promise<{ ok: boolean }> {
    const ev = await eventRepo.findOne({ id });
    if (!ev) throw "event not found";
    if (ev.status !== "failed") return { ok: false };
    const ok = await eventRepo.update({ id, status: "failed" }, { status: "pending", error: null, attempts: 0, update_time: Date.now() });
    return { ok };
}

export async function retryFailedEvents(opts?: {
    type?: string;
    limit?: number;
}): Promise<{ retried: number; ids: string[] }> {
    const limit = Math.min(200, Math.max(1, Number(opts?.limit ?? 50)));
    const q: Record<string, any> = { status: "failed" };
    if (opts?.type && String(opts.type).trim()) {
        q.type = String(opts.type).trim();
    }
    const failedList = await eventRepo.find(q, { limit });
    const now = Date.now();
    const ids: string[] = [];
    for (const ev of failedList) {
        const ok = await eventRepo.update(
            { id: ev.id, status: "failed" },
            { status: "pending", attempts: 0, error: null, update_time: now },
        );
        if (ok) ids.push(ev.id);
    }
    return { retried: ids.length, ids };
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

export interface OpsDigestResult {
    active_orders: number;
    bottleneck_counts: {
        form_collection: number;
        info_confirmation: number;
        appointment: number;
        materials: number;
    };
    urgent_appointments: Array<{
        order_id: string;
        order_name: string;
        actual_place: string;
        days_left: number;
    }>;
    visa_alerts: Array<{
        order_id: string;
        order_name: string;
        account_id: string;
        email: string;
        visa_alert: string;
    }>;
    stalled_orders: Array<{
        order_id: string;
        order_name: string;
        stage_id: string;
        dwell_hours: number;
    }>;
    done_events_24h: number;
    failed_events_24h: number;
    mail_bridge_error: string | null;
    pending_events: number;
    processing_events: number;
    oldest_pending_at: number | null;
    active_pipelines: number;
    generated_at: number;
}

const OPS_STALL_HOURS: Partial<Record<string, number>> = {
    form_collection: 72,
    info_confirmation: 72,
    account_allocation: 48,
    registration: 72,
    materials: 120,
};

function extractVisaAlertText(alert: PoolAccountEntity["visa_alert"] | string): string {
    if (!alert) return "";
    if (typeof alert === "string") return alert.trim();
    return String(alert.message || "").trim();
}

export async function getOpsDigest(): Promise<OpsDigestResult> {
    const now = Date.now();
    const cutoff24h = now - 86_400_000;
    const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
    const todayStartMs = Date.parse(`${today}T00:00:00Z`);

    const [{ evaluateOrderStagesBatch }, rawOrders, rawAccounts, doneEvents, failedEvents, enabledPipelines, pending_events, processing_events, oldest] =
        await Promise.all([
            import("../order/stage.service"),
            orderRepo.find({}, { limit: 1000 }),
            accountPoolRepo.find({}, { limit: 2000 }),
            eventRepo.count({ status: "done" }, cutoff24h),
            eventRepo.count({ status: "failed" }, cutoff24h),
            pipelineRepo.count({ enabled: true }),
            eventRepo.count({ status: "pending" }),
            eventRepo.count({ status: "processing" }),
            eventRepo.find({ status: "pending" }, { oldestFirst: true, limit: 1 }),
        ]);

    const activeOrders = rawOrders.filter((o) => !o.cancelled_at && !o.delete_time);
    const stageMap = await evaluateOrderStagesBatch(activeOrders);

    const activeOrderMap = new Map<string, OrderEntity>();
    for (const o of activeOrders) activeOrderMap.set(o.id, o);

    const accountsByOrder = new Map<string, PoolAccountEntity[]>();
    const rawVisaAlerts: Array<{
        order_id: string;
        order_name: string;
        account_id: string;
        email: string;
        visa_alert: string;
        alert_time: number;
    }> = [];

    for (const acc of rawAccounts) {
        if (acc.archived || acc.delete_time) continue;
        const parentOrder = activeOrderMap.get(acc.order_id);
        if (!parentOrder) continue;

        const list = accountsByOrder.get(acc.order_id) || [];
        list.push(acc);
        accountsByOrder.set(acc.order_id, list);

        const alertText = extractVisaAlertText(acc.visa_alert);
        if (alertText) {
            const alertTime =
                acc.visa_alert && typeof acc.visa_alert === "object" ? Number(acc.visa_alert.time || 0) : 0;
            rawVisaAlerts.push({
                order_id: parentOrder.id,
                order_name: parentOrder.order_name || parentOrder.customer_name || parentOrder.id,
                account_id: acc.id,
                email: acc.email || "",
                visa_alert: alertText,
                alert_time: alertTime,
            });
        }
    }

    let activeCount = 0;
    const bottleneck_counts = {
        form_collection: 0,
        info_confirmation: 0,
        appointment: 0,
        materials: 0,
    };
    const urgent_appointments: OpsDigestResult["urgent_appointments"] = [];
    const stalled_orders: OpsDigestResult["stalled_orders"] = [];

    for (const o of activeOrders) {
        const evStage = stageMap.get(o.id);
        if (!evStage || evStage.all_done) continue;
        activeCount++;

        const orderName = o.order_name || o.customer_name || o.id;
        if (evStage.current === "form_collection") bottleneck_counts.form_collection++;
        else if (evStage.current === "info_confirmation") bottleneck_counts.info_confirmation++;
        else if (evStage.current === "appointment") bottleneck_counts.appointment++;
        else if (evStage.current === "materials") bottleneck_counts.materials++;

        const matStage = evStage.stages.find((s) => s.id === "materials");
        const materialsNotReady = Boolean(matStage && matStage.state !== "done" && matStage.state !== "skipped");
        if (materialsNotReady) {
            const orderAccounts = accountsByOrder.get(o.id) || [];
            let minDaysLeft: number | null = null;
            let soonestActualPlace = "";
            for (const acc of orderAccounts) {
                const rawPlace = String(acc.actual_place || "").trim();
                const m = rawPlace.match(/(\d{4}-\d{2}-\d{2})/);
                if (!m) continue;
                const apptMs = Date.parse(`${m[1]}T00:00:00Z`);
                if (!Number.isFinite(apptMs)) continue;
                const daysLeft = Math.floor((apptMs - todayStartMs) / 86_400_000);
                if (daysLeft >= 0 && daysLeft <= 5) {
                    if (minDaysLeft === null || daysLeft < minDaysLeft) {
                        minDaysLeft = daysLeft;
                        soonestActualPlace = rawPlace;
                    }
                }
            }
            if (minDaysLeft !== null) {
                urgent_appointments.push({
                    order_id: o.id,
                    order_name: orderName,
                    actual_place: soonestActualPlace,
                    days_left: minDaysLeft,
                });
            }
        }

        const thresholdHours = OPS_STALL_HOURS[evStage.current];
        if (thresholdHours) {
            const curIdx = evStage.stages.findIndex((s) => s.id === evStage.current);
            let stageEnteredAt = o.create_time || now;
            for (let i = curIdx - 1; i >= 0; i--) {
                const ct = evStage.stages[i]?.completed_time;
                if (typeof ct === "number" && ct > 0) {
                    stageEnteredAt = ct;
                    break;
                }
            }
            const dwellHours = Math.floor(Math.max(0, (now - stageEnteredAt) / 3_600_000));
            if (dwellHours > thresholdHours) {
                stalled_orders.push({
                    order_id: o.id,
                    order_name: orderName,
                    stage_id: evStage.current,
                    dwell_hours: dwellHours,
                });
            }
        }
    }

    urgent_appointments.sort((a, b) => a.days_left - b.days_left);
    stalled_orders.sort((a, b) => b.dwell_hours - a.dwell_hours);
    rawVisaAlerts.sort((a, b) => b.alert_time - a.alert_time);
    // Several accounts on an order can report the same alert. Keep the newest
    // copy for the dashboard while preserving distinct alerts on the order.
    const seenVisaAlerts = new Set<string>();
    const visaAlerts = rawVisaAlerts.filter(({ order_id, visa_alert }) => {
        const key = JSON.stringify([order_id, visa_alert]);
        if (seenVisaAlerts.has(key)) return false;
        seenVisaAlerts.add(key);
        return true;
    });

     return {
        active_orders: activeCount,
        bottleneck_counts,
        urgent_appointments: urgent_appointments.slice(0, 15),
        visa_alerts: visaAlerts.slice(0, 15).map(({ alert_time: _t, ...rest }) => rest),
        stalled_orders: stalled_orders.slice(0, 15),
        done_events_24h: doneEvents,
        failed_events_24h: failedEvents,
        mail_bridge_error: emailPollingError,
        pending_events,
        processing_events,
        oldest_pending_at: oldest[0]?.create_time ?? null,
        active_pipelines: enabledPipelines,
        generated_at: now,
    };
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

            case "auto_allocate_accounts": {
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                if (!orderId) return { ...base, status: "skipped", detail: "事件未关联 order_id" };
                const { autoAllocateAccountsForOrder } = await import("../account-pool/account-pool.service");
                const res: any = await autoAllocateAccountsForOrder(orderId);
                const allocated = Number(res?.allocated ?? res?.created ?? 0);
                return {
                    ...base,
                    status: allocated > 0 ? "ok" : "skipped",
                    detail: res?.message || (allocated > 0 ? `已自动分配 ${allocated} 个办签账号` : "无需新分配办签账号"),
                };
            }

            case "init_materials": {
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                if (!orderId) return { ...base, status: "skipped", detail: "事件未关联 order_id" };
                const { dispatchPluginAction } = await import("../order/order.service");
                const { result } = await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "auto-init-materials", {});
                const initialized = Number(result?.initialized_customers ?? result?.initialized ?? 0);
                const attached = Number(result?.attached_vouchers ?? result?.attached ?? 0);
                return {
                    ...base,
                    status: initialized > 0 || attached > 0 ? "ok" : "skipped",
                    detail:
                        result?.message ||
                        (initialized > 0 || attached > 0
                            ? `已初始化 ${initialized} 位客户材料清单${attached > 0 ? `并归入 ${attached} 份预约信` : ""}`
                            : "材料清单均已初始化"),
                };
            }

            case "pack_push_materials": {
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                if (!orderId) return { ...base, status: "skipped", detail: "事件未关联 order_id" };
                const { dispatchPluginAction } = await import("../order/order.service");
                const { result } = await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "pack-materials", {});
                return {
                    ...base,
                    status: "ok",
                    detail: result?.pushed_to_visago
                        ? `已打包 ${result.file_count || 0} 份材料并推送至 VisaGo`
                        : result?.delivery_status === "pending"
                            ? "材料包已生成，等待 VisaGo 接收，系统将自动重试"
                            : `已打包 ${result?.file_count || 0} 份材料为 ZIP`,
                };
            }

            case "waive_visago_confirmation": {
                const orderId = ev.order_id || String(ev.payload?.order_id || "").trim();
                if (!orderId) return { ...base, status: "skipped", detail: "事件未关联 order_id" };
                const order = await orderRepo.findOne({ id: orderId });
                if (!order || order.cancelled_at || order.delete_time) {
                    return { ...base, status: "skipped", detail: "订单不存在或已取消" };
                }
                const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                if (std.stageWaivers?.info_confirmation) {
                    return { ...base, status: "skipped", detail: "信息确认阶段已豁免" };
                }
                const { dispatchPluginAction } = await import("../order/order.service");
                await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "waive-stage", {
                    stage: "info_confirmation",
                    reason: "VisaGo 来源",
                    by: "VisaGo",
                });
                return { ...base, status: "ok", detail: "已自动豁免信息确认阶段（VisaGo 来源）" };
            }

            case "vfs_pdf_match": {
                const emailId = String(ev.payload?.email_id || "").trim();
                const namailAccount = String(ev.payload?.namail_account || "").trim();
                const namailMailId = ev.payload?.namail_mail_id;
                const isNamail = ev.source === "namail" && Boolean(namailAccount) && namailMailId != null && String(namailMailId) !== "";
                const fromAddr = String(ev.payload?.from || "").toLowerCase();
                const toRaw = String(ev.payload?.to || "");
                const firstTo = toRaw.split(/[,;\s]+/).map((s) => s.trim()).find((s) => s.includes("@")) || "";
                if (!isNamail && !emailId) return { ...base, status: "skipped", detail: "缺少 email_id 或 namail 邮件标识" };
                if (fromAddr && !fromAddr.includes("vfsglobal") && !fromAddr.includes("vfs")) {
                    return { ...base, status: "skipped", detail: `非 VFS 发件人（${fromAddr}）` };
                }

                let atts: any[] = [];
                let namailMod: typeof import("../../lib/namail-client") | null = null;
                if (isNamail) {
                    namailMod = await import("../../lib/namail-client");
                    const detail = await namailMod.namailClient.getMailDetail(namailAccount, namailMailId);
                    atts = Array.isArray(detail?.attachments) ? detail!.attachments : [];
                } else {
                    const detail = await emailClient.getEmailDetail(emailId);
                    atts = Array.isArray(detail?.attachments) ? detail!.attachments : [];
                }
                const pdfIndices = atts
                    .map((a: any, idx: number) => ({
                        idx,
                        filename: String(a?.filename || ""),
                        ct: String(a?.contentType || ""),
                        rawContent: typeof a?.content === "string" ? a.content : "",
                        attId: a?.id,
                    }))
                    .filter((x) => x.filename.toLowerCase().endsWith(".pdf") || x.ct.toLowerCase().includes("pdf"));
                if (pdfIndices.length === 0) {
                    return { ...base, status: "skipped", detail: "邮件不含 PDF 预约信附件" };
                }

                const { parseVfsAppointmentPdf } = await import("../../lib/vfs-pdf");
                const { saveSurveyUpload } = await import("../survey/survey.service");
                const { appendRemark, ensureFormOrWaiveOnAppointment } = await import("../order/order.service");

                const activeOrders = (await orderRepo.find({}, { limit: 1000 })).filter((o) => !o.cancelled_at && !o.delete_time);
                const normName = (s: string) => s.replace(/[^A-Za-z]+/g, " ").trim().toUpperCase();

                const matchedLogs: string[] = [];
                let parsedApplicants = 0;

                for (const pdfMeta of pdfIndices) {
                    let dl: { buffer: Buffer; filename?: string } | null = null;
                    if (isNamail && namailMod) {
                        if (pdfMeta.rawContent) {
                            dl = {
                                buffer: Buffer.from(pdfMeta.rawContent, "base64"),
                                filename: pdfMeta.filename || "vfs_appointment.pdf",
                            };
                        } else {
                            const key = pdfMeta.attId ?? (pdfMeta.filename || pdfMeta.idx);
                            dl = await namailMod.namailClient.downloadAttachment(namailAccount, namailMailId, key);
                            if (!dl && key !== pdfMeta.idx) {
                                dl = await namailMod.namailClient.downloadAttachment(namailAccount, namailMailId, pdfMeta.idx);
                            }
                        }
                    } else {
                        dl = await emailClient.downloadAttachment(emailId, pdfMeta.idx);
                    }
                    if (!dl || !dl.buffer || dl.buffer.length === 0) continue;
                    const parsed = parseVfsAppointmentPdf(dl.buffer);
                    if (parsed.applicants.length === 0) continue;
                    parsedApplicants += parsed.applicants.length;

                    const savedPdf = await saveSurveyUpload(pdfMeta.filename || dl.filename || "vfs_appointment.pdf", dl.buffer.toString("base64"));

                    for (const app of parsed.applicants) {
                        const targetPassport = app.passport_no.replace(/\s+/g, "").toUpperCase();
                        const targetName = normName(app.name);
                        const targetParts = targetName.split(" ").filter(Boolean);
                        const targetReversed = targetParts.length >= 2 ? [...targetParts].reverse().join(" ") : targetName;

                        const recipients = String(ev.payload?.to || "").toLowerCase().match(/[\w.+%-]+@[\w.-]+/g) || [];
                        const candidates = activeOrders.flatMap((order) => {
                            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                            return (std.forms || []).flatMap((form) => {
                                const fields = form.extraction?.fields || {};
                                const passport = String(fields.passport_no || "").replace(/\s+/g, "").toUpperCase();
                                const name = normName([fields.surname_pinyin, fields.givenname_pinyin].filter(Boolean).join(" "));
                                if (passport && targetPassport) {
                                    return passport === targetPassport ? [{ order, customerId: form.customer_id, exact: true }] : [];
                                }
                                return name && (name === targetName || name === targetReversed)
                                    ? [{ order, customerId: form.customer_id, exact: false }] : [];
                            });
                        });
                        let eligible = candidates.filter((candidate) => candidate.exact);
                        if (!eligible.length && recipients.length) {
                            const accounts = await accountPoolRepo.find({ order_id: { $in: [...new Set(candidates.map((x) => x.order.id))] } });
                            eligible = candidates.filter((candidate) => accounts.some((account) =>
                                !account.archived && account.order_id === candidate.order.id
                                && recipients.some((address) => address === String(account.email || "").toLowerCase())
                                && (account.customer_ids || []).includes(candidate.customerId),
                            ));
                        }
                        const unique = [...new Map(eligible.map((candidate) =>
                            [candidate.order.id + ":" + candidate.customerId, candidate],
                        )).values()];
                        if (unique.length !== 1) continue;
                        const [{ order: hitOrder, customerId: hitCustomerId, exact }] = unique;
                        const matchedBy = exact ? "护照号" : "邮箱及姓名拼音";
                        if (!hitOrder) {
                            matchedLogs.push(`${app.name}(${targetPassport}) 未匹配到在办订单`);
                            continue;
                        }

                        const actualPlace = parsed.city ? `${app.appointment_time} ${parsed.city}` : app.appointment_time;
                        const orderAccounts = await accountPoolRepo.find({ order_id: hitOrder.id }, { limit: 100 });
                        let vfsAcct = orderAccounts.find((a) => !a.archived && (a.platforms || []).includes("vfs"));
                        const customers = effectiveCustomers(hitOrder);
                        const cust = customers.find((c) => c.id === hitCustomerId) || customers[0];

                        const voucher = {
                            file_id: nanoid(8),
                            filename: pdfMeta.filename || savedPdf.filename,
                            storage_name: savedPdf.url,
                            content_type: "application/pdf",
                            upload_time: now,
                        };

                        let actualPlaceNewlySet = false;
                        if (!vfsAcct) {
                            vfsAcct = {
                                id: nanoid(8),
                                create_time: now,
                                update_time: now,
                                delete_time: null,
                                order_id: hitOrder.id,
                                seq: orderAccounts.length + 1,
                                label: `${cust?.destination || "VFS"} 共享账号`,
                                email: firstTo,
                                mailbox_id: null,
                                mailbox_labels: [],
                                grant_end_time: null,
                                password: "",
                                customer_ids: hitCustomerId ? [hitCustomerId] : customers.map((c) => c.id),
                                platforms: ["vfs"],
                                departure: cust?.departure || "",
                                destination: cust?.destination || "",
                                archived: false,
                                archived_reason: null,
                                fv_numbers: {},
                                tls_links: [],
                                expected_place: "",
                                actual_place: actualPlace,
                                vouchers: [],
                                appointment_vouchers: [voucher],
                                visa_status: "pending",
                                remark: `VFS 预约信自动归单（${app.reference_number || parsed.group_urn}）`,
                                error: null,
                                task_id: null,
                                registered_time: now,
                                version: 1,
                            };
                            await accountPoolRepo.insert(vfsAcct);
                            actualPlaceNewlySet = Boolean(actualPlace);
                        } else {
                            const prevActualPlace = String(vfsAcct.actual_place || "").trim();
                            const existingVouchers = vfsAcct.appointment_vouchers || [];
                            const nextVouchers = existingVouchers.some((v) => v.filename === voucher.filename)
                                ? existingVouchers
                                : [...existingVouchers, voucher];
                            const nextCids = hitCustomerId && !(vfsAcct.customer_ids || []).includes(hitCustomerId)
                                ? [...(vfsAcct.customer_ids || []), hitCustomerId]
                                : (vfsAcct.customer_ids || []);
                            await accountPoolRepo.update(
                                { id: vfsAcct.id },
                                {
                                    email: vfsAcct.email || firstTo,
                                    customer_ids: nextCids,
                                    actual_place: actualPlace,
                                    appointment_vouchers: nextVouchers,
                                    update_time: now,
                                },
                            );
                            actualPlaceNewlySet = Boolean(actualPlace) && prevActualPlace !== actualPlace;
                        }

                        if (actualPlaceNewlySet && vfsAcct.order_id) {
                            void emitEvent({
                                type: "appointment.booked",
                                source: "email",
                                order_id: vfsAcct.order_id,
                                dedupe_key: `appt:${vfsAcct.id}:${actualPlace}`,
                                payload: { order_id: vfsAcct.order_id, account_id: vfsAcct.id, actual_place: actualPlace },
                            }).catch(() => {});
                        }

                        await appendRemark(
                            hitOrder.id,
                            `[VFS 自动归单] 共享邮箱 ${firstTo || toRaw} 收到预约信 ${voucher.filename}，按${matchedBy}匹配成功，已自动填入预约时间「${actualPlace}」并挂接预约信 PDF`,
                            "auto",
                        ).catch(() => {});
                        await ensureFormOrWaiveOnAppointment(hitOrder.id).catch(() => {});
                        matchedLogs.push(`${app.name} → 订单 #${hitOrder.id} (${actualPlace})`);
                    }
                }

                if (parsedApplicants === 0) {
                    return { ...base, status: "skipped", detail: "PDF 未提取到 VFS 申请人预约信息" };
                }
                return {
                    ...base,
                    status: matchedLogs.some((l) => l.includes("→ 订单")) ? "ok" : "skipped",
                    detail: matchedLogs.join("；"),
                };
            }

            case "ai_email_order_update": {
                const toAddr = String(ev.payload?.to || "").toLowerCase();
                const subject = String(ev.payload?.subject || "");
                let snippet = String(ev.payload?.text || ev.payload?.snippet || "").trim();

                const bookingDate = /(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2})/;
                const isBooking = /预约信|预约成功|\[nsvisa\]/i.test(subject);
                if (isBooking && /取消|改约|改期|未成功|失败|cancel|reschedul/i.test(subject)) {
                    return { ...base, status: "skipped", detail: "预约变更或取消邮件，请人工核对" };
                }
                const addresses: string[] = toAddr.match(/[a-z0-9.!#$%&*+\/=?^_{|}~-]+@[a-z0-9.-]+/gi) || [];
                if (!addresses.length) return { ...base, status: "skipped", detail: "邮件无收件人地址" };
                const matched = (await accountPoolRepo.find()).filter((a) =>
                    !a.archived && !a.delete_time && addresses.includes(String(a.email || "").trim().toLowerCase()),
                );
                if (!matched.length) return { ...base, status: "skipped", detail: "收件箱未匹配到办签账号" };

                // 列表接口不含正文：命中账号后再按需拉取完整正文（自动剥离 HTML）
                if (snippet.length < 40 || (isBooking && !bookingDate.test(subject + " " + snippet))) {
                    const stripHtml = (h: string) =>
                        String(h || "")
                            .replace(/<head[\s\S]*?<\/head>/gi, " ")
                            .replace(/<style[\s\S]*?<\/style>/gi, " ")
                            .replace(/<script[\s\S]*?<\/script>/gi, " ")
                            .replace(/<!--[\s\S]*?-->/g, " ")
                            .replace(/<[^>]+>/g, " ")
                            .replace(/&nbsp;/gi, " ")
                            .replace(/&amp;/gi, "&")
                            .replace(/\s+/g, " ")
                            .trim();
                    try {
                        if (ev.source === "namail" && ev.payload?.namail_account && ev.payload?.namail_mail_id) {
                            const { namailClient } = await import("../../lib/namail-client");
                            const det = await namailClient.getMailDetail(
                                String(ev.payload.namail_account),
                                ev.payload.namail_mail_id,
                            );
                            const t = (det?.text || "").trim();
                            const h = stripHtml(det?.html || "");
                            const rawBody = h.length > t.length ? h : (t || det?.summary || "");
                            if (rawBody) snippet = rawBody;
                        } else if (ev.payload?.email_id) {
                            const det = await emailClient.getEmailDetail(String(ev.payload.email_id));
                            const t = (det?.text || "").trim();
                            const h = stripHtml(det?.html || "");
                            const rawBody = h.length > t.length ? h : t;
                            if (rawBody) snippet = rawBody;
                        }
                    } catch {
                        // ignore body fetch error, proceed with subject
                    }
                }
                snippet = snippet.slice(0, 8000);

                if (isBooking) {
                    const CITY_RULES: Array<[RegExp, string]> = [
                        [/\bLondon\b|伦敦/i, "伦敦"],
                        [/\bManchester\b|曼彻斯特|曼城/i, "曼彻斯特"],
                        [/\bEdinburgh\b|爱丁堡/i, "爱丁堡"],
                        [/\bBeijing\b|北京/i, "北京"],
                        [/\bShanghai\b|上海/i, "上海"],
                        [/\bGuangzhou\b|广州/i, "广州"],
                        [/\bShenzhen\b|深圳/i, "深圳"],
                        [/\bChengdu\b|成都/i, "成都"],
                        [/\bChongqing\b|重庆/i, "重庆"],
                        [/\bChangsha\b|长沙/i, "长沙"],
                        [/\bWuhan\b|武汉/i, "武汉"],
                        [/\bFuzhou\b|福州/i, "福州"],
                        [/\bJinan\b|济南/i, "济南"],
                        [/\bShenyang\b|沈阳/i, "沈阳"],
                        [/\bHangzhou\b|杭州/i, "杭州"],
                        [/\bNanjing\b|南京/i, "南京"],
                    ];
                    const COUNTRY_RULES: Array<[RegExp, string, PoolPlatform]> = [
                        [/葡萄牙签?|Portugal/i, "葡萄牙", "vfs"],
                        [/意大利签?|Italy/i, "意大利", "vfs"],
                        [/冰岛签?|Iceland/i, "冰岛", "vfs"],
                        [/芬兰签?|Finland/i, "芬兰", "vfs"],
                        [/西班牙签?|Spain/i, "西班牙", "bls"],
                        [/挪威签?|Norway/i, "挪威", "vfs"],
                        [/瑞典签?|Sweden/i, "瑞典", "vfs"],
                        [/瑞士签?|Switzerland/i, "瑞士", "tls"],
                        [/德国签?|Germany/i, "德国", "tls"],
                        [/希腊签?|Greece/i, "希腊", "vfs"],
                        [/荷兰签?|Netherlands/i, "荷兰", "vfs"],
                        [/法签|法国签?|France/i, "法国", "tls"],
                    ];
                    const dtMatch = subject.match(bookingDate) || snippet.match(bookingDate);
                    const dateText = dtMatch?.[1].replace(/ +(\d{1,2}):/, (_, hour: string) => " " + hour.padStart(2, "0") + ":") || "";
                    if (!dateText || !Number.isFinite(Date.parse(dateText.replace(/\s+/, "T")))) {
                        return { ...base, status: "skipped", detail: "预约信缺少可核实的日期时间，请人工处理" };
                    }
                    const cityHit = CITY_RULES.find(([re]) => re.test(subject + " " + snippet))?.[1] || "";
                    const countryHit = COUNTRY_RULES.find(([re]) => re.test(subject));
                    const bookedCountry = countryHit?.[1] || "";
                    const actualPlaceNs = [dateText, cityHit].filter(Boolean).join(" ");

                    const orderIds = [...new Set(matched.map((acc) => acc.order_id))];
                    const activeOrders = (await orderRepo.find({ id: { $in: orderIds } }))
                        .filter((order) => !order.cancelled_at && !order.delete_time);
                    const tokens = subject.toUpperCase().match(/[\p{Script=Han}]+|[A-Z]+/gu) || [];
                    const normalizedSubject = " " + tokens.join(" ") + " ";
                    const candidates = activeOrders.flatMap((order) => {
                        const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                        return effectiveCustomers(order).flatMap((customer) => {
                            const account = matched.find((acc) => acc.order_id === order.id && (acc.customer_ids || []).includes(customer.id));
                            if (!account) return [];
                            const name = String(customer.name || "").trim().toUpperCase();
                            const fields = (std.forms || []).find((f) => f.customer_id === customer.id)?.extraction?.fields;
                            const surname = String(fields?.surname_pinyin || fields?.surname || "").trim().toUpperCase();
                            const given = String(fields?.givenname_pinyin || fields?.given_name || "").trim().toUpperCase();
                            const matchName = name.length >= 2 && normalizedSubject.includes(" " + name + " ");
                            const matchPinyin = surname && given && [surname + " " + given, given + " " + surname]
                                .some((full) => normalizedSubject.includes(" " + full + " "));
                            return matchName || matchPinyin ? [{ order, customer, account }] : [];
                        });
                    });
                    if (candidates.length !== 1) {
                        return { ...base, status: "skipped", detail: "预约信未唯一匹配收件邮箱下的申请人，请人工确认" };
                    }
                    const [{ order: hitOrder, customer, account: mailboxAccount }] = candidates;
                    const hitCustomerId = customer.id;
                    const hitCustomerName = customer.name;
                    const bookedPlatform = countryHit?.[2] || mailboxAccount.platforms?.[0];
                    if (!bookedPlatform) return { ...base, status: "skipped", detail: "无法确认预约平台，请人工核对" };

                    const now = Date.now();
                    const { appendRemark, ensureFormOrWaiveOnAppointment } = await import("../order/order.service");
                    const std = (hitOrder.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                    const existingTracks = Array.isArray(std.country_tracks) ? [...std.country_tracks] : [];
                    const primaryCountry = effectiveCustomers(hitOrder)[0]?.destination
                        || (hitOrder.visa_type === "fr" ? "法国" : hitOrder.visa_type === "es" ? "西班牙" : "");
                    if (bookedCountry && existingTracks.length === 0 && primaryCountry && primaryCountry !== bookedCountry) {
                        const platform = COUNTRY_RULES.find(([, country]) => country === primaryCountry)?.[2];
                        existingTracks.push({
                            id: nanoid(6),
                            country: primaryCountry,
                            visa_type: hitOrder.visa_type || "schengen",
                            platforms: platform ? [platform] : [],
                            status: "primary",
                            created_time: hitOrder.create_time,
                        });
                    }
                    let tracksChanged = false;
                    if (bookedCountry && !existingTracks.some((t) => t.country === bookedCountry && t.status !== "archived")) {
                        existingTracks.push({
                            id: `trk_${nanoid(6)}`,
                            country: bookedCountry,
                            visa_type: bookedCountry === "法国" ? "fr" : bookedCountry === "西班牙" ? "es" : "schengen",
                            platforms: [bookedPlatform],
                            status: existingTracks.length === 0 ? "primary" : "parallel",
                            created_time: now,
                            updated_time: now,
                            note: actualPlaceNs ? `NSVisa 已出号：${actualPlaceNs}` : "NSVisa 预约信来源",
                        });
                        tracksChanged = true;
                    }
                    if (tracksChanged) {
                        await orderRepo.update(
                            { id: hitOrder.id },
                            {
                                data: { ...(hitOrder.data || {}), [STANDARD_PLUGIN_ID]: { ...std, country_tracks: existingTracks } },
                                version: (hitOrder.version || 1) + 1,
                                update_time: now,
                            },
                        );
                    }

                    if (actualPlaceNs) {
                        const orderAccts = (await accountPoolRepo.find({ order_id: hitOrder.id }, { limit: 100 })).filter((a) => !a.archived && !a.delete_time);
                        let targetAcct = orderAccts.find(
                            (a) =>
                                addresses.includes(String(a.email || "").trim().toLowerCase()) &&
                                (a.platforms || []).includes(bookedPlatform) &&
                                (!bookedCountry || String(a.destination || "").includes(bookedCountry)) &&
                                (!hitCustomerId || (a.customer_ids || []).includes(hitCustomerId)),
                        );
                        let newlySet = false;
                        if (!targetAcct) {
                            const cust = effectiveCustomers(hitOrder).find((c) => c.id === hitCustomerId) || effectiveCustomers(hitOrder)[0];
                            targetAcct = {
                                id: nanoid(8),
                                create_time: now,
                                update_time: now,
                                delete_time: null,
                                order_id: hitOrder.id,
                                seq: orderAccts.length + 1,
                                label: `${bookedCountry || "NSVisa"} 预约账号`,
                                email: mailboxAccount.email,
                                mailbox_id: null,
                                mailbox_labels: [],
                                grant_end_time: null,
                                password: "",
                                customer_ids: hitCustomerId ? [hitCustomerId] : effectiveCustomers(hitOrder).map((c) => c.id),
                                platforms: [bookedPlatform],
                                departure: cust?.departure || "英国",
                                destination: bookedCountry || cust?.destination || "",
                                archived: false,
                                archived_reason: null,
                                fv_numbers: {},
                                tls_links: [],
                                expected_place: "",
                                actual_place: actualPlaceNs,
                                vouchers: [],
                                appointment_vouchers: [],
                                visa_status: "pending",
                                remark: `NSVisa 预约信自动归单：${subject}`,
                                error: null,
                                task_id: null,
                                registered_time: now,
                                version: 1,
                            };
                            await accountPoolRepo.insert(targetAcct);
                            newlySet = true;
                        } else if (targetAcct.actual_place !== actualPlaceNs) {
                            await accountPoolRepo.update(
                                { id: targetAcct.id },
                                { actual_place: actualPlaceNs, update_time: now, version: (targetAcct.version || 1) + 1 },
                            );
                            newlySet = true;
                        }
                        if (newlySet) {
                            void emitEvent({
                                type: "appointment.booked",
                                source: "email",
                                order_id: hitOrder.id,
                                dedupe_key: `nsvisa:${targetAcct.id}:${actualPlaceNs}`,
                                payload: { order_id: hitOrder.id, account_id: targetAcct.id, actual_place: actualPlaceNs },
                            }).catch(() => {});
                        }
                        await ensureFormOrWaiveOnAppointment(hitOrder.id).catch(() => {});
                    }

                    await appendRemark(
                        hitOrder.id,
                        `[NSVisa 预约信] ${hitCustomerName}${bookedCountry ? `（${bookedCountry}）` : ""}${actualPlaceNs ? ` 已出号：${actualPlaceNs}` : ` 收到预约信：${subject}`}`,
                        "auto",
                    ).catch(() => {});
                    return {
                        ...base,
                        status: "ok",
                        detail: `NSVisa 自动归单：${hitCustomerName} → #${hitOrder.id}${bookedCountry ? ` [${bookedCountry}]` : ""}${actualPlaceNs ? ` ${actualPlaceNs}` : ""}`,
                    };
                }

                // 同单拆分的 fv + tls 双行属于同一笔订单，按不重复 order_id 数量判断是否歧义
                const distinctOrderIds = new Set(matched.map((a) => a.order_id));
                if (distinctOrderIds.size !== 1) {
                    return { ...base, status: "skipped", detail: "收件邮箱关联多个不同订单，请人工确认" };
                }
                const VISA_STATUS_MAP: Record<string, string> = {
                    to_embassy: "transferred_to_embassy",
                    transferred_to_embassy: "transferred_to_embassy",
                    returning: "returned_to_center",
                    returned_to_center: "returned_to_center",
                    ready_pickup: "awaiting_delivery",
                    awaiting_delivery: "awaiting_delivery",
                    completed: "completed",
                };

                let visaStatus: string | null = null;
                let actualPlace: string | null = null;
                let note = "";

                // 规则优先：标准 TLS / VFS 预约确认或改期确认邮件 0ms 提取日期时间与城市
                const isReschedule = /appointment\s+reschedule\s+confirmation/i.test(subject);
                const isApptConfirm =
                    (/appointment.*confirmed|appointment confirmation/i.test(subject) || isReschedule) &&
                    !/payment required/i.test(subject);
                // 重新入队排号确认（如预约取消后重新激活 TLS 账号入队）
                const isRequeued = /registration confirmation.*in the queue|your visa application is in the queue/i.test(subject);

                // 零成本正则紧急预警检测：拒签 / 补件 / 待付款（仅匹配邮件标题，避免预约确认信正文模板误报「需补件」）
                let urgentAlert = "";
                if (!isApptConfirm && !isRequeued) {
                    if (/refused|rejected|refusal|拒签/i.test(subject)) {
                        urgentAlert = "疑似拒签";
                    } else if (/additional\s+document|missing\s+document|补件|补充材料/i.test(subject)) {
                        urgentAlert = "需补件";
                    } else if (/payment\s+required|unpaid|within 6 hours|待付款|未支付/i.test(subject)) {
                        urgentAlert = "待付款";
                    }
                }
                if (isApptConfirm && snippet) {
                    const dm1 = snippet.match(/(\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2})/);
                    const dm2 = snippet.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})\s+(\d{1,2}:\d{2})/);
                    const dt = dm1
                        ? dm1[1]
                        : dm2
                          ? `${dm2[3]}-${dm2[2].padStart(2, "0")}-${dm2[1].padStart(2, "0")} ${dm2[4]}`
                          : "";
                    const cityMap: Array<[RegExp, string]> = [
                        [/\bEdinburgh\b|爱丁堡/i, "爱丁堡"],
                        [/\bLondon\b|伦敦/i, "伦敦"],
                        [/\bManchester\b|曼彻斯特|曼城/i, "曼彻斯特"],
                        [/\bBeijing\b|北京/i, "北京"],
                        [/\bShanghai\b|上海/i, "上海"],
                        [/\bGuangzhou\b|广州/i, "广州"],
                        [/\bShenzhen\b|深圳/i, "深圳"],
                        [/\bChengdu\b|成都/i, "成都"],
                        [/\bChongqing\b|重庆/i, "重庆"],
                        [/\bChangsha\b|长沙/i, "长沙"],
                        [/\bWuhan\b|武汉/i, "武汉"],
                        [/\bFuzhou\b|福州/i, "福州"],
                        [/\bJinan\b|济南/i, "济南"],
                        [/\bShenyang\b|沈阳/i, "沈阳"],
                        [/\bHangzhou\b|杭州/i, "杭州"],
                        [/\bNanjing\b|南京/i, "南京"],
                    ];
                    const cityHit = cityMap.find(([re]) => re.test(snippet))?.[1] || "";
                    if (dt) {
                        actualPlace = cityHit ? `${dt} ${cityHit}` : dt;
                    }
                }

                if (isLlmConfigured()) {
                    const prompt = `${pl.ai_prompt || "分析这封签证邮件"}\n\n邮件标题：${subject}\n邮件正文：${snippet || "（无正文）"}\n\n请只返回 JSON：\n{"actual_place": "若邮件确认已约到具体递签时间地点（如 TLScontact Your appointment has been confirmed），提取为 YYYY-MM-DD HH:MM 城市（例 2026-12-28 10:00 爱丁堡），否则 null", "visa_status": "transferred_to_embassy|returned_to_center|awaiting_delivery|completed|null", "alert": "若有预约确认/补件/改期/拒签或重要进展则简短中文总结，否则空字符串"}`;
                    const raw = await llmChat([{ role: "user", content: prompt }], { maxTokens: 1200 });
                    const m = raw.match(/\{[\s\S]*\}/);
                    if (m) {
                        try {
                            const parsed = JSON.parse(m[0]);
                            const mapped = parsed.visa_status ? VISA_STATUS_MAP[String(parsed.visa_status)] : null;
                            if (mapped) visaStatus = mapped;
                            if (!actualPlace && parsed.actual_place && parsed.actual_place !== "null") {
                                actualPlace = String(parsed.actual_place).trim();
                            }
                            if (parsed.alert) note = String(parsed.alert).trim();
                        } catch {}
                    }
                } else {
                    const hay = `${subject} ${snippet}`.toLowerCase();
                    if (/ready for collection|ready to collect|passport.*ready/.test(hay)) visaStatus = "awaiting_delivery";
                    else if (/returned to.*tls|returned to.*vfs|on its way back/.test(hay)) visaStatus = "returned_to_center";
                    else if (/transferred to.*embassy|transferred to.*consulate/.test(hay)) visaStatus = "transferred_to_embassy";
                    else if (/appointment has been confirmed|appointment confirmation/.test(hay)) note = `收到预约确认邮件：${subject}`;
                }

                if (!visaStatus && !actualPlace && !note && !urgentAlert && !isRequeued) {
                    return { ...base, status: "skipped", detail: `邮件「${subject.slice(0, 40)}」无需更新订单状态` };
                }

                const { appendRemark, ensureFormOrWaiveOnAppointment } = await import("../order/order.service");
                let applyVisaStatusUpdateFn: ((accountId: string, input: any) => Promise<any>) | null = null;
                if (visaStatus) {
                    try {
                        const mod: any = await import("../account-pool/visa-status.service");
                        if (typeof mod?.applyVisaStatusUpdate === "function") {
                            applyVisaStatusUpdateFn = mod.applyVisaStatusUpdate;
                        }
                    } catch {
                        // fallback to direct accountPoolRepo update
                    }
                }
                const remarkedOrderIds = new Set<string>();
                const STALE_ALERT_RE = /取消|待付款|未支付|缺席|annul|cancel/i;
                for (const acc of matched) {
                    const patch: Record<string, any> = {};
                    if (visaStatus) {
                        if (applyVisaStatusUpdateFn) {
                            await applyVisaStatusUpdateFn(acc.id, {
                                status: visaStatus as any,
                                source: "email",
                                summary: note || subject,
                                email_id: ev.payload?.email_id || null,
                                email_from: ev.payload?.from || null,
                                email_subject: subject,
                                matched_by: "llm",
                            });
                        } else {
                            patch.visa_status = visaStatus;
                            patch.visa_status_time = now;
                        }
                    }
                    let actualPlaceNewlySet = false;
                    if (actualPlace && (!String(acc.actual_place || "").trim() || (isReschedule && String(acc.actual_place || "").trim() !== actualPlace))) {
                        patch.actual_place = actualPlace;
                        actualPlaceNewlySet = true;
                    }
                    if (isRequeued) {
                        patch.registered_time = now;
                    }
                    if (urgentAlert) {
                        patch.visa_alert = {
                            message: urgentAlert,
                            email_id: String(ev.payload?.email_id || ev.payload?.namail_mail_id || "") || null,
                            email_subject: subject || null,
                            time: now,
                        };
                    } else if ((isRequeued || actualPlace) && acc.visa_alert) {
                        const prevMsg = typeof acc.visa_alert === "string" ? acc.visa_alert : String(acc.visa_alert?.message || "");
                        if (STALE_ALERT_RE.test(prevMsg)) {
                            patch.visa_alert = null;
                        }
                    }
                    if (Object.keys(patch).length > 0) {
                        await accountPoolRepo.update({ id: acc.id }, patch);
                    }
                    if (actualPlaceNewlySet && acc.order_id) {
                        void emitEvent({
                            type: "appointment.booked",
                            source: "email",
                            order_id: acc.order_id,
                            dedupe_key: `appt:${acc.id}:${actualPlace}`,
                            payload: { order_id: acc.order_id, account_id: acc.id, actual_place: actualPlace },
                        }).catch(() => {});
                    }
                    if (actualPlace && acc.order_id) {
                        await ensureFormOrWaiveOnAppointment(acc.order_id).catch(() => {});
                    }
                    if (acc.order_id && !remarkedOrderIds.has(acc.order_id)) {
                        remarkedOrderIds.add(acc.order_id);
                        if (urgentAlert) {
                            const alertRemark = `[邮件紧急预警:${urgentAlert}] ${subject ? `「${subject.slice(0, 80)}」` : ""}`.trim();
                            const orderDoc = await orderRepo.findOne({ id: acc.order_id }).catch(() => null);
                            const alreadyHas = (orderDoc?.remarks || []).some((r) => String(r.content || "").includes(alertRemark));
                            if (!alreadyHas) {
                                await appendRemark(acc.order_id, alertRemark, "auto").catch(() => {});
                            }
                        }
                        if (isRequeued && !actualPlace) {
                            const rqRemark = `【重新入队排号】${acc.email || ""} 已收到 TLScontact 重新入队确认邮件（in the queue）${acc.visa_alert ? "，旧取消预警已自动清除" : ""}，等待系统放号/预约`;
                            await appendRemark(acc.order_id, rqRemark, "auto").catch(() => {});
                        } else if (note || actualPlace) {
                            const msg = actualPlace
                                ? `[AI 邮件识别] ${isReschedule ? "已自动更新改期预约位置" : "已自动填入预约位置"}「${actualPlace}」${note ? `；${note}` : ""}`
                                : `[AI 邮件识别] ${note}`;
                            await appendRemark(acc.order_id, msg, "auto").catch(() => {});
                        }
                    }
                }
                return {
                    ...base,
                    status: "ok",
                    detail:
                        `匹配 ${matched.length} 个账号` +
                        (actualPlace ? `，预约→${actualPlace}` : "") +
                        (visaStatus ? `，状态→${visaStatus}` : "") +
                        (urgentAlert ? `，预警→${urgentAlert}` : "") +
                        (note ? `，备注：${note}` : ""),
                };
            }

            case "sla_radar_scan": {
                const { evaluateOrderStagesBatch } = await import("../order/stage.service");
                const { appendRemark } = await import("../order/order.service");

                const activeOrders = (await orderRepo.find({}, { limit: 1000 })).filter(
                    (o) => !o.cancelled_at && !o.delete_time,
                );
                const stageMap = await evaluateOrderStagesBatch(activeOrders);
                const allAccounts = (await accountPoolRepo.find({}, { limit: 2000 })).filter(
                    (a) => !a.archived && !a.delete_time,
                );
                const accountsByOrder = new Map<string, PoolAccountEntity[]>();
                for (const acc of allAccounts) {
                    const list = accountsByOrder.get(acc.order_id) || [];
                    list.push(acc);
                    accountsByOrder.set(acc.order_id, list);
                }

                const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
                const todayStartMs = Date.parse(`${today}T00:00:00Z`);
                const tag = `[SLA 预警 ${today}]`;
                const STALL_HOURS: Partial<Record<string, number>> = {
                    form_collection: 72,
                    info_confirmation: 72,
                    account_allocation: 48,
                    registration: 72,
                    materials: 120,
                };

                let scanned = 0;
                let alerted = 0;
                const details: Array<{ order_id: string; reason: string; days_left: number | null }> = [];

                for (const o of activeOrders) {
                    const evStage = stageMap.get(o.id);
                    if (!evStage || evStage.all_done) continue;
                    scanned++;

                    const reasons: string[] = [];
                    let minDaysLeft: number | null = null;

                    // 1. 临期递签缺材料（0~5 天内有预约日期且 materials 阶段未就绪）
                    const matStage = evStage.stages.find((s) => s.id === "materials");
                    const materialsNotReady = Boolean(matStage && matStage.state !== "done" && matStage.state !== "skipped");
                    if (materialsNotReady) {
                        const orderAccounts = accountsByOrder.get(o.id) || [];
                        let soonestDate = "";
                        for (const acc of orderAccounts) {
                            const m = String(acc.actual_place || "").match(/(\d{4}-\d{2}-\d{2})/);
                            if (!m) continue;
                            const apptMs = Date.parse(`${m[1]}T00:00:00Z`);
                            if (!Number.isFinite(apptMs)) continue;
                            const daysLeft = Math.floor((apptMs - todayStartMs) / 86_400_000);
                            if (daysLeft >= 0 && daysLeft <= 5) {
                                if (minDaysLeft === null || daysLeft < minDaysLeft) {
                                    minDaysLeft = daysLeft;
                                    soonestDate = m[1];
                                }
                            }
                        }
                        if (minDaysLeft !== null) {
                            reasons.push(`距递签(${soonestDate})仅剩 ${minDaysLeft} 天，材料尚未就绪`);
                        }
                    }

                    // 2. 阶段滞留超时
                    const thresholdHours = STALL_HOURS[evStage.current];
                    if (thresholdHours) {
                        const curIdx = evStage.stages.findIndex((s) => s.id === evStage.current);
                        const curMeta = curIdx >= 0 ? evStage.stages[curIdx] : null;
                        let stageEnteredAt = o.create_time || now;
                        for (let i = curIdx - 1; i >= 0; i--) {
                            const ct = evStage.stages[i]?.completed_time;
                            if (typeof ct === "number" && ct > 0) {
                                stageEnteredAt = ct;
                                break;
                            }
                        }
                        const dwellHours = Math.max(0, (now - stageEnteredAt) / 3_600_000);
                        if (dwellHours > thresholdHours) {
                            reasons.push(`「${curMeta?.label || evStage.current}」阶段已滞留 ${Math.floor(dwellHours)} 小时（阈值 ${thresholdHours}h）`);
                        }
                    }

                    if (reasons.length === 0) continue;

                    // 每日每单去重
                    if ((o.remarks || []).some((r) => String(r.content || "").includes(tag))) {
                        continue;
                    }

                    const reason = reasons.join("；");
                    await appendRemark(o.id, `${tag} ${reason}`, "auto").catch(() => {});
                    await emitEvent({
                        type: "order.sla_alert",
                        source: "sla_radar",
                        order_id: o.id,
                        dedupe_key: `sla:${o.id}:${today}`,
                        payload: {
                            order_id: o.id,
                            order_name: o.order_name || "",
                            reason,
                            days_left: minDaysLeft,
                        },
                    }).catch(() => {});

                    alerted++;
                    details.push({ order_id: o.id, reason, days_left: minDaysLeft });
                }

                return {
                    ...base,
                    status: "ok",
                    detail: JSON.stringify({ scanned, alerted, details: details.slice(0, 20) }),
                };
            }

            case "auto_complete_submitted": {
                const { autoCompleteSubmittedAccounts } = await import("../account-pool/visa-status.service");
                const hours = Number(step.params?.hours) > 0 ? Number(step.params?.hours) : 48;
                const r = await autoCompleteSubmittedAccounts(hours);
                return {
                    ...base,
                    status: r.completed > 0 ? "ok" : "skipped",
                    detail: `扫描 ${r.scanned} 个在办账号，自动完结 ${r.completed} 个${r.skipped_alert > 0 ? `，保留异常提醒 ${r.skipped_alert} 个` : ""}`,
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

export async function recoverStaleProcessingEvents(
    staleMs = 5 * 60_000,
): Promise<{ recovered: number; failed: number }> {
    const now = Date.now();
    const cutoff = now - staleMs;
    const processing = await eventRepo.find({ status: "processing" }, { limit: 200 });
    let recovered = 0;
    let failed = 0;
    for (const ev of processing) {
        if (ev.id === activeEventId) continue;
        const lastTs = ev.update_time || ev.create_time || 0;
        if (lastTs >= cutoff) continue;
        if ((ev.attempts ?? 0) >= (ev.max_attempts ?? 3)) {
            await eventRepo.update(
                { id: ev.id, status: "processing", update_time: ev.update_time },
                { status: "failed", error: "事件执行超时/进程重启中断", update_time: now },
            );
            failed++;
        } else {
            await eventRepo.update(
                { id: ev.id, status: "processing", update_time: ev.update_time },
                { status: "pending", update_time: now },
            );
            recovered++;
        }
    }
    if (recovered > 0 || failed > 0) {
        console.log(`[Automation] recovered stale processing events: reset_pending=${recovered}, marked_failed=${failed}`);
    }
    return { recovered, failed };
}

let workerRunning = false;
let activeEventId: string | null = null;

export async function processNextPendingEvents(): Promise<number> {
    if (workerRunning) return 0;
    workerRunning = true;
    let processed = 0;
    try {
        const pending = await eventRepo.find({ status: "pending" }, { limit: 10, oldestFirst: true });
        if (pending.length === 0) return 0;
        const pipelines = (await pipelineRepo.find({ enabled: true }, { limit: 200 }));

        for (const ev of pending) {
            activeEventId = ev.id;
            const attempts = (ev.attempts || 0) + 1;
            const claimed = await eventRepo.update(
                { id: ev.id, status: "pending" },
                { status: "processing", attempts, update_time: Date.now() },
            );
            if (!claimed) continue;
            const payloadStr = JSON.stringify(ev.payload || {}).toLowerCase();
            const manualSla = ev.type === "sla.scan_requested"
                || (ev.type === "timer.tick" && ["manual-ui", "dashboard-ui"].includes(ev.source));
            const dryRun = ev.type === "automation.pipeline_test" || ev.source === "manual-test";
            const matchedPipelines = pipelines.filter((p) => {
                if (dryRun) return p.id === ev.payload?.pipeline_id;
                if (manualSla) return p.id === "builtin_sla_radar";
                if (p.trigger_event !== "*" && p.trigger_event !== ev.type) return false;
                if (p.match_keyword && !payloadStr.includes(p.match_keyword.toLowerCase())) return false;
                return true;
            });

            const logs: EventActionLog[] = [...(ev.actions_taken || [])];
            let hasError = (dryRun || manualSla) && matchedPipelines.length === 0;
            let lastErr = hasError ? "目标规则不存在或已停用" : "";

            for (const pl of matchedPipelines) {
                for (const [index, step] of (pl.actions || []).entries()) {
                    if (manualSla && step.type !== "sla_radar_scan") continue;
                    const stepKey = JSON.stringify([pl.id, index, step.type]);
                    const firstOfType = (pl.actions || []).findIndex((action) => action.type === step.type) === index;
                    if (logs.some((log) => log.status !== "error" && (
                        log.step_key === stepKey ||
                        (!log.step_key && firstOfType && log.pipeline_id === pl.id && log.action === step.type)
                    ))) continue;
                    const log: EventActionLog = dryRun ? {
                        pipeline_id: pl.id,
                        pipeline_name: pl.name,
                        action: step.type,
                        status: "skipped",
                        detail: "仅预览动作，未执行",
                        time: Date.now(),
                    } : await runActionStep(ev, pl, step);
                    logs.push({ ...log, step_key: stepKey });
                    await eventRepo.update(
                        { id: ev.id, status: "processing", attempts },
                        { actions_taken: logs, update_time: Date.now() },
                    );
                    if (log.status === "error") {
                        hasError = true;
                        lastErr = log.detail;
                    }
                }
            }

            const finalStatus: AutomationEventStatus = hasError
                ? (attempts >= (ev.max_attempts || 3) ? "failed" : "pending")
                : "done";

            await eventRepo.update(
                { id: ev.id, status: "processing", attempts },
                { status: finalStatus, error: hasError ? lastErr : null, actions_taken: logs, update_time: Date.now() },
            );
            processed++;
        }
    } finally {
        activeEventId = null;
        workerRunning = false;
    }
    return processed;
}

let namailPolling = false;

async function pollNamailToEvents(): Promise<void> {
    if (namailPolling) return;
    namailPolling = true;
    try {
        const { namailClient } = await import("../../lib/namail-client");
        if (!namailClient.isConfigured()) return;
        const statuses = await namailClient.getStatus();
        for (const mailbox of statuses) {
            const id = "namail:" + mailbox.account;
            try {
                const cursor = await mailCursorRepo.findOne({ id });
                // Start with a short overlap for mailboxes this worker has never seen.
                const previous = cursor?.value ? JSON.parse(cursor.value) as { time: number; ids: number[] }
                    : { time: Date.now() - 2 * 60 * 60_000, ids: [] };
                const mailTime = (mail: { dateTs: number; date: string }) => Date.parse(mail.date)
                    || (mail.dateTs < 1e12 ? mail.dateTs * 1000 : mail.dateTs);
                let limit = 50;
                let gap = false;
                let mails = await namailClient.listMails(mailbox.account, limit);
                while (mails.length && mails.every((mail) => mailTime(mail) >= previous.time)
                    && mails.length < mailbox.mails) {
                    if (limit >= mailbox.mails) {
                        gap = true;
                        break;
                    }
                    limit = Math.min(limit * 2, mailbox.mails);
                    const batch = await namailClient.listMails(mailbox.account, limit);
                    if (batch.length <= mails.length) {
                        gap = true;
                        break;
                    }
                    mails = batch;
                }
                let latest = previous.time;
                let latestIds = new Set(previous.ids);
                for (const mail of mails) {
                    const time = mailTime(mail);
                    if (!mail.id || !time || time < previous.time || (time === previous.time && previous.ids.includes(mail.id))) continue;
                    await emitEvent({
                        type: "email.received",
                        source: "namail",
                        dedupe_key: "namail:" + mailbox.account + ":" + mail.id,
                        payload: {
                            namail_account: mailbox.account,
                            namail_mail_id: mail.id,
                            from: mail.from,
                            to: mail.to || mailbox.address,
                            subject: mail.subject,
                            snippet: mail.summary,
                        },
                    });
                    if (time > latest) {
                        latest = time;
                        latestIds = new Set();
                    }
                    if (time === latest) latestIds.add(mail.id);
                }
                if (gap) {
                    console.warn("[Automation] Namail list did not reach the saved cursor; retaining it for retry");
                    continue;
                }
                const value = JSON.stringify({ time: latest, ids: [...latestIds] });
                if (!cursor) await mailCursorRepo.insert({ id, value });
                else if (value !== cursor.value) await mailCursorRepo.update({ id }, { value });
            } catch (error) {
                console.warn("[Automation] Namail mailbox poll failed:", error);
            }
        }
    } catch (error) {
        console.warn("[Automation] Namail poll failed:", error);
    } finally {
        namailPolling = false;
    }
}

let emailPolling = false;
let emailPollingError: string | null = null;

async function pollRecentEmailsToEvents(): Promise<void> {
    if (emailPolling) return;
    emailPolling = true;
    try {
        if (!emailClient.isConfigured()) {
            emailPollingError = null;
            return;
        }
        const id = "automation:email-typer";
        const cursor = await mailCursorRepo.findOne({ id });
        const anchors = new Set<string>(cursor?.value ? JSON.parse(cursor.value) : []);
        const pageSize = 50;
        const bootstrapAfter = Date.now() - 2 * 60 * 60_000;
        const firstPage: string[] = [];
        const seen = new Set<string>();
        for (let page = 1; ; page++) {
            const { list, total } = await emailClient.listEmails({ limit: pageSize, page });
            if (!list.length) break;
            if (page === 1) firstPage.push(...list.map((mail) => mail.id).filter(Boolean));
            let boundary = false;
            let advanced = false;
            for (const mail of list) {
                if (!mail.id || seen.has(mail.id)) continue;
                advanced = true;
                seen.add(mail.id);
                if (anchors.has(mail.id)) {
                    boundary = true;
                    break;
                }
                const timestamp = mail.time > 0 && mail.time < 1e12 ? mail.time * 1000 : mail.time;
                if (!anchors.size && timestamp > 0 && timestamp < bootstrapAfter) {
                    boundary = true;
                    break;
                }
                await emitEvent({
                    type: "email.received",
                    source: "email-typer",
                    dedupe_key: "email:" + mail.id,
                    payload: {
                        email_id: mail.id,
                        from: mail.from || "",
                        to: mail.to || "",
                        subject: mail.subject || "",
                    },
                });
            }
            if (boundary || list.length < pageSize || (total > 0 && page * pageSize >= total)) break;
            if (!advanced) throw new Error("邮箱分页没有推进");
        }
        if (firstPage.length) {
            const value = JSON.stringify(firstPage);
            if (!cursor) await mailCursorRepo.insert({ id, value });
            else if (cursor.value !== value) await mailCursorRepo.update({ id }, { value });
        }
        emailPollingError = null;
    } catch (error) {
        emailPollingError = "常规邮箱同步失败，下次轮询会从原游标补拉";
        console.warn("[Automation] email poll failed:", error);
    } finally {
        emailPolling = false;
        await pollNamailToEvents();
    }
}

const TIMER_TICK_INTERVAL_MS = 30 * 60_000;

async function emitScheduledTimerTick(): Promise<void> {
    const ts = Date.now();
    const bucket = Math.floor(ts / TIMER_TICK_INTERVAL_MS);
    await emitEvent({
        type: "timer.tick",
        source: "scheduler",
        dedupe_key: `timer_tick:${bucket}`,
        payload: { ts },
    }).catch(() => {});
}

let started = false;
export function startAutomationEngine(): void {
    if (started) return;
    started = true;
    void seedDefaultPipelines().then((r) => {
        if (r.seeded > 0) console.log(`[Automation] seeded ${r.seeded} built-in pipelines (total=${r.total})`);
    });
    void recoverStaleProcessingEvents().catch((e) => console.error("[Automation] recover stale error:", e));
    setInterval(() => {
        void processNextPendingEvents().catch((e) => console.error("[Automation] worker error:", e));
    }, 5000);
    setInterval(() => {
        void recoverStaleProcessingEvents().catch((e) => console.error("[Automation] recover stale error:", e));
    }, 60_000);
    void pollRecentEmailsToEvents();
    setInterval(() => {
        void pollRecentEmailsToEvents();
    }, 120_000);
    setInterval(() => {
        void emitScheduledTimerTick();
    }, TIMER_TICK_INTERVAL_MS);
    console.log("[Automation] Event Bus & persistent queue worker started (5s tick, 60s crash recovery, 2m email bridge, 30m SLA scheduler)");
}
