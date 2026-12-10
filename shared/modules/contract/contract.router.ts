import type {
    ContractEntryView,
    ContractListItem,
    ContractSignerEntity,
} from "./contract.entity";

export const contractRoutes = {
    base: "/api",
    prefix: "/contract",
    list: {
        path: "/list",
        request: {} as { page?: number; status?: string; search?: string; auth?: string },
        response: {} as { success: boolean; data?: { list: ContractListItem[]; total: number }; message?: string },
    },
    query: {
        path: "/query",
        request: {} as { page?: number; status?: string; search?: string; auth?: string },
        response: {} as { success: boolean; data?: { list: ContractListItem[]; total: number }; message?: string },
    },
    detail: {
        path: "/detail",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: ContractEntryView & { creator: string }; message?: string },
    },
    create: {
        path: "/create",
        request: {} as {
            title: string;
            content: string;
            deadline: number;
            previous_id?: string;
            external_names: string[];
            internal_ids?: string[];
            external_min?: number;
            internal_min?: number;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { id: string; url: string }; message?: string },
    },
    quick: {
        path: "/quick",
        request: {} as {
            title: string;
            content: string;
            deadline: number;
            previous_id?: string;
            external_names: string[];
            internal_ids?: string[];
            external_min?: number;
            internal_min?: number;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { id: string; url: string }; message?: string },
    },
    del: {
        path: "/del",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: Record<string, never>; message?: string },
    },
    signers: {
        path: "/signers",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { list: ContractSignerEntity[] }; message?: string },
    },
    /** 公开接口：打开签署链接读取确认单 */
    entry: {
        path: "/entry",
        request: {} as { id: string },
        response: {} as { success: boolean; data?: ContractEntryView; message?: string },
    },
    /** 公开接口：客户在签署页提交确认/异议 */
    sign: {
        path: "/sign",
        request: {} as { id: string; name: string; result: "ok" | "wrong"; reason?: string; secret?: string },
        response: {} as { success: boolean; data?: { status: string }; message?: string },
    },
} as const;
