import type {
    AutomationEventEntity,
    AutomationEventStatus,
    AutomationEventType,
    AutomationPipelineEntity,
    PipelineActionStep,
} from "./automation.entity";

export const automationRoutes = {
    base: "/api",
    prefix: "/automation",
    events: {
        path: "/events",
        request: {} as { status?: AutomationEventStatus; type?: string; limit?: number; auth?: string },
        response: {} as { success: boolean; data?: { list: AutomationEventEntity[]; total: number }; message?: string },
    },
    eventStatus: {
        path: "/event-status",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { event: AutomationEventEntity }; message?: string },
    },
    emit: {
        path: "/emit",
        request: {} as {
            type: AutomationEventType;
            source?: string;
            order_id?: string;
            dedupe_key?: string;
            payload?: Record<string, any>;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { event: AutomationEventEntity; deduped?: boolean }; message?: string },
    },
    retry: {
        path: "/retry",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    retryFailed: {
        path: "/retry-failed",
        request: {} as { type?: string; limit?: number; auth?: string },
        response: {} as { success: boolean; data?: { retried: number; ids: string[] }; message?: string },
    },
    pipelines: {
        path: "/pipelines",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { list: AutomationPipelineEntity[] }; message?: string },
    },
    pipelineSave: {
        path: "/pipeline-save",
        request: {} as {
            id?: string;
            name: string;
            description?: string;
            enabled?: boolean;
            trigger_event: AutomationEventType;
            match_keyword?: string;
            mode: "rule" | "ai";
            ai_prompt?: string;
            actions: PipelineActionStep[];
            auth?: string;
        },
        response: {} as { success: boolean; data?: { pipeline: AutomationPipelineEntity }; message?: string },
    },
    pipelineToggle: {
        path: "/pipeline-toggle",
        request: {} as { id: string; enabled: boolean; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    pipelineDelete: {
        path: "/pipeline-delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    seed: {
        path: "/seed",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { seeded: number; total: number }; message?: string },
    },
    opsDigest: {
        path: "/ops-digest",
        request: {} as { auth?: string },
        response: {} as {
            success: boolean;
            data?: {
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
            };
            message?: string;
        },
    },
} as const;
