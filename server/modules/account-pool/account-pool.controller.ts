import { accountPoolRoutes } from "../../../shared/modules/account-pool/account-pool.router";
import {
    AccountPoolAssignRequest,
    AccountPoolListRequest,
    AccountPoolPlanRequest,
    AccountPoolRemoveRequest,
    AccountPoolSyncVisaStatusRequest,
    AccountPoolUpsertRequest,
} from "../../../shared/modules/account-pool/account-pool.interface";
import * as svc from "./account-pool.service";
import { syncVisaStatusFromEmails } from "./visa-status.service";

async function list(request: AccountPoolListRequest) {
    const req = AccountPoolListRequest.self(request);
    const rows = await svc.listByOrder(req.order_id);
    const list = await svc.attachMailboxLabels(await svc.listDTO(req.order_id, req.with_secret));
    return { list, total: list.length };
}

async function plan(request: AccountPoolPlanRequest) {
    const req = AccountPoolPlanRequest.self(request);
    const platform = (request as any)?.platform || undefined;
    const rows = await svc.planAccounts(req.order_id, platform);
    return { list: await svc.toDTOs(rows, req.order_id) };
}

async function upsert(request: AccountPoolUpsertRequest) {
    const req = AccountPoolUpsertRequest.self(request);
    const row = await svc.upsertAccount(req.id, {
        email: req.email,
        password: req.password,
        label: req.label,
        platforms: req.platforms,
        fv_numbers: req.fv_numbers,
        tls_links: req.tls_links,
        expected_place: req.expected_place,
        actual_place: req.actual_place,
        vouchers: req.vouchers,
        appointment_vouchers: req.appointment_vouchers,
        visa_status: req.visa_status,
        visa_courier: req.visa_courier,
        visa_tracking_no: req.visa_tracking_no,
        clear_visa_alert: req.clear_visa_alert,
        remark: req.remark,
    });
    return { account: await svc.toDTO(row, false, row.order_id) };
}

async function assign(request: AccountPoolAssignRequest) {
    const req = AccountPoolAssignRequest.self(request);
    const rows = await svc.assignCustomers(req.order_id, req.account_id, req.customer_ids);
    return { list: await svc.toDTOs(rows, req.order_id) };
}

async function remove(request: AccountPoolRemoveRequest) {
    const req = AccountPoolRemoveRequest.self(request);
    const rows = await svc.removeAccount(req.id);
    return { list: rows.length > 0 ? await svc.toDTOs(rows, rows[0].order_id) : [] };
}

async function syncVisaStatus(request: AccountPoolSyncVisaStatusRequest) {
    const req = AccountPoolSyncVisaStatusRequest.self(request);
    const result = await syncVisaStatusFromEmails({
        orderId: req.order_id,
        limit: req.limit,
    });
    if (req.order_id) {
        const list = await svc.attachMailboxLabels(await svc.listDTO(req.order_id, false));
        return { ...result, list };
    }
    return result;
}

export const accountPoolMount = {
    routes: accountPoolRoutes,
    handlers: { list, plan, upsert, assign, remove, syncVisaStatus },
};
