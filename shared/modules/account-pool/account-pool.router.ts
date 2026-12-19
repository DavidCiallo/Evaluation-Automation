import {
    AccountPoolAssignResponse,
    AccountPoolListResponse,
    AccountPoolPlanResponse,
    AccountPoolRemoveResponse,
    AccountPoolSyncVisaStatusResponse,
    AccountPoolUpsertResponse,
} from "./account-pool.interface";
import type { PoolPlatform, VisaProgressStatus } from "./account-pool.entity";

export const accountPoolRoutes = {
    base: "/api",
    prefix: "/account-pool",
    list: {
        path: "/list",
        request: {} as { order_id: string; with_secret?: boolean; auth?: string },
        response: {} as AccountPoolListResponse,
    },
    plan: {
        path: "/plan",
        request: {} as { order_id: string; platform?: PoolPlatform; add_another?: boolean; auth?: string },
        response: {} as AccountPoolPlanResponse,
    },
    upsert: {
        path: "/upsert",
        request: {} as {
            id: string;
            email?: string;
            password?: string;
            label?: string;
            platforms?: PoolPlatform[];
            fv_numbers?: Record<string, string>;
            /** TLS 链接，账号级 */
            tls_links?: string[];
            expected_place?: string;
            actual_place?: string;
            visa_status?: VisaProgressStatus;
            visa_courier?: string;
            visa_tracking_no?: string;
            clear_visa_alert?: boolean;
            remark?: string;
            auth?: string;
        },
        response: {} as AccountPoolUpsertResponse,
    },
    assign: {
        path: "/assign",
        request: {} as { order_id: string; account_id: string; customer_ids: string[]; auth?: string },
        response: {} as AccountPoolAssignResponse,
    },
    remove: {
        path: "/remove",
        request: {} as { id: string; auth?: string },
        response: {} as AccountPoolRemoveResponse,
    },
    syncVisaStatus: {
        path: "/sync-visa-status",
        request: {} as { order_id?: string; limit?: number; auth?: string },
        response: {} as AccountPoolSyncVisaStatusResponse,
    },
} as const;
