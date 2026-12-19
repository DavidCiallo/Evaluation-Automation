import Repository from "../../lib/repository";
import { nanoid } from "nanoid";
import { isLlmConfigured } from "../../lib/llm";
import { ingestMikeSubmissions } from "../form/mike-ingest";
import { syncSubmissionsToContracts } from "../form/submission-sync.service";
import { evaluateOrderStages, getStageWaivers } from "../order/stage.service";
import { appendRemark, dispatchPluginAction } from "../order/order.service";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import { isRegistrationDone, type PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import {
    STANDARD_PLUGIN_ID,
    effectiveCustomers,
    type StandardPluginData,
} from "../../../shared/modules/order/plugins/standard.manifest";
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
const completionRepo = Repository.instance<{ id: string; task_id: string; order_id: string }>("JobCompletion");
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
    stage: OrderStageId | null;
    waivers: Record<string, StageWaiver>;
}

const HOOKS: Record<string, { available: () => boolean; run: (order: OrderEntity, aiPrompt?: string) => Promise<StepRun> }> = {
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
            const accounts = (await accountRepo.find({ order_id: order.id }))
                .filter((account) => !account.archived && !account.delete_time && !isRegistrationDone(account));
            if (!accounts.length) return run;

            const { findTasks } = await import("../robot-task/robot-task.service");
            const robotTasks = await findTasks({ order_id: order.id });
            const active = new Set(robotTasks.filter((task) => task.status !== "succeeded" && task.status !== "failed")
                .map((task) => task.account_id));
            let dispatched = 0;
            let waiting = 0;
            const blocked: string[] = [];
            for (const account of accounts) {
                if (active.has(account.id)) { waiting++; continue; }
                if (!account.email || !account.password) {
                    blocked.push((account.label || account.id) + " 缺少邮箱或密码");
                    continue;
                }
                try {
                    await dispatch(order.id, account.id);
                    dispatched++;
                } catch (error) {
                    blocked.push((account.label || account.id) + "：" + (error instanceof Error ? error.message : String(error)));
                }
            }
            if (blocked.length) {
                throw new Error(["已派发 " + dispatched + " 个", "等待回调 " + waiting + " 个", ...blocked].join("；"));
            }
            return { ...run, message: "已派发 " + dispatched + " 个注册任务，等待机器人回调 " + (dispatched + waiting) + " 个" };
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
            const { result: res } = await dispatchPluginAction(order.id, STANDARD_PLUGIN_ID, "auto-init-materials", {});
            const initialized = Number(res?.initialized_customers ?? res?.initialized ?? 0);
            const attached = Number(res?.attached_vouchers ?? res?.attached ?? 0);
            const msg =
                res?.message ||
                (initialized > 0 || attached > 0
                    ? `已为 ${initialized} 位客户初始化材料清单${attached > 0 ? `并归入 ${attached} 份预约信` : ""}`
                    : "材料清单均已初始化");
            return { message: msg, stage: null, waivers: getStageWaivers(order) };
        },
    },
    pack_push_materials: {
        available: () => true,
        run: async (order) => {
            const { result: res } = await dispatchPluginAction(order.id, STANDARD_PLUGIN_ID, "pack-materials", {});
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
            const accounts = await accountRepo.find({ order_id: order.id });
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
            const accounts = await accountRepo.find({ order_id: order.id });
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
            const { setOrderVisaType } = await import("../order/order.service");
            const evaluation = await evaluateOrderStages(order);
            const accounts = await accountRepo.find({ order_id: order.id });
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
                    waivers[String(args.stage_id) as OrderStageId] = { by: "AI 代理", time: Date.now(), reason: String(args.reason || "AI 指令豁免") };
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
                        await accountRepo.update({ id: acc.id }, { visa_status: String(args.status) as any, visa_status_time: Date.now() });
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
                    await dispatchPluginAction(order.id, STANDARD_PLUGIN_ID, "pack-materials", {});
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

const JOB_LEASE_MS = 5 * 60_000;
const activeJobIds = new Set<string>();
const activeJobOrders = new Set<string>();
const enqueueing = new Set<string>();
let jobWorkerRunning = false;

async function recoverInterruptedJobs(): Promise<void> {
    for (const job of await jobRepo.find({ status: "running" })) {
        if (activeJobIds.has(job.id) || (job.lease_until || 0) > Date.now()) continue;
        await jobRepo.update(
            { id: job.id, status: "running", lease_until: job.lease_until },
            { status: "queued", lease_until: null, lease_token: null, error: "已恢复中断的任务，等待继续执行" },
        );
    }
}

async function recordJobCompletion(job: JobEntity): Promise<void> {
    const id = JSON.stringify([job.task_id, job.order_id]);
    if (!await completionRepo.findOne({ id })) {
        await completionRepo.insert({ id, task_id: job.task_id, order_id: job.order_id });
    }
}

async function execute(job: JobEntity): Promise<void> {
    const startedAt = job.started_time || Date.now();
    const leaseToken = nanoid(12);
    const claimed = await jobRepo.update(
        { id: job.id, status: "queued" },
        { status: "running", started_time: startedAt, error: null, lease_token: leaseToken, lease_until: Date.now() + JOB_LEASE_MS },
    );
    if (!claimed) return;
    const updateRunning = (patch: Partial<JobEntity>) => jobRepo.update(
        { id: job.id, status: "running", lease_token: leaseToken },
        patch,
    );
    const heartbeat = setInterval(() => {
        void updateRunning({ lease_until: Date.now() + JOB_LEASE_MS }).catch(console.error);
    }, 30_000);
    const steps = [...(job.steps || [])];
    let error: string | null = null;
    try {
        const task = job.task_id ? await taskRepo.findOne({ id: job.task_id }) : null;
        const plan = job.steps_plan || [];
        for (const key of plan) {
            if (steps.some((step) => step.key === key && step.status !== "failed")) continue;
            const order = await orderRepo.findOne({ id: job.order_id });
            if (!order || order.cancelled_at || order.delete_time) throw new Error("订单已取消或不存在");
            const step = await runStep(key, order, task?.ai_prompt);
            const last = steps.findIndex((item) => item.key === key);
            if (last >= 0) steps[last] = step;
            else steps.push(step);
            if (!await updateRunning({ steps: [...steps], lease_until: Date.now() + JOB_LEASE_MS })) return;
            if (step.status === "failed") throw new Error(step.message || "步骤执行失败");
        }
        if (!steps.some((step) => step.status === "succeeded")) {
            throw new Error(steps.map((step) => step.message).filter(Boolean).join("；") || "当前无可执行步骤");
        }
        if (plan.includes("refresh_stage")) {
            const current = await orderRepo.findOne({ id: job.order_id });
            if (!current || current.cancelled_at || (await evaluateOrderStages(current)).stages[0]?.state !== "done") {
                throw new Error("订单信息阶段未完成");
            }
        }
        await recordJobCompletion(job);
    } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
    } finally {
        clearInterval(heartbeat);
    }
    const applied = await updateRunning({
        status: error ? "failed" : "succeeded",
        steps,
        error,
        lease_until: null,
        lease_token: null,
        finished_time: Date.now(),
        duration_ms: Date.now() - startedAt,
    });
    if (!applied || error) return;
    for (const step of steps) {
        if (step.status === "succeeded" && step.message) {
            await appendRemark(job.order_id, "【" + job.task_name + "】" + step.message, "auto").catch(() => {});
        }
    }
}

async function processQueuedJobs(): Promise<void> {
    if (jobWorkerRunning) return;
    jobWorkerRunning = true;
    try {
        await recoverInterruptedJobs();
        const jobs = await jobRepo.find({ status: "queued" }, { oldestFirst: true, limit: 200 });
        const batch: JobEntity[] = [];
        const orders = new Set(activeJobOrders);
        for (const job of jobs) {
            if (orders.has(job.order_id)) continue;
            orders.add(job.order_id);
            batch.push(job);
            if (batch.length === 4) break;
        }
        await Promise.all(batch.map(async (job) => {
            activeJobIds.add(job.id);
            activeJobOrders.add(job.order_id);
            try {
                await execute(job);
            } catch (error) {
                console.error("[Job] execution interrupted:", error);
            } finally {
                activeJobIds.delete(job.id);
                activeJobOrders.delete(job.order_id);
            }
        }));
    } finally {
        jobWorkerRunning = false;
    }
}

function wakeJobWorker(): void {
    void processQueuedJobs().catch((error) => console.error("[Job] queue error:", error));
}

async function runJobs(
    task: AutomationTask,
    orderIds: string[],
    trigger: JobEntity["trigger"],
    event: string | null = null,
): Promise<JobEntity[]> {
    const jobs: JobEntity[] = [];
    for (const orderId of new Set(orderIds)) {
        const key = JSON.stringify([task.id, orderId]);
        if (enqueueing.has(key)) continue;
        enqueueing.add(key);
        try {
            const order = await orderRepo.findOne({ id: orderId });
            if (!order || order.cancelled_at || order.delete_time) continue;
            const existing = await jobRepo.find({ order_id: orderId, task_id: task.id, status: { $in: ["queued", "running"] } }, { limit: 1 });
            if (existing.length) continue;
            jobs.push(await jobRepo.insert({
                id: nanoid(10),
                task_id: task.id,
                task_name: task.name,
                order_id: orderId,
                trigger,
                trigger_event: event,
                steps_plan: planHooks(task, order),
                status: "queued",
                steps: [],
                error: null,
                started_time: null,
                finished_time: null,
                duration_ms: null,
            }));
        } finally {
            enqueueing.delete(key);
        }
    }
    if (jobs.length) wakeJobWorker();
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

export async function runPending(taskIds?: string[], trigger: JobEntity["trigger"] = "manual"): Promise<number> {
    const tasks = await resolveTasks(taskIds);
    if (tasks.length === 0) return 0;
    const active = activeOrders(await orderRepo.find());
    let queued = 0;
    for (const task of tasks) {
        let targets = active;
        if (task.only_pending) {
            const [completed, historical] = await Promise.all([
                completionRepo.find({ task_id: task.id }),
                jobRepo.find({ task_id: task.id, status: "succeeded" }),
            ]);
            const successful = new Set(completed.map((job) => job.order_id));
            for (const job of historical) {
                if (job.steps?.some((step) => step.status === "succeeded")) successful.add(job.order_id);
            }
            targets = active.filter((order) => !successful.has(order.id));
        }
        queued += (await runJobs(task, targets.map((order) => order.id), trigger)).length;
    }
    return queued;
}

export async function retryJob(id: string): Promise<{ ok: boolean }> {
    const job = await jobRepo.findOne({ id });
    if (!job || job.status !== "failed") return { ok: false };
    const inProgress = await jobRepo.find({
        order_id: job.order_id, task_id: job.task_id, status: { $in: ["queued", "running"] },
    }, { limit: 1 });
    if (inProgress.length) return { ok: false };
    const ok = await jobRepo.update({ id, status: "failed" }, {
        status: "queued",
        error: null,
        started_time: null,
        finished_time: null,
        duration_ms: null,
        steps: (job.steps || []).filter((step) => step.status === "succeeded"),
    });
    if (ok) wakeJobWorker();
    return { ok };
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
    const finished = rows.filter((r) => r.status === "failed" || r.status === "succeeded");
    for (const r of finished) {
        if (r.status === "succeeded" && r.steps?.some((step) => step.status === "succeeded")) await recordJobCompletion(r);
        await jobRepo.hardDelete({ id: r.id });
    }
    return finished.length;
}

const timers = new Map<string, ReturnType<typeof setInterval>>();
const ticking = new Set<string>();

async function tick(taskId: string): Promise<void> {
    if (ticking.has(taskId)) return;
    ticking.add(taskId);
    try {
        await runPending([taskId], "scheduled");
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
            if (r.status === "succeeded" && r.steps?.some((step) => step.status === "succeeded")) {
                await recordJobCompletion(r);
            }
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
let jobWorkerTimer: ReturnType<typeof setInterval> | null = null;

export function startJobScheduler(): void {
    void reschedule().catch((error) => console.error("[Job] schedule error:", error));
    if (!jobWorkerTimer) {
        jobWorkerTimer = setInterval(wakeJobWorker, 3000);
        wakeJobWorker();
    }
    if (!pruneTimer) {
        setTimeout(() => void pruneOldJobs(MAX_KEPT_JOBS), 10_000);
        pruneTimer = setInterval(() => void pruneOldJobs(MAX_KEPT_JOBS), 30 * 60_000);
    }
}
