import { getIntegration, getIntegrationRevision } from "./integration-settings";

interface EmailConfig {
    baseUrl: string;
    email: string;
    password: string;
}

export interface EmailListItem {
    id: string;
    account_id: string;
    from: string;
    to: string;
    subject: string;
    time: number;
    has_attachments: boolean;
    attachment_count: number;
    blocked: boolean;
    blocked_by: string;
    source: string;
    codes: string[];
}

export interface EmailDetail extends EmailListItem {
    text: string;
    html: string;
    codes: string[];
    attachments: Array<{ name?: string; filename?: string; index?: number; size?: number }> | null;
    create_time: number;
}

export interface MailboxInfo {
    id: string;
    address: string;
    name: string;
    type: string;
    status: string;
    provider: string;
    forward_enabled: boolean;
    last_sync_time: number | null;
    labels: string[];
    domain: string;
    local_part?: string;
    imap_host?: string;
    imap_port?: number;
    imap_tls?: number;
    sync_interval?: number;
    sync_error?: string;
    note?: string;
    has_credential?: boolean;
}

function mapMailbox(x: any): MailboxInfo {
    return {
        id: String(x?.id || ""),
        address: String(x?.address || ""),
        name: String(x?.name || ""),
        type: String(x?.type || ""),
        status: String(x?.status || ""),
        provider: String(x?.provider || ""),
        forward_enabled: !!x?.forward_enabled,
        last_sync_time: x?.last_sync_time != null ? Number(x.last_sync_time) : null,
        labels: Array.isArray(x?.labels) ? x.labels.map((l: any) => String(l)) : [],
        domain: String(x?.domain || ""),
        local_part: x?.local_part ? String(x.local_part) : undefined,
        imap_host: x?.imap_host ? String(x.imap_host) : undefined,
        imap_port: x?.imap_port != null ? Number(x.imap_port) : undefined,
        imap_tls: x?.imap_tls != null ? Number(x.imap_tls) : undefined,
        sync_interval: x?.sync_interval != null ? Number(x.sync_interval) : undefined,
        sync_error: x?.sync_error ? String(x.sync_error) : "",
        note: x?.note ? String(x.note) : "",
        has_credential: !!x?.has_credential,
    };
}

class EmailClient {
    private config: EmailConfig | null = null;
    private configRevision = -1;
    private cachedToken: string | null = null;
    private tokenExpiry: number = 0;

    private ensureConfig(): EmailConfig {
        const rev = getIntegrationRevision();
        if (this.config && this.configRevision === rev) return this.config;
        const p = getIntegration("email");
        if (!p.enabled) throw new Error("NW 邮箱已在系统配置中停用");
        if (!p.baseUrl || !p.account || !p.secret) {
            throw new Error("NW 邮箱未配置完整（服务地址/登录邮箱/登录密码），请在系统配置中补全");
        }
        if (this.config && this.config.baseUrl !== p.baseUrl) {
            this.cachedToken = null;
            this.tokenExpiry = 0;
        }
        this.config = { baseUrl: p.baseUrl, email: p.account, password: p.secret };
        this.configRevision = rev;
        return this.config;
    }

    isConfigured(): boolean {
        try {
            this.ensureConfig();
            return true;
        } catch {
            return false;
        }
    }

    private async login(): Promise<string> {
        if (this.cachedToken && Date.now() < this.tokenExpiry) return this.cachedToken;
        const cfg = this.ensureConfig();
        const res = await fetch(`${cfg.baseUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identify: { email: cfg.email, password: cfg.password } }),
        });
        const json = await res.json() as any;
        if (!json.success || !json.data?.token) throw new Error(json.message || "Email system login failed");
        this.cachedToken = json.data.token;
        this.tokenExpiry = Date.now() + 24 * 60 * 60 * 1000;
        return this.cachedToken!;
    }

    private async post<T = any>(path: string, body: Record<string, any> = {}, timeoutMs = 20000): Promise<T> {
        const cfg = this.ensureConfig();
        const token = await this.login();
        const res = await fetch(`${cfg.baseUrl}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
        });
        const json = await res.json() as any;
        if (!json.success) throw new Error(json.message || `Email API error: ${path}`);
        return (json.data ?? json) as T;
    }

    getBaseUrl(): string {
        try {
            return this.ensureConfig().baseUrl.replace(/\/+$/, "");
        } catch {
            return "";
        }
    }

    async listAccounts(): Promise<string[]> {
        const d = await this.post<any>("/api/email/list", { limit: 1, offset: 0 });
        return d?.accounts || [];
    }

    async listEmails(opts?: {
        account?: string;
        to?: string;
        keyword?: string;
        blocked?: boolean;
        has_code?: boolean;
        has_links?: boolean;
        has_attachments?: boolean;
        page?: number;
        limit?: number;
    }): Promise<{ list: EmailListItem[]; total: number; accounts: string[] }> {
        const limit = Math.min(Math.max(Number(opts?.limit || 30), 1), 200);
        const page = Math.max(Number(opts?.page || 1), 1);
        const body: Record<string, any> = { limit, offset: (page - 1) * limit };
        if (opts?.account) body.account_id = opts.account;
        if (opts?.to) body.to = opts.to;
        if (opts?.keyword) body.q = opts.keyword;
        if (opts?.blocked !== undefined) body.blocked = opts.blocked;
        if (opts?.has_code) body.has_code = true;
        if (opts?.has_links) body.has_links = true;
        if (opts?.has_attachments) body.has_attachments = true;
        const d = await this.post<any>("/api/email/list", body);
        const list: EmailListItem[] = (d?.list || []).map((x: any) => ({
            id: String(x.id),
            account_id: String(x.account_id || ""),
            from: String(x.from || ""),
            to: String(x.to || ""),
            subject: String(x.subject || ""),
            time: Number(x.time || 0),
            has_attachments: x.has_attachments === true || x.has_attachments === "True" || x.has_attachments === "true" || x.has_attachments === 1,
            attachment_count: Number(x.attachment_count || 0),
            blocked: Number(x.blocked || 0) === 1 || x.blocked === true,
            blocked_by: String(x.blocked_by || ""),
            source: String(x.source || ""),
            codes: Array.isArray(x.codes) ? x.codes.map(String) : [],
        }));
        return { list, total: Number(d?.total || 0), accounts: d?.accounts || [] };
    }

    async getEmailDetail(id: string): Promise<EmailDetail | null> {
        const d = await this.post<any>("/api/email/detail", { id });
        if (!d || !d.id) return null;
        return {
            id: String(d.id),
            account_id: String(d.account_id || ""),
            from: String(d.from || ""),
            to: String(d.to || ""),
            subject: String(d.subject || ""),
            time: Number(d.time || 0),
            has_attachments: false,
            attachment_count: Array.isArray(d.attachments) ? d.attachments.length : 0,
            blocked: Number(d.blocked || 0) === 1,
            blocked_by: String(d.blocked_by || ""),
            source: String(d.source || ""),
            text: String(d.text || ""),
            html: String(d.html || ""),
            codes: Array.isArray(d.codes) ? d.codes : [],
            attachments: Array.isArray(d.attachments) ? d.attachments : null,
            create_time: Number(d.create_time || 0),
        };
    }

    async sendEmail(input: { from: string; to: string; subject: string; html: string; attachments?: Array<{ filename: string; content: string }> }): Promise<{ status: string }> {
        const payload: Record<string, any> = { from: input.from, to: input.to, subject: input.subject, html: input.html };
        if (input.attachments && input.attachments.length > 0) payload.attachments = input.attachments;
        const d = await this.post<any>("/api/email/send", { email: payload }, 30000);
        return { status: String(d?.status || d?.data?.status || "sent") };
    }

    async downloadAttachment(id: string, index: number): Promise<{ buffer: Buffer; contentType: string; filename: string }> {
        const cfg = this.ensureConfig();
        const token = await this.login();
        const res = await fetch(`${cfg.baseUrl}/api/email/attachment`, {
            method: "POST",
            headers: { "Content-Type": "application/json", token },
            body: JSON.stringify({ id, index }),
            signal: AbortSignal.timeout(30000),
        });
        if (!res.ok) throw new Error(`attachment download failed (HTTP ${res.status})`);
        const disposition = res.headers.get("content-disposition") || "";
        const fnMatch = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
        return {
            buffer: Buffer.from(await res.arrayBuffer()),
            contentType: res.headers.get("content-type") || "application/octet-stream",
            filename: fnMatch ? decodeURIComponent(fnMatch[1]) : `attachment_${index}`,
        };
    }

    async listMailboxesDetailed(type?: string): Promise<{ list: MailboxInfo[]; domains: string[]; labels: string[] }> {
        const d = await this.post<any>("/api/mailbox/list", type ? { type } : {});
        return {
            list: (d?.list || []).map(mapMailbox),
            domains: Array.isArray(d?.domains) ? d.domains.map(String) : [],
            labels: Array.isArray(d?.labels) ? d.labels.map(String) : [],
        };
    }

    async listMailboxes(): Promise<MailboxInfo[]> {
        const { list } = await this.listMailboxesDetailed();
        return list;
    }

    async saveMailbox(input: { id?: string; mailbox: Record<string, any> }): Promise<MailboxInfo> {
        const payload: Record<string, any> = { mailbox: input.mailbox };
        if (input.id) payload.id = input.id;
        const d = await this.post<any>("/api/mailbox/save", payload);
        return mapMailbox(d);
    }

    async deleteMailbox(id: string): Promise<void> {
        await this.post<any>("/api/mailbox/delete", { id });
    }

    async syncMailbox(id: string): Promise<{ imported: number; scanned: number }> {
        const d = await this.post<any>("/api/mailbox/sync", { id }, 60000);
        return { imported: Number(d?.imported || 0), scanned: Number(d?.scanned || 0) };
    }

    async addMailboxLabel(id: string, label: string): Promise<MailboxInfo> {
        const d = await this.post<any>("/api/mailbox/label-save", { id, label });
        return mapMailbox(d);
    }

    async removeMailboxLabel(id: string, label: string): Promise<MailboxInfo> {
        const d = await this.post<any>("/api/mailbox/label-remove", { id, label });
        return mapMailbox(d);
    }

    async listProviders(): Promise<Array<{ key: string; label: string; host: string; port: number; tls: boolean }>> {
        const d = await this.post<any>("/api/mailbox/providers", {});
        return Array.isArray(d?.presets) ? d.presets : [];
    }

    async revokeGrant(id: string): Promise<void> {
        await this.post<any>("/api/mailbox/grant-revoke", { id });
    }

    async listStrategies(): Promise<any[]> {
        const d = await this.post<any>("/api/strategy/list", {});
        return Array.isArray(d?.list) ? d.list : [];
    }

    async saveStrategy(strategy: Record<string, any>): Promise<void> {
        await this.post<any>("/api/strategy/save", { strategy });
    }

    async deleteStrategy(id: string): Promise<void> {
        await this.post<any>("/api/strategy/delete", { id });
    }

    async listSafety(type?: string): Promise<any[]> {
        const d = await this.post<any>("/api/safety/list", type ? { type } : {});
        return Array.isArray(d?.list) ? d.list : [];
    }

    async saveSafety(entry: Record<string, any>): Promise<void> {
        await this.post<any>("/api/safety/save", { entry });
    }

    async deleteSafety(id: string): Promise<void> {
        await this.post<any>("/api/safety/delete", { id });
    }

    async deleteEmail(id: string): Promise<void> {
        await this.post<any>("/api/email/delete", { id });
    }

    async scanEmails(): Promise<{ scanned: number; imported: number }> {
        const d = await this.post<any>("/api/email/scan", {}, 60000);
        return { scanned: Number(d?.scanned || 0), imported: Number(d?.imported || 0) };
    }

    async pickFreeMailbox(domains?: string | string[]): Promise<MailboxInfo | null> {
        const boxes = await this.listMailboxes();
        const grants = await this.listGrants();
        const now = Date.now();
        const busy = new Set(
            grants
                .filter((g: any) => !g.delete_time && Number(g.end_time) > now)
                .map((g: any) => String(g.mailbox_id)),
        );
        const allFree = boxes.filter(
            (b) => (!b.status || b.status === "active") && b.labels.length === 0 && !busy.has(b.id),
        );
        if (allFree.length === 0) return null;

        const preferred = Array.isArray(domains)
            ? domains.map((d) => d.toLowerCase())
            : domains
              ? [domains.toLowerCase()]
              : [];

        for (const domain of preferred) {
            const matched = allFree.filter((b) => b.domain.toLowerCase() === domain);
            if (matched.length > 0) return matched[Math.floor(Math.random() * matched.length)];
        }
        return allFree[Math.floor(Math.random() * allFree.length)];
    }

    async listGrants(): Promise<any[]> {
        const d = await this.post<any>("/api/mailbox/grant-list", {});
        return d?.list || [];
    }

    async createGrant(input: { mailbox_id: string; days: number; note?: string; can_send?: boolean }): Promise<{ token: string; grant: any }> {
        const d = await this.post<any>("/api/mailbox/grant-create", {
            mailbox_id: input.mailbox_id,
            days: input.days,
            note: input.note || "",
            can_send: input.can_send === true,
        });
        return { token: String(d?.token || ""), grant: d?.grant || null };
    }

    async sendLog(page = 1, limit = 30): Promise<{ list: any[]; total: number }> {
        const d = await this.post<any>("/api/email/send-log/list", { page, limit });
        return { list: d?.list || [], total: Number(d?.total || 0) };
    }
}

export const emailClient = new EmailClient();
