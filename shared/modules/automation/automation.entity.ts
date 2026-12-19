export type AutomationEventType =
    | "email.received"
    | "survey.submitted"
    | "visago.order_created"
    | "confirmation.signed"
    | "appointment.booked"
    | "materials.ready"
    | "material.packed"
    | "order.sla_alert"
    | "timer.tick"
    | "system.error"
    | string;

export type AutomationEventStatus = "pending" | "processing" | "done" | "failed";

export interface EventActionLog {
    pipeline_id: string;
    pipeline_name: string;
    action: string;
    step_key?: string;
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
    | "auto_allocate_accounts"
    | "init_materials"
    | "pack_push_materials"
    | "waive_visago_confirmation"
    | "ai_email_order_update"
    | "vfs_pdf_match"
    | "sla_radar_scan"
    | "auto_complete_submitted"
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
    { value: "confirmation.signed", label: "确认单全部回签 (confirmation.signed)" },
    { value: "appointment.booked", label: "预约成功 (appointment.booked)" },
    { value: "materials.ready", label: "材料全部就绪 (materials.ready)" },
    { value: "material.packed", label: "材料打包完成 (material.packed)" },
    { value: "order.sla_alert", label: "SLA 临期/滞留预警 (order.sla_alert)" },
    { value: "timer.tick", label: "定时巡检触发 (timer.tick)" },
    { value: "sla.scan_requested", label: "手动 SLA 巡检" },
    { value: "automation.pipeline_test", label: "规则动作预览" },
    { value: "system.error", label: "系统异常/报错 (system.error)" },
];

export const PIPELINE_ACTION_OPTIONS: Array<{ value: PipelineActionType; label: string }> = [
    { value: "refresh_order_forms", label: "刷新关联订单表单进度" },
    { value: "auto_issue_confirmation", label: "自动签发 3 天确认单" },
    { value: "auto_allocate_accounts", label: "自动分配办签账号并挂接客户" },
    { value: "init_materials", label: "自动初始化材料清单并归入预约信" },
    { value: "pack_push_materials", label: "自动打包材料 ZIP 并推送至 VisaGo" },
    { value: "waive_visago_confirmation", label: "自动豁免 VisaGo 订单信息确认" },
    { value: "vfs_pdf_match", label: "解析 VFS 预约信 PDF 并按人名/护照号自动归单" },
    { value: "ai_email_order_update", label: "AI 解析邮件并更新订单/签证状态" },
    { value: "sla_radar_scan", label: "SLA 雷达巡检（临期递签缺材料 / 阶段滞留预警）" },
    { value: "auto_complete_submitted", label: "递签满48h自动完结" },
    { value: "add_order_remark", label: "写入订单备注" },
    { value: "ai_diagnose_error", label: "AI 诊断异常并记录" },
    { value: "webhook", label: "调用外部 Webhook" },
];
