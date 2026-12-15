import type { OrderPluginManifest } from "../plugin";
import type { IntentDraftData } from "../../intent/intent.interface";
import type { OrderStageId, StageWaiver } from "../stage";

export const STANDARD_PLUGIN_ID = "standard";

export const ORDER_TYPE_OPTIONS = ["旅游", "商务", "留学", "探亲", "工作", "其他"];

export const CURRENCY_OPTIONS = ["CNY", "USD", "GBP", "EUR", "JPY", "KRW", "AUD", "CAD"];

export const DEPARTURE_GROUPS: Record<string, string[]> = {
    中国: ["北京", "上海", "广州", "深圳", "成都", "杭州", "南京", "武汉", "西安", "重庆", "昆明", "长沙", "福州", "厦门", "青岛", "大连", "哈尔滨", "济南", "沈阳"],
    英国: ["伦敦", "曼彻斯特", "爱丁堡", "伯明翰"],
    美国: ["纽约", "洛杉矶", "旧金山", "芝加哥", "华盛顿", "休斯顿", "西雅图", "波士顿", "亚特兰大", "达拉斯", "迈阿密"],
};

export const DESTINATION_GROUPS: Record<string, string[]> = {
    亚洲: ["韩国", "日本", "菲律宾", "印度尼西亚", "中国台湾", "越南", "柬埔寨", "印度", "斯里兰卡", "尼泊尔", "马尔代夫"],
    西亚: ["阿联酋", "土耳其", "沙特", "卡塔尔", "以色列", "约旦"],
    欧洲: ["英国", "法国", "德国", "意大利", "西班牙", "荷兰", "瑞士", "奥地利", "希腊", "匈牙利", "捷克", "波兰", "葡萄牙", "比利时", "瑞典", "丹麦", "挪威", "芬兰", "冰岛", "俄罗斯"],
    美洲: ["美国", "加拿大", "墨西哥", "巴西", "阿根廷", "古巴"],
    非洲: ["埃及", "南非", "肯尼亚", "摩洛哥", "坦桑尼亚", "毛里求斯", "塞舌尔"],
    大洋洲: ["澳大利亚", "新西兰", "斐济"],
};

export function getDepartureCities(group: string | null): string[] {
    if (!group) return DEPARTURE_GROUPS["中国"];
    return DEPARTURE_GROUPS[group] || DEPARTURE_GROUPS["中国"];
}


export interface OrderCustomerInfo {
    id: string;
    customer_id?: string | null;
    name: string;
    visa_type: string | null;
    departure: string | null;
    destination: string | null;
}

export interface OrderInfoDraft {
    order_name: string | null;
    price: number | null;
    currency: string | null;
    customers: OrderCustomerInfo[];
    raw?: IntentDraftData | null;
}

export interface OrderInfoConfirmed {
    order_name: string;
    price: number | null;
    currency: string | null;
    customers: OrderCustomerInfo[];
}

export function effectiveCustomers(order: { data?: Record<string, any> }): OrderCustomerInfo[] {
    const std = (order?.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData;
    return std.draft?.customers || std.confirmed?.customers || [];
}


export interface FormAssignment {
    id: string;
    form_name: string;
    form_url: string | null;
    customer_id: string;
    status: "pending" | "sent" | "completed";
    provider?: "survey" | "mike";
    item_id?: string;
    code?: string;
    field_id?: string;
    completed_time?: number;
    bound_time?: number;
    matched_name?: string | null;
    extraction?: {
        /** 从表单提取出的签证必备字段 */
        fields: Record<string, string>;
        filled_count: number;
        min_items: number;
        /** 缺失的必备字段标签 */
        missing: string[];
        checked_time: number;
        error: string | null;
        /** 人工补全过，重新识别会覆盖掉这个标记 */
        overridden?: boolean;
        /** 人工改动前的自动识别值，按字段记录，用于界面显示差异 */
        original_fields?: Record<string, string>;
        /** 必备项之外的人工修改，按表单原始字段名 */
        field_overrides?: Record<string, { from: string; to: string }>;
    };
}

export const MOCK_FORMS: string[] = [];

export type OrderMaterialStatus = "pending" | "preparing" | "ready";

export interface OrderMaterialItem {
    id: string;
    name: string;
    status: OrderMaterialStatus;
    file_url?: string;
    file_name?: string;
    note?: string;
    updated_at?: number;
}

export interface StandardPluginData {
    draft?: OrderInfoDraft | null;
    confirmed?: OrderInfoConfirmed | null;
    forms?: FormAssignment[];
    stageWaivers?: Partial<Record<OrderStageId, StageWaiver>>;
    /** 每个阶段的自由备注：给客服看，也作为 AI 生成的上下文 */
    stageNotes?: Partial<Record<OrderStageId, string>>;
    /** 按客户 ID 存储的材料清单 */
    materials_by_customer?: Record<string, OrderMaterialItem[]>;
    /** 打包后的材料压缩包下载链接 */
    materials_zip_url?: string;
    materials_zip_name?: string;
    materials_ready_at?: number;
}

export const standardManifest: OrderPluginManifest = {
    id: STANDARD_PLUGIN_ID,
    name: "标准订单",
    version: "2.0.0",
    defaultEnabled: true,
    fields: [],
};
