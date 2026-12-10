import { CustomerDTO } from "../customer/customer.entity";

export interface MailboxInfo {
    id: string;
    address: string;
    name: string;
    type: string;
    status: string;
    provider: string;
    forward_enabled: boolean;
    last_sync_time: number | null;
    domain?: string;
    local_part?: string;
    imap_host?: string;
    imap_port?: number;
    imap_tls?: number;
    sync_interval?: number;
    sync_error?: string;
    note?: string;
    labels?: string[];
    has_credential?: boolean;
}

export interface EmailProviderPresetDTO {
    key: string;
    label: string;
    host: string;
    port: number;
    tls: boolean;
}

export interface MailboxGrantDTO {
    id: string;
    mailbox_id: string;
    address: string;
    start_time: number;
    end_time: number;
    note: string;
    can_send?: number | boolean;
    create_time?: number;
    delete_time?: number | null;
}

export interface EmailStrategyDTO {
    id: string;
    name: string;
    from_pattern: string;
    to_pattern: string;
    subject_pattern: string;
    forward_to: string;
    action: string;
    webhook_url: string;
    archive_after_hours?: number;
    enabled: number;
    account_id?: string;
    scope?: string;
    grant_id?: string;
}

export interface EmailSafetyDTO {
    id: string;
    type: string;
    value: string;
    note: string;
    action?: string;
    match_field?: string;
    match_mode?: string;
    priority?: number;
    enabled?: boolean;
    scope?: string;
}

export interface EmailLinkEntity {
    id: string;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
    email_id: string;
    customer_id: string;
    account_id: string;
    from: string;
    subject: string;
    time: number;
    attachment_count: number;
}

export class EmailDTO {
    public id: string;
    public account_id: string;
    public from: string;
    public to: string;
    public subject: string;
    public time: number;
    public has_attachments: boolean;
    public attachment_count: number;
    public blocked: boolean;
    public blocked_by?: string;
    public codes?: string[];

    constructor(origin: Partial<EmailDTO> & { id: string }) {
        this.id = origin.id;
        this.account_id = origin.account_id || "";
        this.from = origin.from || "";
        this.to = origin.to || "";
        this.subject = origin.subject || "";
        this.time = origin.time || 0;
        this.has_attachments = !!origin.has_attachments;
        this.attachment_count = origin.attachment_count || 0;
        this.blocked = !!origin.blocked;
        this.blocked_by = origin.blocked_by || "";
        this.codes = Array.isArray(origin.codes) ? origin.codes : [];
    }
}

export class EmailDetailDTO extends EmailDTO {
    public text: string;
    public html: string;
    public codes: string[];
    public attachments: Array<{ name?: string; filename?: string; index?: number; size?: number }> | null;

    constructor(origin: Partial<EmailDetailDTO> & { id: string }) {
        super(origin);
        this.text = origin.text || "";
        this.html = origin.html || "";
        this.codes = origin.codes || [];
        this.attachments = origin.attachments || null;
    }
}

export interface EmailLinkDTO {
    id: string;
    email_id: string;
    customer_id: string;
    customer_name?: string;
    from: string;
    subject: string;
    time: number;
    attachment_count: number;
}

export interface EmailCustomerBrief {
    customer: CustomerDTO;
    links: EmailLinkDTO[];
}
