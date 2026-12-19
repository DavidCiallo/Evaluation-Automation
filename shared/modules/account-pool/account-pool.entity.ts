
export type PoolPlatform = "fv" | "tls" | "vfs" | "bls" | "es" | "other";

export const POOL_PLATFORMS: { value: PoolPlatform; label: string }[] = [
    { value: "fv", label: "FV" },
    { value: "tls", label: "TLS" },
    { value: "vfs", label: "VFS" },
    { value: "bls", label: "BLS" },
    { value: "es", label: "西班牙" },
    { value: "other", label: "其他" },
];

export function platformLabel(value: string | null | undefined): string {
    return POOL_PLATFORMS.find((p) => p.value === value)?.label || "未指定";
}

export type PlatformOutput = "fv_number" | "tls_link" | "none";

export const PLATFORM_OUTPUT: Record<PoolPlatform, PlatformOutput> = {
    fv: "fv_number",
    tls: "tls_link",
    vfs: "none",
    bls: "none",
    es: "none",
    other: "none",
};

const PLATFORMS_BY_VISA: Record<string, PoolPlatform[]> = {
    fr: ["fv", "tls"],
    schengen: ["vfs"],
    es: ["es"],
};

export function requiredPlatforms(visaType: string | null | undefined): PoolPlatform[] {
    return PLATFORMS_BY_VISA[String(visaType || "")] || ["fv"];
}

export function outputGaps(
    account: {
        platforms: PoolPlatform[];
        customer_ids: string[];
        fv_numbers: Record<string, string>;
        tls_links: string[];
    },
    customerName: (id: string) => string,
): string[] {
    const gaps: string[] = [];
    const platforms = account.platforms || [];
    if (platforms.some((p) => PLATFORM_OUTPUT[p] === "fv_number")) {
        const missing = (account.customer_ids || []).filter((id) => !String(account.fv_numbers?.[id] || "").trim());
        if (missing.length > 0) gaps.push(`缺 FV 号：${missing.map(customerName).join("、")}`);
    }
    if (platforms.some((p) => PLATFORM_OUTPUT[p] === "tls_link")) {
        const has = (account.tls_links || []).some((l) => String(l || "").trim());
        if (!has) gaps.push("缺 TLS 链接");
    }
    return gaps;
}

export function isRegistrationDone(account: {
    email: string;
    password: string;
    platforms: PoolPlatform[];
    customer_ids: string[];
    fv_numbers: Record<string, string>;
    tls_links: string[];
    actual_place?: string;
}): boolean {
    if ((account.customer_ids || []).length === 0) return false;
    // 已有实际预约时间（如 VFS 预约信已自动归单）时，说明账号必然已完成注册，不再因未填共享密码卡在注册填表
    if (String(account.actual_place || "").trim()) return true;
    if (!String(account.email || "").trim()) return false;
    if (!String(account.password || "").trim()) return false;
    return outputGaps(account, () => "").length === 0;
}

export interface PoolVoucher {
    file_id: string;
    filename: string;
    storage_name: string;
    content_type: string;
    upload_time: number;
}

export type VisaProgressStatus =
    | "pending"
    | "transferred_to_embassy"
    | "returned_to_center"
    | "awaiting_delivery"
    | "completed";

export const VISA_PROGRESS_STEPS: { value: VisaProgressStatus; label: string; short: string; description: string }[] = [
    { value: "pending", label: "待递签", short: "待递签", description: "预约已确认，等待递签或移交使馆通知" },
    { value: "transferred_to_embassy", label: "移交大使馆", short: "移交使馆", description: "申请已转交使领馆审理" },
    { value: "returned_to_center", label: "返回 TLS 中", short: "返回中心", description: "护照已从使馆退回签证中心，等待出件或自取通知" },
    { value: "awaiting_delivery", label: "等待邮寄/自取", short: "待邮寄/自取", description: "签证中心已通知可自取或已交快递寄出" },
    { value: "completed", label: "已取回", short: "已取回", description: "护照已签收或客户已取回" },
];

export function visaProgressLabel(value: string | null | undefined): string {
    return VISA_PROGRESS_STEPS.find((s) => s.value === value)?.label || "待递签";
}

export function visaProgressRank(value: string | null | undefined): number {
    const idx = VISA_PROGRESS_STEPS.findIndex((s) => s.value === value);
    return idx < 0 ? 0 : idx;
}

export function isVisaStatusReady(value: string | null | undefined): boolean {
    return visaProgressRank(value) >= visaProgressRank("awaiting_delivery");
}

export interface VisaStatusEvent {
    id: string;
    status: VisaProgressStatus;
    time: number;
    source: "email" | "manual";
    email_id?: string | null;
    email_from?: string | null;
    email_subject?: string | null;
    summary?: string | null;
    courier?: string | null;
    tracking_no?: string | null;
    matched_by?: "rule" | "llm" | "manual";
}

export interface VisaStatusAlert {
    message: string;
    email_id?: string | null;
    email_subject?: string | null;
    time: number;
}

export interface PoolAccountEntity {
    id: string;    create_time: number;
    update_time: number | null;
    delete_time: number | null;
    order_id: string;
    seq: number;
    label: string;
    email: string;
    mailbox_id: string | null;
    mailbox_labels: string[];
    grant_end_time: number | null;
    password: string;
    customer_ids: string[];
    platforms: PoolPlatform[];
    departure?: string;
    destination?: string;
    /** 归档/停用标记（如转签后旧国账号、并行刷位未采用的备选国账号），不参与阶段校验 */
    archived?: boolean;
    archived_reason?: string | null;
    fv_numbers: Record<string, string>;
    tls_links: string[];
    expected_place: string;
    actual_place: string;
    vouchers: PoolVoucher[];
    /** 预约位置的凭证，和注册办签的 vouchers 分开 */
    appointment_vouchers: PoolVoucher[];
    /** 签证审理进度 */
    visa_status?: VisaProgressStatus;
    visago_status_pending?: string | null;
    visago_appointment_pending?: string | null;
    visa_status_time?: number | null;
    visa_courier?: string;
    visa_tracking_no?: string;
    visa_alert?: VisaStatusAlert | null;
    visa_events?: VisaStatusEvent[];
    visa_checked_email_ids?: string[];
    visa_last_mail_sync?: number | null;
    remark: string | null;
    error: string | null;
    task_id: string | null;
    registered_time: number | null;
    version: number;
}

export interface PoolAccountDTO {
    id: string;
    order_id: string;
    seq: number;
    label: string;
    platforms: PoolPlatform[];
    platforms_label: string;
    departure?: string;
    destination?: string;
    archived?: boolean;
    archived_reason?: string | null;
    email: string;
    mailbox_id: string | null;
    mailbox_labels: string[];
    grant_end_time: number | null;
    has_password: boolean;
    password?: string;
    customer_ids: string[];
    fv_numbers: Record<string, string>;
    tls_links: string[];
    expected_place: string;
    actual_place: string;
    vouchers: PoolVoucher[];
    appointment_vouchers: PoolVoucher[];
    visa_status: VisaProgressStatus;
    visa_status_label: string;
    visa_status_time: number | null;
    visa_courier: string;
    visa_tracking_no: string;
    visa_alert: VisaStatusAlert | null;
    visa_events: VisaStatusEvent[];
    visa_last_mail_sync: number | null;
    outputs_ready: boolean;
    outputs_missing: string[];
    remark: string | null;
    error: string | null;
    task_id: string | null;
    registered_time: number | null;
    version: number;
    create_time: number;
}

export function toPoolAccountDTO(e: PoolAccountEntity, withSecret = false, customerName?: (id: string) => string): PoolAccountDTO {
    const platforms = e.platforms || [];
    const own = {
        platforms,
        customer_ids: e.customer_ids || [],
        fv_numbers: e.fv_numbers || {},
        tls_links: e.tls_links || [],
    };
    const gaps = outputGaps(own, customerName || ((id) => id));
    const visaStatus: VisaProgressStatus = e.visa_status || "pending";
    const dto: PoolAccountDTO = {
        id: e.id,
        order_id: e.order_id,
        seq: e.seq,
        label: e.label || "",
        platforms,
        platforms_label: platforms.map((p) => platformLabel(p)).join(" + "),
        departure: e.departure || "",
        destination: e.destination || "",
        archived: !!e.archived,
        archived_reason: e.archived_reason ?? null,
        email: e.email || "",
        mailbox_id: e.mailbox_id ?? null,
        mailbox_labels: e.mailbox_labels || [],
        grant_end_time: e.grant_end_time ?? null,
        has_password: !!e.password,
        customer_ids: e.customer_ids || [],
        fv_numbers: e.fv_numbers || {},
        tls_links: e.tls_links || [],
        expected_place: e.expected_place || "",
        actual_place: e.actual_place || "",
        vouchers: (e.vouchers || []).map((v) => ({ ...v })),
        appointment_vouchers: (e.appointment_vouchers || []).map((v) => ({ ...v })),
        visa_status: visaStatus,
        visa_status_label: visaProgressLabel(visaStatus),
        visa_status_time: e.visa_status_time ?? null,
        visa_courier: e.visa_courier || "",
        visa_tracking_no: e.visa_tracking_no || "",
        visa_alert: e.visa_alert ? { ...e.visa_alert } : null,
        visa_events: (e.visa_events || []).map((ev) => ({ ...ev })),
        visa_last_mail_sync: e.visa_last_mail_sync ?? null,
        outputs_ready: gaps.length === 0,
        outputs_missing: gaps,
        remark: e.remark ?? null,
        error: e.error ?? null,
        task_id: e.task_id ?? null,
        registered_time: e.registered_time ?? null,
        version: e.version,
        create_time: e.create_time,
    };
    if (withSecret) dto.password = e.password || "";
    return dto;
}

export interface ApplicantPayload {
    name: string;
    gender: string | null;
    dob: string | null;
    passport_no: string | null;
    passport_expiry: string | null;
    phone: string | null;
    email: string | null;
    visa_country: string | null;
    visa_type: string | null;
    customer_id: string;
}

export interface AccountFillPlan {
    account_id: string;
    platforms: PoolPlatform[];
    email: string;
    password: string;
    applicants: ApplicantPayload[];
}
