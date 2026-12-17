import Repository from "../../lib/repository";
import { nanoid } from "nanoid";
import { isLlmConfigured } from "../../lib/llm";
import { ingestMikeSubmissions } from "../form/mike-ingest";
import { syncSubmissionsToContracts } from "../form/submission-sync.service";
import { evaluateOrderStages, getStageWaivers } from "../order/stage.service";
import { appendRemark, dispatchPluginAction } from "../order/order.service";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import type { PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import {
    ORDER_STAGE_LABEL,
    type OrderRequirementView,
    type OrderStageId,
    type StageWaiver,
} from "../../../shared/modules/order/stage";
import type { JobEntity, JobStepResult } from "../../../shared/modules/job/job.entity";
import {
    DEFAULT_AUTOMATION_TASKS,
    hookMeta,
    normalizeAutomationTask,
    type AutomationTask,
    type AutomationTaskInput,
} from "../../../shared/modules/job/automation";

const dispatch = (...args: Parameters<typeof import("../robot-task/robot-task.service").dispatch>) =>
    import("../robot-task/robot-task.service").then((m) => m.dispatch(...args));

const jobRepo: Repository<JobEntity> = Repository.instance("Job");
const taskRepo: Repository<AutomationTask> = Repository.instance("AutomationTask");
const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
const accountRepo: Repository<PoolAccountEntity> = Repository.instance("AccountPool");

type Evaluation = Awaited<ReturnType<typeof evaluateOrderStages>>;

export interface StageSummary {
    current: OrderStageId;
    current_requirements: OrderRequirementView[];
    pending: number;
}

function activeOrders(orders: OrderEntity[]): OrderEntity[] {
    return orders.filter((o) => !o.cancelled_at && !o.delete_time);
}

async function hasUnfinishedRobot(orderId: string): Promise<boolean> {
    const { hasUnfinished } = await import("../robot-task/robot-task.service");
    return hasUnfinished(orderId);
}

async function describeStage(evaluation: Evaluation): Promise<string> {
    const current = evaluation.stages.find((s) => s.id === evaluation.current);
    const gaps = (current?.requirements || [])
        .filter((r) => !r.met)
        .map((r) => `${r.label}${r.detail ? `：${r.detail}` : ""}`)
        .join("；");
    return `当前「${ORDER_STAGE_LABEL[evaluation.current] || evaluation.current}」${gaps ? `，待办：${gaps}` : "，已具备进入下一阶段的条件"}`;
}

interface StepRun {
    message: string | null;
    stage: OrderStageId;
    waivers: Record<string, StageWaiver>;
}

const HOOKS: Record<string, { available: () => boolean; run: (order: OrderEntity) => Promise<StepRun> }> = {
    ingest_forms: {
        available: () => true,
        run: async (order) => {
            const n = await ingestMikeSubmissions(2, { notifySubmissions: true });
            const evaluation = await evaluateOrderStages(order);
            return {
                message: n > 0 ? `新增 ${n} 条提交` : null,
                stage: evaluation.current,
                waivers: getStageWaivers(order),
            };
        },
    },
    sync_confirmations: {
        available: () => true,
        run: async (order) => {
            const r = await syncSubmissionsToContracts();
            const parts: string[] = [];
            if (r.created.length > 0) parts.push(`新建 ${r.created.length} 份`);
            if (r.failed.length > 0) parts.push(`失败 ${r.failed.length} 份`);
            const evaluation = await evaluateOrderStages(order);
            return {
                message: parts.length > 0 ? parts.join("，") : null,
                stage: evaluation.current,
                waivers: getStageWaivers(order),
            };
        },
    },
    refresh_stage: {
        available: () => isLlmConfigured(),
        run: async (order) => {
            const evaluation = await evaluateOrderStages(order);
            return { message: await describeStage(evaluation), stage: evaluation.current, waivers: getStageWaivers(order) };
        },
    },
    bind_forms: {
        available: () => true,
        run: async (order) => {
            const evaluation = await evaluateOrderStages(order);
            const run: StepRun = { message: null, stage: evaluation.current, waivers: getStageWaivers(order) };
            if (evaluation.current !== "form_collection" || run.waivers.form_collection) return run;
            const formStage = evaluation.stages.find((s) => s.id === "form_collection");
            const bind = formStage?.requirements.find((r) => r.key === "forms_assigned");
            const valid = formStage?.requirements.find((r) => r.key === "forms_valid");
            if (bind?.met && valid?.met) return run;
            const { result } = await dispatchPluginAction(order.id, "standard", "auto-bind-mike", { only_missing: true });
            const n = Array.isArray(result?.bound) ? result.bound.length : 0;
            const after = await evaluateOrderStages((await orderRepo.findOne({ id: order.id })) || order);
            return {
                ...run,
                stage: after.current,
                message: n > 0 ? `自动绑定表单 ${n} 份` : !valid?.met && after.current !== "form_collection" ? "表单重检通过并推进阶段" : null,
            };
        },
    },
    dispatch_registration: {
        available: () => true,
        run: async (order) => {
            const evaluation = await evaluateOrderStages(order);
            const run: StepRun = { message: null, stage: evaluation.current, waivers: getStageWaivers(order) };
            if (evaluation.current !== "registration" || run.waivers.account_allocation) return run;
            if (await hasUnfinishedRobot(order.id)) return run;
            const accounts = await accountRepo.find({ order_id: order.id }, { limit: 500 });
            if (accounts.length === 0) return run;
            let dispatched = 0;
            let needsCredentials = 0;
            let failed = 0;
            for (const a of accounts) {
                if (!a.email || !a.password) {
                    needsCredentials++;
                    continue;
                }
                try {
                    await dispatch(order.id, a.id);
                    dispatched++;
                } catch (e) {
                    failed++;
                    console.error(`[Job] dispatch failed for ${order.id}/${a.id}`, e);
                }
            }
            if (dispatched + needsCredentials + failed === 0) return run;
            const parts = [`派发注册任务 ${dispatched} 个`];
            if (needsCredentials > 0) parts.push(`${needsCredentials} 个待填邮箱密码`);
            if (failed > 0) parts.push(`${failed} 个失败`);
            return { ...run, message: parts.join("，") };
        },
    },
    sync_visa_status: {
        available: () => true,
        run: async (order) => {
            const { syncVisaStatusFromEmails } = await import("../account-pool/visa-status.service");
            const r = await syncVisaStatusFromEmails({ orderId: order.id, limit: 100 });
            const evaluation = await evaluateOrderStages(order);
            const parts: string[] = [];
            if (r.updated_accounts > 0) parts.push(`更新 ${r.updated_accounts} 个账号状态`);
            if (r.alerts > 0) parts.push(`发现 ${r.alerts} 条提醒`);
            return {
                message: parts.length > 0 ? parts.join("，") : null,
                stage: evaluation.current,
                waivers: getStageWaivers(order),
            };
        },
    },
    auto_issue_confirmation: {
        available: () => true,
        run: async (order) => {
            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            if (std.stageWaivers?.info_confirmation) {
                return { message: "信息确认已豁免，跳过", stage: null, waivers: getStageWaivers(order) };
            }
            const readyCids = (std.forms || [])
                .filter((f) => f.status === "completed" && f.extraction && !f.extraction.error && (f.extraction.missing || []).length === 0)
                .map((f) => f.customer_id);
            if (readyCids.length === 0) return { message: "暂无已通过校验的表单", stage: null, waivers: getStageWaivers(order) };
            const { issueForOrder } = await import("../confirmation/confirmation.service");
            const res = await issueForOrder(order.id, readyCids);
            const evaluation = await evaluateOrderStages(order);
            return {
                message: res.created > 0 ? `自动签发 ${res.created} 份 3 天确认单` : "确认单均已存在",
                stage: evaluation.current,
                waivers: getStageWaivers(order),
            };
        },
    },
    waive_visago_confirmation: {
        available: () => true,
        run: async (order) => {
            const isVisaGo = order.source === "visago" || JSON.stringify(order.remarks || []).includes("VisaGo (");
            if (!isVisaGo) return { message: "非 VisaGo 来源，跳过", stage: null, waivers: getStageWaivers(order) };
            const waivers = { ...getStageWaivers(order) };
            if (waivers.info_confirmation) return { message: "已豁免确认单", stage: null, waivers };
            waivers.info_confirmation = { by: "自动化任务", time: Date.now(), reason: "VisaGo 来源" };
            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            await orderRepo.update(
                { id: order.id },
                { data: { ...(order.data || {}), [STANDARD_PLUGIN_ID]: { ...std, stageWaivers: waivers } } },
            );
            return { message: "已自动豁免信息确认（VisaGo 来源）", stage: null, waivers };
        },
    },
    init_materials: {
        available: () => true,
        run: async (order) => {
            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = effectiveCustomers(order);
            const matMap = { ...(std.materials_by_customer || {}) };
            const defaults = ["护照首页", "签证申请表/预约单", "机票预订单", "酒店预订单", "行程单", "在职/在读证明", "银行流水", "旅行保险"];
            let initialized = 0;
            const now = Date.now();
            for (const c of customers) {
                if (matMap[c.id]?.length > 0) continue;
                matMap[c.id] = defaults.map((name, idx) => ({
                    id: `mat_${c.id}_${idx}_${now.toString(36)}`,
                    name,
                    status: "pending" as const,
                    updated_at: now,
                }));
                initialized++;
            }
            if (initialized > 0) {
                await orderRepo.update(
                    { id: order.id },
                    { data: { ...(order.data || {}), [STANDARD_PLUGIN_ID]: { ...std, materials_by_customer: matMap } } },
                );
            }
            return { message: initialized > 0 ? `已为 ${initialized} 位客户初始化材料清单` : "材料清单均已初始化", stage: null, waivers: getStageWaivers(order) };
        },
    },
    pack_push_materials: {
        available: () => true,
        run: async (order) => {
            const { runPluginAction } = await import("../order/order.service");
            const res: any = await runPluginAction(order.id, STANDARD_PLUGIN_ID, "pack-materials", {});
            return {
                message: res?.pushed_to_visago
                    ? `已打包 ${res.file_count} 份材料并推送至 VisaGo`
                    : `已打包 ${res?.file_count || 0} 份材料为 ZIP`,
                stage: null,
                waivers: getStageWaivers(order),
            };
        },
    },
    ai_email_analyze: {
        available: () => true,
        run: async (order) => {
            const { emailClient } = await import("../../lib/email-client");
            const { emitEvent, processNextPendingEvents } = await import("../automation/automation.service");
            const accounts = await accountPoolRepo.find({ order_id: order.id });
            const emails = accounts.map((a) => a.email).filter(Boolean);
            if (emails.length === 0) return { message: "订单尚未绑定办签邮箱", stage: null, waivers: getStageWaivers(order) };
            let emitted = 0;
            for (const addr of emails) {
                const list: any = await emailClient.listEmails({ to: addr, limit: 5 }).catch(() => ({ list: [] }));
                for (const m of list?.list || []) {
                    if (!m?.id) continue;
                    const r = await emitEvent({
                        type: "email.received",
                        source: "job-ai-email",
                        order_id: order.id,
                        dedupe_key: `email:${m.id}`,
                        payload: { email_id: m.id, from: m.from || "", to: m.to || addr, subject: m.subject || "", snippet: String(m.text || "").slice(0, 800) },
                    });
                    if (!r.deduped) emitted++;
                }
            }
            if (emitted > 0) await processNextPendingEvents();
            return { message: emitted > 0 ? `已送交 AI 解析 ${emitted} 封新邮件` : "暂无新邮件需要 AI 解析", stage: null, waivers: getStageWaivers(order) };
        },
    },
    sync_appointment_from_email: {
        available: () => true,
        run: async (order) => {
            const { emailClient } = await import("../../lib/email-client");
            const { appendRemark } = await import("../order/order.service");
            const accounts = await accountPoolRepo.find({ order_id: order.id });
            let found = 0;
            for (const acc of accounts) {
                if (!acc.email) continue;
                const list: any = await emailClient.listEmails({ to: acc.email, limit: 10 }).catch(() => ({ list: [] }));
                const hit = (list?.list || []).find((m: any) => /appointment confirmation|payment required/i.test(String(m?.subject || "")));
                if (hit) {
                    found++;
                    if (!acc.actual_place) {
                        await appendRemark(order.id, `[邮件预约提醒] ${acc.email} 收到：${hit.subject}`, "auto").catch(() => {});
                    }
                }
            }
            return { message: found > 0 ? `发现 ${found} 封预约确认邮件并已记录` : "未发现新的预约确认邮件", stage: null, waivers: getStageWaivers(order) };
        },
    },
    ai_stage_diagnose: {
        available: () => true,
        run: async (order) => {
            const evaluation = await evaluateOrderStages(order);
            const cur = evaluation.stages.find((s) => s.id === evaluation.current);
            const gaps = (cur?.requirements || []).filter((r) => !r.met).map((r) => `${r.label}（${r.detail || "未满足"}）`);
            if (gaps.length === 0) return { message: "当前阶段无阻塞项", stage: evaluation.current, waivers: getStageWaivers(order) };
            const { isLlmConfigured, llmChat } = await import("../../lib/llm");
            let advice = `当前卡在「${cur?.label}」：${gaps.join("；")}`;
            if (isLlmConfigured()) {
                const out = await llmChat([{ role: "user", content: `你是签证运营助手，请用一句简短中文给出客服下一步动作建议。订单：${order.order_name}，阻塞项：${gaps.join("；")}` }], { maxTokens: 120 }).catch(() => "");
                if (out.trim()) advice = out.trim();
            }
            const { appendRemark } = await import("../order/order.service");
            await appendRemark(order.id, `[AI 阶段诊断] ${advice}`, "auto").catch(() => {});
            return { message: advice, stage: evaluation.current, waivers: getStageWaivers(order) };
        },
    },
    ai_custom_agent: {
        available: () => true,
        run: async (order, aiPrompt) => {
            const instruction = String(aiPrompt || "").trim();
            if (!instruction) return { message: "未填写 AI 指令，跳过", stage: null, waivers: getStageWaivers(order) };
            const { isLlmConfigured, llmChat } = await import("../../lib/llm");
            if (!isLlmConfigured()) throw new Error("LLM 未配置，无法执行 AI 自由指令");

            const { precedingStages } = await import("../../../shared/modules/order/stage");
            const { appendRemark, setOrderVisaType, runPluginAction } = await import("../order/order.service");
            const evaluation = await evaluateOrderStages(order);
            const accounts = await accountPoolRepo.find({ order_id: order.id });
            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};

            const ctx = {
                order_id: order.id,
                order_name: order.order_name,
                visa_type: order.visa_type,
                source: order.source,
                current_stage: evaluation.current,
                stages: evaluation.stages.map((s) => ({
                    id: s.id,
                    label: s.label,
                    state: s.state,
                    missing: s.requirements.filter((r) => !r.met).map((r) => `${r.label}:${r.detail || ""}`),
                })),
                customers: effectiveCustomers(order).map((c) => ({ name: c.name, departure: c.departure, destination: c.destination })),
                accounts: accounts.map((a) => ({ id: a.id, email: a.email, platforms: a.platforms, actual_place: a.actual_place, visa_status: a.visa_status })),
                recent_remarks: (order.remarks || []).slice(-5).map((r: any) => r?.content || String(r)),
            };

            const sys = `你是签证订单自动化执行代理。根据用户自然语言指令和订单当前状态，决定要调用哪些工具。
可用工具：
1. push_to_stage: {"stage_id": "order_info|form_collection|info_confirmation|account_allocation|registration|appointment|materials|visa_status|completion", "reason": "推送原因"} — 自动豁免前置未完成阶段，直接把订单推到目标阶段
2. waive_stage: {"stage_id": "...", "reason": "..."} — 豁免单个阶段
3. set_visa_type: {"visa_type": "fr|es|schengen"} — 设置签证类型
4. update_visa_status: {"status": "submitted|to_embassy|returning|ready_pickup|completed"} — 更新该订单下所有签证中心账号的签证状态
5. issue_confirmation: {} — 为表单校验通过的客户签发 3 天确认单
6. init_materials: {} — 初始化默认材料清单
7. pack_push_materials: {} — 打包已上传材料为 ZIP 并推送给 VisaGo
8. add_remark: {"content": "..."} — 写入订单备注

只返回纯 JSON，格式：{"actions": [{"tool": "工具名", "args": {...}}], "summary": "一句话说明执行了什么"}。如果当前订单不需要任何操作，返回 {"actions": [], "summary": "无需操作"}。`;

            const raw = await llmChat(
                [
                    { role: "system", content: sys },
                    { role: "user", content: `【用户指令】\n${instruction}\n\n【订单状态】\n${JSON.stringify(ctx, null, 2)}` },
                ],
                { maxTokens: 500 },
            );
            const m = raw.match(/\{[\s\S]*\}/);
            if (!m) throw new Error("AI 未返回可解析的动作 JSON");
            const parsed = JSON.parse(m[0]) as { actions?: Array<{ tool: string; args?: Record<string, any> }>; summary?: string };
            const executed: string[] = [];

            for (const act of parsed.actions || []) {
                const args = act.args || {};
                if (act.tool === "push_to_stage" && args.stage_id) {
                    const targetStage = String(args.stage_id) as any;
                    const prevStages = precedingStages(targetStage);
                    const fresh = (await orderRepo.findOne({ id: order.id })) || order;
                    const waivers = { ...getStageWaivers(fresh) };
                    const curEval = await evaluateOrderStages(fresh);
                    for (const ps of prevStages) {
                        const st = curEval.stages.find((x) => x.id === ps);
                        if (st && st.state !== "done" && st.state !== "skipped") {
                            waivers[ps] = { by: "AI 代理", time: Date.now(), reason: String(args.reason || "AI 指令推送阶段") };
                        }
                    }
                    const freshStd = (fresh.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                    await orderRepo.update(
                        { id: order.id },
                        { data: { ...(fresh.data || {}), [STANDARD_PLUGIN_ID]: { ...freshStd, stageWaivers: waivers } } },
                    );
                    executed.push(`推送至 ${targetStage}`);
                } else if (act.tool === "waive_stage" && args.stage_id) {
                    const fresh = (await orderRepo.findOne({ id: order.id })) || order;
                    const waivers = { ...getStageWaivers(fresh) };
                    waivers[String(args.stage_id) as any] = { by: "AI 代理", time: Date.now(), reason: String(args.reason || "AI 指令豁免") };
                    const freshStd = (fresh.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                    await orderRepo.update(
                        { id: order.id },
                        { data: { ...(fresh.data || {}), [STANDARD_PLUGIN_ID]: { ...freshStd, stageWaivers: waivers } } },
                    );
                    executed.push(`豁免 ${args.stage_id}`);
                } else if (act.tool === "set_visa_type" && args.visa_type) {
                    await setOrderVisaType(order.id, String(args.visa_type));
                    executed.push(`签证类型→${args.visa_type}`);
                } else if (act.tool === "update_visa_status" && args.status) {
                    for (const acc of accounts) {
                        await accountPoolRepo.update({ id: acc.id }, { visa_status: String(args.status) as any, visa_status_time: Date.now() });
                    }
                    executed.push(`签证状态→${args.status}`);
                } else if (act.tool === "issue_confirmation") {
                    const { issueForOrder } = await import("../confirmation/confirmation.service");
                    const r = await issueForOrder(order.id);
                    executed.push(`签发确认单 ${r.created} 份`);
                } else if (act.tool === "init_materials") {
                    await HOOKS.init_materials.run(order);
                    executed.push("初始化材料清单");
                } else if (act.tool === "pack_push_materials") {
                    await runPluginAction(order.id, STANDARD_PLUGIN_ID, "pack-materials", {});
                    executed.push("打包并推送材料");
                } else if (act.tool === "add_remark" && args.content) {
                    await appendRemark(order.id, `[AI 指令] ${String(args.content)}`, "auto");
                    executed.push("写入备注");
                }
            }

            const finalEval = await evaluateOrderStages((await orderRepo.findOne({ id: order.id })) || order);
            const msg = executed.length > 0 ? `${executed.join("、")}${parsed.summary ? `（${parsed.summary}）` : ""}` : (parsed.summary || "AI 判断无需操作");
            return { message: msg, stage: finalEval.current, waivers: getStageWaivers(order) };
        },
    },
    emit_automation_event: {
        available: () => true,
        run: async (order) => {
            const { emitEvent, processNextPendingEvents } = await import("../automation/automation.service");
            await emitEvent({
                type: "timer.tick",
                source: "automation-task",
                order_id: order.id,
                payload: { order_id: order.id, order_name: order.order_name },
            });
            await processNextPendingEvents();
            return { message: "已投递至统一事件总线", stage: null, waivers: getStageWaivers(order) };
        },
    },
};

async function runStep(key: string, order: OrderEntity, aiPrompt?: string): Promise<JobStepResult> {
    const hook = HOOKS[key];
    const label = hookMeta(key)?.label || key;
    if (!hook) return { key, label, status: "skipped", message: "未知步骤", duration_ms: 0 };
    if (!hook.available()) return { key, label, status: "skipped", message: "未配置", duration_ms: 0 };
    const start = Date.now();
    try {
        const run = await hook.run(order, aiPrompt);
        return { key, label, status: "succeeded", message: run.message, duration_ms: Date.now() - start };
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return { key, label, status: "failed", message, duration_ms: Date.now() - start };
    }
}

function planHooks(task: AutomationTask, order: OrderEntity): string[] {
    const waivers = getStageWaivers(order) as Record<string, StageWaiver>;
    return task.hooks.filter((key) => {
        const meta = hookMeta(key);
        if (!meta || !HOOKS[key]) return false;
        return !meta.stages.some((s) => waivers[s]);
    });
}

async function execute(id: string): Promise<void> {
    const job = await jobRepo.findOne({ id });
    if (!job) return;
    await jobRepo.update({ id }, { status: "running", started_time: Date.now(), update_time: Date.now() });
    const startedAt = Date.now();

    const steps: JobStepResult[] = [];
    let error: string | null = "订单已取消或不存在";
    const order = await orderRepo.findOne({ id: job.order_id });
    const task = job.task_id ? await taskRepo.findOne({ id: job.task_id }) : null;
    if (order && !order.cancelled_at && !order.delete_time) {
        const plan = job.steps_plan || [];
        for (const key of plan) steps.push(await runStep(key, order, task?.ai_prompt));
        error = steps.find((s) => s.status === "failed")?.message ?? null;
        if (!error && plan.includes("refresh_stage")) {
            const evaluation = await evaluateOrderStages(order);
            if (!evaluation.stages[0] || evaluation.stages[0].state !== "done") {
                error = "订单信息阶段未完成，跳过";
            }
        }
    }

    await jobRepo.update(
        { id },
        {
            status: error ? "failed" : "succeeded",
            steps,
            error,
            finished_time: Date.now(),
            duration_ms: Date.now() - startedAt,
            update_time: Date.now(),
        },
    );

    if (error || !order) return;
    for (const s of steps) {
        if (s.status === "succeeded" && s.message) {
            await appendRemark(order.id, `【${job.task_name}】${s.message}`, "auto").catch(() => {});
        }
    }
}

/** 同一订单的评估串行执行 */
const chains = new Map<string, Promise<void>>();

async function runJobs(
    task: AutomationTask,
    orderIds: string[],
    trigger: JobEntity["trigger"],
    event: string | null = null,
): Promise<JobEntity[]> {
    const jobs: JobEntity[] = [];
    for (const orderId of orderIds) {
        const order = await orderRepo.findOne({ id: orderId });
        jobs.push(
            await jobRepo.insert({
                id: nanoid(10),
                task_id: task.id,
                task_name: task.name,
                order_id: orderId,
                trigger,
                trigger_event: event,
                steps_plan: order ? planHooks(task, order) : task.hooks,
                status: "queued",
                steps: [],
                error: null,
                started_time: null,
                finished_time: null,
                duration_ms: null,
            }),
        );
    }
    void (async () => {
        for (const j of jobs) {
            const prev = chains.get(j.order_id) || Promise.resolve();
            const next = prev.then(() => execute(j.id)).catch((e) => console.error(`[Job] ${j.id} failed`, e));
            chains.set(j.order_id, next);
            await next;
        }
    })();
    return jobs;
}

async function resolveTasks(taskIds?: string[]): Promise<AutomationTask[]> {
    const all = (await listTasks()).filter((t) => t.enabled && t.hooks.length > 0);
    if (!taskIds || taskIds.length === 0) return all;
    const picked = new Set(taskIds);
    return all.filter((t) => picked.has(t.id));
}

export async function getTasks(): Promise<AutomationTask[]> {
    return listTasks();
}

const AUTOSYNC_TASK_ID = "form-autosync";

async function listTasks(): Promise<AutomationTask[]> {
    const rows = await taskRepo.find({}, { limit: 500 });
    if (rows.length === 0) {
        for (const t of DEFAULT_AUTOMATION_TASKS) await taskRepo.insert({ ...t });
        return DEFAULT_AUTOMATION_TASKS.map((t) => ({ ...t }));
    }
    // 老库已经播过种子，新加的默认任务要单独补，否则升级后不会自动跑
    const autosync = DEFAULT_AUTOMATION_TASKS.find((t) => t.id === AUTOSYNC_TASK_ID);
    if (autosync && !rows.some((r) => r.id === AUTOSYNC_TASK_ID)) {
        await taskRepo.insert({ ...autosync });
        rows.push({ ...autosync, create_time: Date.now() } as AutomationTask);
    }
    return rows.sort((a, b) => a.create_time - b.create_time);
}

export async function createTask(input: AutomationTaskInput): Promise<AutomationTask> {
    const task = normalizeAutomationTask({ ...input, id: nanoid(10) });
    if (task.hooks.length === 0) throw new Error("至少选择一个钩子");
    await taskRepo.insert(task);
    reschedule();
    return task;
}

export async function updateTask(input: AutomationTaskInput & { id: string }): Promise<AutomationTask> {
    const id = String(input.id || "");
    if (!id) throw new Error("id is required");
    const prev = await taskRepo.findOne({ id });
    if (!prev) throw new Error("任务不存在");
    const next: AutomationTask = {
        ...normalizeAutomationTask(input, prev),
        update_time: Date.now(),
    };
    if (next.hooks.length === 0) throw new Error("至少选择一个钩子");
    await taskRepo.update({ id }, next);
    reschedule();
    return next;
}

export async function deleteTask(id: string): Promise<boolean> {
    const prev = await taskRepo.findOne({ id: String(id || "") });
    if (!prev) return false;
    await taskRepo.delete({ id: prev.id });
    reschedule();
    return true;
}

/** 手动执行：指定任务，或全部启用任务 */
export async function runOrders(orderIds: string[], taskIds?: string[]): Promise<JobEntity[]> {
    const tasks = await resolveTasks(taskIds);
    const jobs: JobEntity[] = [];
    for (const t of tasks) jobs.push(...(await runJobs(t, orderIds, "manual")));
    return jobs;
}

export async function runPending(taskIds?: string[]): Promise<number> {
    const tasks = await resolveTasks(taskIds);
    if (tasks.length === 0) return 0;
    const active = activeOrders(await orderRepo.find({}, { limit: 5000 }));
    const latest = await latestByTask();
    let queued = 0;
    for (const t of tasks) {
        const targets = t.only_pending ? active.filter((o) => latest.get(t.id)?.get(o.id)?.status !== "succeeded") : active;
        queued += (await runJobs(t, targets.map((o) => o.id), "manual")).length;
    }
    return queued;
}

/** task_id → order_id → 最近一次任务 */
async function latestByTask(): Promise<Map<string, Map<string, JobEntity>>> {
    const rows = await jobRepo.find({}, { limit: 20000 });
    const map = new Map<string, Map<string, JobEntity>>();
    for (const r of rows) {
        let perOrder = map.get(r.task_id);
        if (!perOrder) map.set(r.task_id, (perOrder = new Map()));
        const cur = perOrder.get(r.order_id);
        if (!cur || r.create_time > cur.create_time) perOrder.set(r.order_id, r);
    }
    return map;
}

export async function findJobs(filter: { order_id?: string; task_id?: string; status?: string; limit?: number }): Promise<JobEntity[]> {
    const where: Record<string, any> = {};
    if (filter.order_id) where.order_id = filter.order_id;
    if (filter.task_id) where.task_id = filter.task_id;
    if (filter.status && filter.status !== "all") where.status = filter.status;
    const rows = await jobRepo.find(where, { limit: Math.min(filter.limit || 50, 500) });
    return rows.sort((a, b) => b.create_time - a.create_time);
}

export async function summaryOf(evaluation: Evaluation): Promise<StageSummary> {
    const stage = evaluation.stages.find((s) => s.id === evaluation.current);
    const reqs = stage?.requirements || [];
    return { current: evaluation.current, current_requirements: reqs, pending: reqs.filter((r) => !r.met).length };
}

/** 订单事件：把事件派给所有订阅了该事件的任务 */
export async function handleEvent(orderId: string, event: string): Promise<number> {
    const tasks = (await listTasks()).filter((t) => t.enabled && t.hooks.length > 0 && t.triggers.includes(event));
    let queued = 0;
    for (const t of tasks) queued += (await runJobs(t, [orderId], "event", event)).length;
    return queued;
}

export async function clearJobs(): Promise<number> {
    const rows = await jobRepo.find({}, { limit: 20000 });
    for (const r of rows) await jobRepo.hardDelete({ id: r.id });
    return rows.length;
}

const timers = new Map<string, ReturnType<typeof setInterval>>();
const ticking = new Set<string>();

async function tick(taskId: string): Promise<void> {
    if (ticking.has(taskId)) return;
    ticking.add(taskId);
    try {
        await runPending([taskId]);
    } catch (e) {
        console.error(`[Job] scheduled run failed for ${taskId}`, e);
    } finally {
        ticking.delete(taskId);
    }
}

async function reschedule(): Promise<void> {
    for (const timer of timers.values()) clearInterval(timer);
    timers.clear();
    for (const t of await listTasks()) {
        if (!t.enabled || t.schedule_minutes <= 0) continue;
        timers.set(t.id, setInterval(() => void tick(t.id), t.schedule_minutes * 60_000));
    }
}

const MAX_KEPT_JOBS = 1000;

export async function pruneOldJobs(keep = MAX_KEPT_JOBS): Promise<number> {
    try {
        const rows = await jobRepo.find({}, { limit: 100000 });
        if (rows.length <= keep) return 0;
        const sorted = [...rows].sort((a, b) => (b.create_time || 0) - (a.create_time || 0));
        const toDrop = sorted.slice(keep).filter((r) => r.status !== "running" && r.status !== "queued");
        for (const r of toDrop) {
            await jobRepo.hardDelete({ id: r.id });
        }
        if (toDrop.length > 0) {
            console.log(`[Job] pruned ${toDrop.length} old jobs (kept latest ${keep})`);
        }
        return toDrop.length;
    } catch (e) {
        console.error("[Job] pruneOldJobs failed:", e);
        return 0;
    }
}

let pruneTimer: ReturnType<typeof setInterval> | null = null;

export function startJobScheduler(): void {
    void reschedule();
    if (!pruneTimer) {
        setTimeout(() => void pruneOldJobs(MAX_KEPT_JOBS), 10_000);
        pruneTimer = setInterval(() => void pruneOldJobs(MAX_KEPT_JOBS), 30 * 60_000);
    }
}
