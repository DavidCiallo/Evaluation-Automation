export type AutomationEventType =
    | "email.received"
    | "survey.submitted"
    | "visago.order_created"
    | "material.packed"
    | "timer.tick"
    | "system.error"
    | string;

export type AutomationEventStatus = "pending" | "processing" | "done" | "failed";

export interface EventActionLog {
    pipeline_id: string;
    pipeline_name: string;
    action: string;
    status: "ok" | "skipped" | "error";
    detail: string;
    time: number;
}

export interface AutomationEventEntity {
    id: string;
    type: AutomationEventType;
    source: string;
    dedupe_key?: string;
    order_id?: string | null;
    payload: Record<string, any>;
    status: AutomationEventStatus;
    attempts: number;
    max_attempts: number;
    error?: string | null;
    actions_taken: EventActionLog[];
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export type PipelineActionType =
    | "refresh_order_forms"
    | "auto_issue_confirmation"
    | "ai_email_order_update"
    | "vfs_pdf_match"
    | "add_order_remark"
    | "ai_diagnose_error"
    | "webhook";

export interface PipelineActionStep {
    type: PipelineActionType;
    params?: Record<string, any>;
}

export interface AutomationPipelineEntity {
    id: string;
    name: string;
    description: string;
    enabled: boolean;
    is_builtin: boolean;
    trigger_event: AutomationEventType;
    /** 可选关键词匹配（匹配 payload JSON 字符串，留空表示全部触发） */
    match_keyword?: string;
    mode: "rule" | "ai";
    /** AI 模式下的自定义决策提示词 */
    ai_prompt?: string;
    actions: PipelineActionStep[];
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export const EVENT_TYPE_OPTIONS: Array<{ value: AutomationEventType; label: string }> = [
    { value: "email.received", label: "新邮件到达 (email.received)" },
    { value: "survey.submitted", label: "表单提交/同步 (survey.submitted)" },
    { value: "visago.order_created", label: "VisaGo 新建订单 (visago.order_created)" },
    { value: "material.packed", label: "材料打包完成 (material.packed)" },
    { value: "timer.tick", label: "定时巡检触发 (timer.tick)" },
    { value: "system.error", label: "系统异常/报错 (system.error)" },
];

export const PIPELINE_ACTION_OPTIONS: Array<{ value: PipelineActionType; label: string }> = [
    { value: "refresh_order_forms", label: "刷新关联订单表单进度" },
    { value: "auto_issue_confirmation", label: "自动签发 3 天确认单" },
    { value: "vfs_pdf_match", label: "解析 VFS 预约信 PDF 并按人名/护照号自动归单" },
    { value: "ai_email_order_update", label: "AI 解析邮件并更新订单/签证状态" },
    { value: "add_order_remark", label: "写入订单备注" },
    { value: "ai_diagnose_error", label: "AI 诊断异常并记录" },
    { value: "webhook", label: "调用外部 Webhook" },
];
