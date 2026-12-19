import { automationRoutes } from "../../../shared/modules/automation/automation.router";
import * as svc from "./automation.service";

async function events(req: any) {
    return svc.listEvents({
        status: req?.status,
        type: req?.type,
        limit: req?.limit ? Number(req.limit) : 50,
    });
}

async function eventStatus(req: any) {
    if (!req?.id) throw new Error("缺少事件 ID");
    const event = await svc.getEvent(String(req.id));
    if (!event) throw new Error("事件不存在");
    return { event };
}

async function emit(req: any) {
    if (!req?.type) throw "type is required";
    const res = await svc.emitEvent({
        type: String(req.type),
        source: req?.source ? String(req.source) : "api",
        order_id: req?.order_id ? String(req.order_id) : null,
        dedupe_key: req?.dedupe_key ? String(req.dedupe_key) : undefined,
        payload: req?.payload && typeof req.payload === "object" ? req.payload : {},
    });
    void svc.processNextPendingEvents();
    return res;
}

async function retry(req: any) {
    if (!req?.id) throw "id is required";
    const res = await svc.retryEvent(String(req.id));
    void svc.processNextPendingEvents();
    return res;
}

async function retryFailed(req: any) {
    const res = await svc.retryFailedEvents({
        type: req?.type ? String(req.type) : undefined,
        limit: req?.limit ? Number(req.limit) : undefined,
    });
    if (res.retried > 0) {
        void svc.processNextPendingEvents();
    }
    return res;
}

async function pipelines() {
    return { list: await svc.listPipelines() };
}

async function pipelineSave(req: any) {
    return {
        pipeline: await svc.savePipeline({
            id: req?.id ? String(req.id) : undefined,
            name: String(req?.name || ""),
            description: req?.description ? String(req.description) : "",
            enabled: req?.enabled !== false,
            trigger_event: String(req?.trigger_event || "email.received"),
            match_keyword: req?.match_keyword ? String(req.match_keyword) : "",
            mode: req?.mode === "ai" ? "ai" : "rule",
            ai_prompt: req?.ai_prompt ? String(req.ai_prompt) : "",
            actions: Array.isArray(req?.actions) ? req.actions : [],
        }),
    };
}

async function pipelineToggle(req: any) {
    if (!req?.id) throw "id is required";
    return svc.togglePipeline(String(req.id), Boolean(req?.enabled));
}

async function pipelineDelete(req: any) {
    if (!req?.id) throw "id is required";
    return svc.deletePipeline(String(req.id));
}

async function seed() {
    return svc.seedDefaultPipelines();
}

async function opsDigest() {
    return svc.getOpsDigest();
}

export const automationMount = {
    routes: automationRoutes,
    handlers: {
        events,
        eventStatus,
        emit,
        retry,
        retryFailed,
        pipelines,
        pipelineSave,
        pipelineToggle,
        pipelineDelete,
        seed,
        opsDigest,
    },
};
