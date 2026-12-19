import { orderRoutes } from "../../../shared/modules/order/order.router";
import {
    OrderListRequest,
    OrderDetailRequest,
    OrderCancelRequest,
    OrderReopenRequest,
    OrderPluginActionRequest,
    OrderUpdateCustomerRemarkRequest,
    OrderRemarkRequest,
    OrderSetVisaTypeRequest,
    OrderCreateFromChatRequest,
    OrderCreateRequest,
    OrderRelatedChatsRequest,
    OrderLinkChatRequest,
    OrderMergeRequest,
} from "../../../shared/modules/order/order.interface";
import * as svc from "./order.service";
import { getIdentifyByVerify } from "../auth/auth.service";
import { typeformClient } from "../../lib/typeform-client";

async function list(request: OrderListRequest) {
    const req = OrderListRequest.self(request);
    const { list, total, visa_type_counts, urgent_count, evaluation } = await svc.findOrders({
        page: req.page,
        status: req.status,
        agent_id: req.agent_id,
        agent_ids: req.agent_ids,
        visa_types: req.visa_types,
        stages: req.stages,
        customer: req.customer,
        start: req.start,
        end: req.end,
        with_counts: !!req.with_counts,
        urgent_only: req.urgent_only,
    });
    return { list: await svc.toDTOs(list, !!req.with_stages, evaluation), total, visa_type_counts, urgent_count };
}

async function detail(request: OrderDetailRequest) {
    const req = OrderDetailRequest.self(request);
    const order = await svc.findOne(req.id);
    if (!order) throw "order not found";
    return { order: await svc.toDTO(order) };
}

async function cancel(request: OrderCancelRequest) {
    const req = OrderCancelRequest.self(request);
    const by = req.auth ? getIdentifyByVerify(req.auth) || "" : "";
    const order = await svc.cancelOrder(req.id, req.note, by);
    if (!order) throw "cancel failed";
    return { order: await svc.toDTO(order) };
}

async function reopen(request: OrderReopenRequest) {
    const req = OrderReopenRequest.self(request);
    const by = req.auth ? getIdentifyByVerify(req.auth) || "" : "";
    const order = await svc.reopenOrder(req.id, req.note, by);
    if (!order) throw "reopen failed";
    return { order: await svc.toDTO(order) };
}

async function pluginAction(request: OrderPluginActionRequest) {
    const req = OrderPluginActionRequest.self(request);
    const { result, order } = await svc.dispatchPluginAction(req.id, req.plugin_id, req.action, req.payload);
    return { result, order: await svc.toDTO(order) };
}

async function updateCustomerRemark(request: OrderUpdateCustomerRemarkRequest) {
    const req = OrderUpdateCustomerRemarkRequest.self(request);
    const order = await svc.updateCustomerRemark(req.id, req.customer_remark);
    if (!order) throw "order not found";
    return { order: await svc.toDTO(order) };
}

async function remark(request: OrderRemarkRequest) {
    const req = OrderRemarkRequest.self(request);
    const order = await svc.appendRemark(req.id, req.content, "manual");
    if (!order) throw "order not found";
    return { order: await svc.toDTO(order) };
}

async function setVisaType(request: OrderSetVisaTypeRequest) {
    const req = OrderSetVisaTypeRequest.self(request);
    const order = await svc.setOrderVisaType(req.id, req.visa_type);
    if (!order) throw "order not found";
    return { order: await svc.toDTO(order) };
}

async function createFromChat(request: OrderCreateFromChatRequest) {
    const req = OrderCreateFromChatRequest.self(request);
    const order = await svc.createOrderFromChat(req.chat_id, req.order_name);
    if (!order) throw "create order failed";
    return { order: await svc.toDTO(order) };
}

async function create(request: OrderCreateRequest) {
    const req = OrderCreateRequest.self(request);
    const order = await svc.createManualOrder({
        order_name: req.order_name,
        customer_id: req.customer_id,
        customer_name: req.customer_name,
        source: req.source,
    });
    return { order: await svc.toDTO(order) };
}

async function relatedChats(request: OrderRelatedChatsRequest) {
    const req = OrderRelatedChatsRequest.self(request);
    return await svc.getRelatedChats(req.id);
}

async function linkChat(request: OrderLinkChatRequest) {
    const req = OrderLinkChatRequest.self(request);
    const order = await svc.linkChat(req.id, req.chat_id);
    if (!order) throw "order not found";
    return { order: await svc.toDTO(order) };
}

async function merge(request: OrderMergeRequest) {
    const req = OrderMergeRequest.self(request);
    const by = req.auth ? getIdentifyByVerify(req.auth) || "" : "";
    const order = await svc.mergeOrders(req.target_id, req.source_ids, by);
    if (!order) throw "order not found";
    return { order: await svc.toDTO(order) };
}

async function typeformForms() {
    const list = await typeformClient.getForms();
    return { list };
}

async function publicStatus(request: any) {
    const orderId = String(request?.order_id || "").trim();
    if (!orderId) throw "order_id is required";
    return svc.getPublicOrderStatus(orderId);
}

async function visagoAppointmentWebhook(request: any) {
    return svc.ingestVisagoAppointmentPdf({
        ea_order_id: String(request?.ea_order_id || "").trim() || undefined,
        visago_id: String(request?.visago_id || "").trim() || undefined,
        filename: String(request?.filename || "appointment.pdf").trim(),
        pdf_base64: String(request?.pdf_base64 || ""),
        position: String(request?.position || "").trim() || undefined,
        city: String(request?.city || "").trim() || undefined,
        passports: Array.isArray(request?.passports) ? request.passports : [],
    });
}

async function batchAction(request: any) {
    const orderIds = Array.isArray(request?.order_ids) ? request.order_ids : [];
    const action = String(request?.action || "").trim() as svc.BatchOrderAction;
    if (!action) throw "action is required";
    if (orderIds.length === 0) throw "order_ids is required";
    return svc.batchRunOrderAction(orderIds, action);
}

async function nextActions(request: any) {
    const orderId = String(request?.order_id || "").trim();
    if (!orderId) throw "order_id is required";
    return svc.computeOrderNextActions(orderId, { withAi: Boolean(request?.with_ai ?? request?.withAi) });
}

export const orderMount = {
    routes: orderRoutes,
    handlers: { list, detail, cancel, reopen, pluginAction, updateCustomerRemark, remark, setVisaType, createFromChat, create, relatedChats, linkChat, merge, typeformForms, publicStatus, visagoAppointmentWebhook, batchAction, nextActions },
};
