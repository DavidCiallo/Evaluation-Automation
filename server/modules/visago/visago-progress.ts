import type { PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import Repository from "../../lib/repository";
import { visagoClient } from "../../lib/visago-client";

const accountRepo = Repository.instance<PoolAccountEntity>("AccountPool");
const orderRepo = Repository.instance<OrderEntity>("Order");
let flushing = false;

export async function flushVisagoProgress(): Promise<void> {
    if (flushing || !visagoClient.isConfigured()) return;
    flushing = true;
    try {
        const pendingStatus = await accountRepo.find({ visago_status_pending: { $gt: "" } });
        const pendingAppointment = await accountRepo.find({ visago_appointment_pending: { $gt: "" } });
        const pending = new Map([...pendingStatus, ...pendingAppointment].map((account) => [account.id, account]));
        const groups = new Map<string, PoolAccountEntity[]>();
        for (const account of pending.values()) {
            const group = groups.get(account.order_id) || [];
            group.push(account);
            groups.set(account.order_id, group);
        }
        for (const [orderId, accounts] of groups) {
            const order = await orderRepo.findOne({ id: orderId });
            if (!order || order.cancelled_at || !order.external_id) continue;
            const active = accounts.filter((account) => !account.archived);
            const status = active.filter((account) => account.visago_status_pending)
                .sort((a, b) => (b.visa_status_time || 0) - (a.visa_status_time || 0))[0];
            const appointment = active.filter((account) => account.visago_appointment_pending)
                .sort((a, b) => b.visago_appointment_pending!.localeCompare(a.visago_appointment_pending!))[0];
            if (status || appointment) {
                const result = await visagoClient.pushOrderProgress(order.external_id, {
                    ...(status ? { visa_status: status.visa_status } : {}),
                    ...(appointment ? { actual_place: appointment.actual_place || "" } : {}),
                });
                if (!result.ok) {
                    console.warn("[visago] progress push will retry:", result.error);
                    continue;
                }
            }
            for (const account of accounts) {
                if (account.visago_status_pending) {
                    await accountRepo.update({ id: account.id, visago_status_pending: account.visago_status_pending }, { visago_status_pending: null });
                }
                if (account.visago_appointment_pending) {
                    await accountRepo.update({ id: account.id, visago_appointment_pending: account.visago_appointment_pending }, { visago_appointment_pending: null });
                }
            }
        }
    } catch (error) {
        console.warn("[visago] progress retry failed:", error);
    } finally {
        flushing = false;
    }
}
