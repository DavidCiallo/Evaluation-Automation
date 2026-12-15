export interface AutomationHookMeta {
    key: string;
    label: string;
    description: string;
    /** 不依赖订单阶段，任何阶段都执行 */
    global: boolean;
    /** 只在订单处于这些阶段时执行；global 钩子为空表示任何阶段都执行 */
    stages: string[];
}

export const AUTOMATION_HOOKS: AutomationHookMeta[] = [
    {
        key: "ingest_forms",
        label: "拉取表单提交",
        description: "从 Mike 表单系统抓取新提交，写入素材和客户资料",
        global: true,
        stages: [],
    },
    {
        key: "sync_confirmations",
        label: "同步确认单",
        description: "把已提交的表单同步生成合同确认单",
        global: true,
        stages: [],
    },
    {
        key: "refresh_stage",
        label: "重算订单阶段",
        description: "评估各阶段条件，把当前阶段和待办写进订单备注",
        global: true,
        stages: [],
    },
    {
        key: "bind_forms",
        label: "自动绑定表单",
        description: "给还没绑定表单的客户绑定对应的表单链接",
        global: false,
        stages: ["form_collection"],
    },
    {
        key: "dispatch_registration",
        label: "派发注册任务",
        description: "给账号池里已有邮箱密码的账号派发注册机器人任务",
        global: false,
        stages: ["registration"],
    },
    {
        key: "sync_visa_status",
        label: "同步签证状态",
        description: "从办签邮箱扫描 TLS / VFS 进度邮件，自动更新签证状态与运单号",
        global: false,
        stages: ["visa_status"],
    },
    {
        key: "auto_issue_confirmation",
        label: "自动签发 3 天确认单",
        description: "表单校验通过且未豁免确认单的客户，自动签发有效期 3 天的信息确认单",
        global: true,
        stages: [],
    },
    {
        key: "waive_visago_confirmation",
        label: "VisaGo 自动跳过确认单",
        description: "识别 VisaGo 来源订单，自动豁免「信息确认」阶段（理由：VisaGo 来源）",
        global: true,
        stages: [],
    },
    {
        key: "init_materials",
        label: "自动初始化材料清单",
        description: "按每位客户的签证类型自动生成对应的默认材料清单",
        global: true,
        stages: [],
    },
    {
        key: "pack_push_materials",
        label: "打包材料并推送 VisaGo",
        description: "将已上传材料打包为 ZIP 压缩包，并自动推送下载链接给 VisaGo 客户",
        global: true,
        stages: [],
    },
    {
        key: "ai_email_analyze",
        label: "AI 深度解析办签邮件",
        description: "调用 AI 扫描办签邮箱最新邮件，识别预约成功、使馆进度、补件或拒签异常并更新订单",
        global: true,
        stages: [],
    },
    {
        key: "sync_appointment_from_email",
        label: "从邮件提取预约时间",
        description: "扫描办签邮箱中的预约确认/支付提醒邮件，自动写入预约时间与备注",
        global: true,
        stages: [],
    },
    {
        key: "ai_stage_diagnose",
        label: "AI 诊断卡单并给建议",
        description: "分析当前订单阻塞的阶段与缺失项，由 AI 生成客服下一步处理建议写入备注",
        global: true,
        stages: [],
    },
    {
        key: "ai_custom_agent",
        label: "AI 自由执行指令（提示词驱动）",
        description: "按你填写的自然语言提示词，由 AI 自主决定把订单推送至指定阶段、豁免阶段、更新签证状态、签发确认单、打包材料或写备注",
        global: true,
        stages: [],
    },
    {
        key: "emit_automation_event",
        label: "投递至事件总线",
        description: "向「自动化引擎」持久化事件总线投递订单事件，联动自定义 AI 或 Webhook 流水线",
        global: true,
        stages: [],
    },
];

export interface AutomationTriggerMeta {
    key: string;
    label: string;
    description: string;
}

export const AUTOMATION_TRIGGERS: AutomationTriggerMeta[] = [
    { key: "order_created", label: "新建订单", description: "订单被创建时" },
    { key: "visago_synced", label: "VisaGo 同步", description: "VisaGo 新单同步到评估台时" },
    { key: "visa_type_changed", label: "签证类型变更", description: "订单的签证类型被修改时" },
    { key: "order_cancelled", label: "订单取消", description: "订单被取消时" },
    { key: "order_reopened", label: "订单恢复", description: "已取消的订单被重新打开时" },
    { key: "account_bound", label: "绑定账号", description: "账号池里绑定了账号，或补全了邮箱密码" },
    { key: "form_submitted", label: "表单提交", description: "客户在内置表单或麦客提交表单时" },
    { key: "confirmation_received", label: "确认单回签", description: "确认单收到回签，或回签被撤销" },
    { key: "appointment_booked", label: "预约位置确认", description: "录入或识别到实际预约时间时" },
    { key: "materials_ready", label: "材料准备就绪", description: "材料清单全部就绪或打包完成时" },
    { key: "email_received", label: "收到新邮件", description: "办签邮箱收到新的签证相关邮件时" },
    { key: "message_received", label: "客户消息", description: "订单对应的聊天收到新消息" },
];

export interface AutomationTask {
    id: string;
    name: string;
    enabled: boolean;
    /** 按顺序执行 */
    hooks: string[];
    /** 空数组表示不自动触发，只能手动执行 */
    triggers: string[];
    /** 定时轮询间隔（分钟），0 表示不轮询 */
    schedule_minutes: number;
    /** 只处理还没有成功跑过本任务的订单 */
    only_pending: boolean;
    /** 自然语言提示词：供「AI 自由执行指令」钩子自主决定调用哪些订单动作 */
    ai_prompt?: string;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export const DEFAULT_AUTOMATION_TASKS: AutomationTask[] = [
    {
        id: "order-evaluation",
        name: "订单阶段评估",
        enabled: true,
        hooks: ["ingest_forms", "sync_confirmations", "refresh_stage", "bind_forms", "dispatch_registration"],
        triggers: [
            "order_created",
            "visa_type_changed",
            "order_reopened",
            "account_bound",
            "form_submitted",
            "confirmation_received",
        ],
        schedule_minutes: 0,
        only_pending: true,
        create_time: 0,
        update_time: null,
        delete_time: null,
    },
    {
        // 请求路径里不再跑识别之后，没人点就不会有表单被匹配，靠这个任务兜底
        id: "form-autosync",
        name: "表单自动匹配（每小时）",
        enabled: true,
        hooks: ["bind_forms"],
        triggers: [],
        schedule_minutes: 60,
        // 必须每轮都扫：上次跑成功不代表以后没有新提交
        only_pending: false,
        create_time: 0,
        update_time: null,
        delete_time: null,
    },
];

function orderedBy(keys: string[], meta: Array<{ key: string }>): string[] {
    const picked = new Set(keys);
    return meta.filter((m) => picked.has(m.key)).map((m) => m.key);
}

export interface AutomationTaskInput {
    name?: unknown;
    enabled?: unknown;
    hooks?: unknown;
    triggers?: unknown;
    schedule_minutes?: unknown;
    only_pending?: unknown;
    ai_prompt?: unknown;
}

export function normalizeAutomationTask(input: AutomationTaskInput & { id: string; create_time?: number }, prev?: AutomationTask | null): AutomationTask {
    const src = input && typeof input === "object" ? input : ({} as AutomationTaskInput);
    const strList = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    return {
        id: input.id,
        name: String(src.name ?? prev?.name ?? "").trim() || "未命名任务",
        enabled: src.enabled !== undefined ? src.enabled !== false : (prev?.enabled ?? true),
        hooks: src.hooks !== undefined ? orderedBy(strList(src.hooks), AUTOMATION_HOOKS) : (prev?.hooks ?? []),
        triggers: src.triggers !== undefined ? orderedBy(strList(src.triggers), AUTOMATION_TRIGGERS) : (prev?.triggers ?? []),
        schedule_minutes:
            src.schedule_minutes !== undefined
                ? Math.max(0, Math.min(1440, Math.floor(Number(src.schedule_minutes) || 0)))
                : (prev?.schedule_minutes ?? 0),
        only_pending: src.only_pending !== undefined ? src.only_pending !== false : (prev?.only_pending ?? true),
        ai_prompt: src.ai_prompt !== undefined ? String(src.ai_prompt || "").trim() : (prev?.ai_prompt ?? ""),
        create_time: prev?.create_time ?? input.create_time ?? Date.now(),
        update_time: prev?.update_time ?? null,
        delete_time: null,
    };
}

export function hookMeta(key: string): AutomationHookMeta | undefined {
    return AUTOMATION_HOOKS.find((h) => h.key === key);
}

export function triggerMeta(key: string): AutomationTriggerMeta | undefined {
    return AUTOMATION_TRIGGERS.find((t) => t.key === key);
}

export function isHookKey(key: string): boolean {
    return AUTOMATION_HOOKS.some((h) => h.key === key);
}

export function isTriggerKey(key: string): boolean {
    return AUTOMATION_TRIGGERS.some((t) => t.key === key);
}
