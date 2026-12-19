import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import { STANDARD_PLUGIN_ID, type StandardPluginData } from "../../../shared/modules/order/plugins/standard.manifest";
import Repository from "../../lib/repository";
import { getIntegration } from "../../lib/integration-settings";

const orders = Repository.instance<OrderEntity>("Order");
const sending = new Set<string>();

function materialData(order: OrderEntity): StandardPluginData {
    return order.data?.[STANDARD_PLUGIN_ID] || {};
}

export async function saveMaterialPackage(order: OrderEntity, url: string, name: string, target: string): Promise<void> {
    const saved = await orders.atomicPatch({ id: order.id }, (current) => {
        if (!current || current.cancelled_at) return null;
        const std = materialData(current);
        const previous = materialData(order);
        if (JSON.stringify(std.materials_by_customer) !== JSON.stringify(previous.materials_by_customer)) {
            throw new Error("打包期间材料已更新，请重新打包");
        }
        return {
            visago_materials_pending: target ? url : null,
            data: {
                ...current.data,
                [STANDARD_PLUGIN_ID]: {
                    ...std,
                    materials_zip_url: url,
                    materials_zip_name: name,
                    materials_ready_at: Date.now(),
                    materials_visago_pushed_at: null,
                    materials_visago_delivery: target ? { target, status: "pending" } : null,
                },
            },
        };
    });
    if (!saved) throw new Error("订单已取消或不存在");
}

export async function deliverMaterialPackage(orderId: string, manual = false): Promise<"sent" | "pending" | "none"> {
    if (sending.has(orderId)) return "pending";
    sending.add(orderId);
    try {
        const order = await orders.findOne({ id: orderId });
        if (!order || order.cancelled_at) return "none";
        const std = materialData(order);
        const url = std.materials_zip_url;
        if (!url) return "none";
        let delivery = std.materials_visago_delivery;
        if (!delivery && manual && !std.materials_visago_pushed_at && order.external_id) {
            const pending = { target: order.external_id, status: "pending" as const };
            const saved = await orders.atomicPatch({ id: orderId }, (current) => {
                if (!current || current.cancelled_at) return null;
                const currentStd = materialData(current);
                if (currentStd.materials_zip_url !== url || currentStd.materials_visago_delivery) return null;
                return {
                    visago_materials_pending: url,
                    data: { ...current.data, [STANDARD_PLUGIN_ID]: { ...currentStd, materials_visago_delivery: pending } },
                };
            });
            if (saved) delivery = pending;
        }
        if (!delivery) return "none";
        if (delivery.status === "sent") return "sent";
        if (!manual && (delivery.next_attempt_at || 0) > Date.now()) return "pending";

        let error = "";
        try {
            const settings = getIntegration("visago");
            const base = String(settings.baseUrl || process.env.VISAGO_BASE_URL || "http://192.168.1.14:4200").replace(/\/$/, "");
            const origin = process.env.STUDIO_PUBLIC_URL || "https://studio.noworrytourism.cn";
            const response = await fetch(base + "/api/visa/order/materials-webhook", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ order_id: delivery.target, zip_url: new URL(url, origin).href, zip_name: std.materials_zip_name }),
                signal: AbortSignal.timeout(5000),
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || data?.success === false || data?.ok === false) error = "VisaGo 未确认收到材料包（HTTP " + response.status + "）";
        } catch {
            error = "VisaGo 暂时不可达";
        }
        const updated = await orders.atomicPatch({ id: orderId }, (current) => {
            if (!current || current.cancelled_at || current.visago_materials_pending !== url) return null;
            const currentStd = materialData(current);
            if (currentStd.materials_zip_url !== url || !currentStd.materials_visago_delivery) return null;
            return {
                visago_materials_pending: error ? url : null,
                data: {
                    ...current.data,
                    [STANDARD_PLUGIN_ID]: {
                        ...currentStd,
                        materials_visago_pushed_at: error ? null : Date.now(),
                        materials_visago_delivery: error
                            ? { target: delivery.target, status: "pending", error, next_attempt_at: Date.now() + 120_000 }
                            : { target: delivery.target, status: "sent" },
                    },
                },
            };
        });
        return updated && !error ? "sent" : "pending";
    } finally {
        sending.delete(orderId);
    }
}

let retrying = false;
export function startMaterialDeliveryRetry(): void {
    const run = async () => {
        if (retrying) return;
        retrying = true;
        try {
            const pending = await orders.find({ visago_materials_pending: { $gt: "" } }, { oldestFirst: true });
            const due = pending.filter((order) => {
                const std = materialData(order);
                return !order.cancelled_at && std.materials_zip_url === order.visago_materials_pending
                    && std.materials_visago_delivery?.status === "pending"
                    && (std.materials_visago_delivery.next_attempt_at || 0) <= Date.now();
            });
            await Promise.all(due.slice(0, 10).map((order) => deliverMaterialPackage(order.id)));
        } catch (error) {
            console.warn("[visago] material delivery retry failed:", error);
        } finally {
            retrying = false;
        }
    };
    void run();
    setInterval(() => void run(), 30_000);
}
