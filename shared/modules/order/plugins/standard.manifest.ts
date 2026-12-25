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

/** 统一以客户姓名作为订单显示名称（取消冗余的订单标题） */
export function orderDisplayTitle(order: {
    data?: Record<string, any>;
    customer_name?: string | null;
    customer_remark?: string | null;
    order_name?: string | null;
}): string {
    const names = effectiveCustomers(order)
        .map((c) => String(c.name || "").trim())
        .filter(Boolean);
    if (names.length > 0) return names.join("、");
    return String(order.customer_name || order.customer_remark || order.order_name || "未命名订单").trim();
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

export type MaterialClassificationMethod = "filename" | "pdf_rule" | "pdf_llm" | "vision" | "fallback" | "manual";

export const MATERIAL_CATEGORIES = [
    "护照首页",
    "证件照",
    "签证申请表/预约单",
    "机票预订单",
    "酒店预订单",
    "行程单",
    "在职/在读证明",
    "社保证明",
    "完税证明",
    "营业执照",
    "银行流水",
    "旅行保险",
    "邀请函",
    "身份/亲属证明",
    "解释信/同意函",
    "其他材料",
] as const;

export type MaterialReviewStatus = "pending_review" | "approved" | "rejected";

export interface OrderMaterialItem {
    id: string;
    name: string;
    status: OrderMaterialStatus;
    /** 通用材料（换国保留）vs 国家专属材料（换国提示更新） */
    scope?: "common" | "country";
    /** 国家专属材料当前对应的国家名，如 法国 / 西班牙 */
    country?: string;
    needs_replacement?: boolean;
    file_url?: string;
    file_name?: string;
    note?: string;
    updated_at?: number;
    classified_by?: MaterialClassificationMethod;
    /** AI 内容质检发现的问题（非空时前端显示黄色感叹号提醒） */
    review_warning?: string | null;
    /** 人工复审状态：pending_review 待复审 / approved 已通过 / rejected 已驳回 */
    review_status?: MaterialReviewStatus;
    reviewed_at?: number;
    review_note?: string;
}

export const DEFAULT_MATERIAL_TEMPLATES: Record<string, Array<{ name: string; scope: "common" | "country" }>> = {
    旅游: [
        { name: "护照首页", scope: "common" },
        { name: "签证申请表/预约单", scope: "country" },
        { name: "机票预订单", scope: "country" },
        { name: "酒店预订单", scope: "country" },
        { name: "行程单", scope: "country" },
        { name: "在职/在读证明", scope: "common" },
        { name: "银行流水", scope: "common" },
        { name: "旅行保险", scope: "common" },
    ],
    商务: [
        { name: "护照首页", scope: "common" },
        { name: "签证申请表/预约单", scope: "country" },
        { name: "机票预订单", scope: "country" },
        { name: "酒店预订单", scope: "country" },
        { name: "商务邀请函", scope: "country" },
        { name: "在职及派遣证明", scope: "common" },
        { name: "银行流水", scope: "common" },
        { name: "旅行保险", scope: "common" },
    ],
    探亲: [
        { name: "护照首页", scope: "common" },
        { name: "签证申请表/预约单", scope: "country" },
        { name: "机票预订单", scope: "country" },
        { name: "邀请函及邀请人证件", scope: "country" },
        { name: "亲属关系证明", scope: "common" },
        { name: "在职/在读证明", scope: "common" },
        { name: "银行流水", scope: "common" },
        { name: "旅行保险", scope: "common" },
    ],
    留学: [
        { name: "护照首页", scope: "common" },
        { name: "签证申请表/预约单", scope: "country" },
        { name: "录取通知书/CAS/I-20", scope: "country" },
        { name: "资金证明", scope: "common" },
        { name: "学历/成绩单", scope: "common" },
        { name: "体检/肺结核证明", scope: "common" },
    ],
    工作: [
        { name: "护照首页", scope: "common" },
        { name: "签证申请表/预约单", scope: "country" },
        { name: "工作许可/担保证明", scope: "country" },
        { name: "劳动合同", scope: "common" },
        { name: "学历/无犯罪证明", scope: "common" },
        { name: "资金证明", scope: "common" },
    ],
};

export function buildDefaultMaterialItems(
    visaType: string | null | undefined,
    country?: string,
): OrderMaterialItem[] {
    const vt = String(visaType || "").trim();
    const tpl = DEFAULT_MATERIAL_TEMPLATES[vt] || DEFAULT_MATERIAL_TEMPLATES["旅游"];
    const now = Date.now();
    const rand = Math.random().toString(36).slice(2, 6);
    const trimmedCountry = country ? String(country).trim() : "";
    return tpl.map((entry, idx) => ({
        id: `mat_${idx}_${now.toString(36)}_${rand}`,
        name: entry.name,
        status: "pending" as OrderMaterialStatus,
        scope: entry.scope,
        ...(entry.scope === "country" && trimmedCountry ? { country: trimmedCountry } : {}),
        updated_at: now,
    }));
}

export type CountryTrackStatus = "primary" | "parallel" | "committed" | "archived";

export interface CountryTrack {
    id: string;
    country: string;
    visa_type: string;
    platforms: string[];
    status: CountryTrackStatus;
    created_time: number;
    updated_time?: number;
    note?: string;
}

export interface StandardPluginData {
    draft?: OrderInfoDraft | null;
    confirmed?: OrderInfoConfirmed | null;
    forms?: FormAssignment[];
    /** 多国并行刷位 / 转签轨道 */
    country_tracks?: CountryTrack[];
    stageWaivers?: Partial<Record<OrderStageId, StageWaiver>>;
    /** 每个阶段的自由备注：给客服看，也作为 AI 生成的上下文 */
    stageNotes?: Partial<Record<OrderStageId, string>>;
    /** 按客户 ID 存储的材料清单 */
    materials_by_customer?: Record<string, OrderMaterialItem[]>;
    /** 打包后的材料压缩包下载链接 */
    materials_zip_url?: string;
    materials_visago_delivery?: {
        target: string;
        status: "pending" | "sent";
        error?: string;
        next_attempt_at?: number;
    } | null;
    materials_zip_name?: string;
    materials_ready_at?: number;
    materials_visago_pushed_at?: number | null;
}

export const standardManifest: OrderPluginManifest = {
    id: STANDARD_PLUGIN_ID,
    name: "标准订单",
    version: "2.0.0",
    defaultEnabled: true,
    fields: [],
};
