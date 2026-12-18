export interface NamailAccountStatus {
    account: string;
    address: string;
    mails: number;
    indexed: number;
    lastReceived: string;
    behind: boolean;
}

export interface NamailMailItem {
    id: number;
    account: string;
    address: string;
    mailbox_id: string;
    mailbox_name: string;
    subject: string;
    summary: string;
    from: string;
    to: string;
    date: string;
    dateTs: number;
    has_attachments: boolean;
    unread: boolean;
}

export interface NamailMailDetail extends NamailMailItem {
    text: string;
    html: string;
    attachments: Array<{
        filename: string;
        contentType?: string;
        size?: number;
        id?: string | number;
        content?: string;
    }>;
}

export function cleanNamailAddress(account: string): string {
    // e.g. "charejour@163.com_2768" -> "charejour@163.com"
    const s = String(account || "").trim();
    const m = s.match(/^([^@\s]+@[^_\s]+)/);
    return m ? m[1].toLowerCase() : s.toLowerCase();
}

function formatPartyList(list: any): string {
    if (!Array.isArray(list)) return String(list || "");
    return list
        .map((x) => {
            const mail = String(x?.mail || x?.address || "").trim();
            const name = String(x?.name || "").trim();
            return name && mail ? `${name} <${mail}>` : mail || name;
        })
        .filter(Boolean)
        .join(", ");
}

class NamailClient {
    private token = "";
    private tokenAt = 0;

    private baseUrl(): string {
        return (process.env.NAMAIL_URL || "https://namail.noworrytourism.cn").replace(/\/+$/, "");
    }

    private password(): string {
        return process.env.NAMAIL_PASSWORD || "noworry123@";
    }

    isConfigured(): boolean {
        return Boolean(this.baseUrl() && this.password());
    }

    private async login(force = false): Promise<string> {
        if (!force && this.token && Date.now() - this.tokenAt < 20 * 60_000) {
            return this.token;
        }
        const res = await fetch(`${this.baseUrl()}/api/auth`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ password: this.password() }),
            signal: AbortSignal.timeout(10_000),
        });
        const j = (await res.json()) as any;
        const tok = j?.token || j?.data?.token || "";
        if (!res.ok || !tok) throw new Error(`namail auth failed (HTTP ${res.status})`);
        this.token = tok;
        this.tokenAt = Date.now();
        return tok;
    }

    private async get<T>(path: string, retry = true): Promise<T> {
        const tok = await this.login(false);
        const res = await fetch(`${this.baseUrl()}${path}`, {
            method: "GET",
            headers: { Authorization: `Bearer ${tok}` },
            signal: AbortSignal.timeout(15_000),
        });
        if (res.status === 401 && retry) {
            await this.login(true);
            return this.get<T>(path, false);
        }
        if (!res.ok) throw new Error(`namail GET ${path} failed (HTTP ${res.status})`);
        return (await res.json()) as T;
    }

    async getStatus(): Promise<NamailAccountStatus[]> {
        const d = await this.get<any>("/api/status");
        const arr = Array.isArray(d?.accounts) ? d.accounts : [];
        return arr.map((a: any) => ({
            account: String(a.account || ""),
            address: cleanNamailAddress(String(a.account || "")),
            mails: Number(a.mails || 0),
            indexed: Number(a.indexed || 0),
            lastReceived: String(a.lastReceived || ""),
            behind: Boolean(a.behind),
        }));
    }

    async listMails(account: string, limit = 30): Promise<NamailMailItem[]> {
        const d = await this.get<any>(`/api/mails?account=${encodeURIComponent(account)}&limit=${limit}`);
        const arr = Array.isArray(d?.mails) ? d.mails : [];
        const addr = cleanNamailAddress(account);
        return arr.map((m: any) => ({
            id: Number(m.id || 0),
            account: String(m.account || account),
            address: addr,
            mailbox_id: String(m.mailbox_id || ""),
            mailbox_name: String(m.mailbox_name || ""),
            subject: String(m.subject || ""),
            summary: String(m.summary || ""),
            from: formatPartyList(m.from),
            to: formatPartyList(m.to) || addr,
            date: String(m.date || ""),
            dateTs: Number(m.dateTs || 0),
            has_attachments: Boolean(m.has_attachments),
            unread: Boolean(m.unread),
        }));
    }

    async getMailDetail(account: string, id: number | string): Promise<NamailMailDetail | null> {
        const m = await this.get<any>(`/api/mail/${encodeURIComponent(account)}/${encodeURIComponent(String(id))}`);
        if (!m || !m.id) return null;
        const addr = cleanNamailAddress(account);
        return {
            id: Number(m.id),
            account: String(m.account || account),
            address: addr,
            mailbox_id: String(m.mailbox_id || ""),
            mailbox_name: String(m.mailbox_name || ""),
            subject: String(m.subject || ""),
            summary: String(m.summary || ""),
            from: formatPartyList(m.from),
            to: formatPartyList(m.to) || addr,
            date: String(m.date || ""),
            dateTs: Number(m.dateTs || 0),
            has_attachments: Boolean(m.has_attachments),
            unread: Boolean(m.unread),
            text: String(m.text || m.textBody || m.bodyText || m.summary || ""),
            html: String(m.html || m.htmlBody || m.bodyHtml || ""),
            attachments: Array.isArray(m.attachments) ? m.attachments : [],
        };
    }

    async downloadAttachment(
        account: string,
        mailId: number | string,
        attachmentNameOrIdx: string | number,
    ): Promise<{ buffer: Buffer; filename: string; contentType: string } | null> {
        const encAccount = encodeURIComponent(account);
        const encId = encodeURIComponent(String(mailId));
        const encAtt = encodeURIComponent(String(attachmentNameOrIdx));
        const candidatePaths = [
            `/api/mail/${encAccount}/${encId}/attachment/${encAtt}`,
            `/api/mail/${encAccount}/${encId}/attachments/${encAtt}`,
        ];
        try {
            let tok = await this.login(false);
            for (const path of candidatePaths) {
                let res = await fetch(`${this.baseUrl()}${path}`, {
                    method: "GET",
                    headers: { Authorization: `Bearer ${tok}` },
                    signal: AbortSignal.timeout(20_000),
                });
                if (res.status === 401) {
                    tok = await this.login(true);
                    res = await fetch(`${this.baseUrl()}${path}`, {
                        method: "GET",
                        headers: { Authorization: `Bearer ${tok}` },
                        signal: AbortSignal.timeout(20_000),
                    });
                }
                if (!res.ok) continue;
                const ct = String(res.headers.get("content-type") || "application/octet-stream");
                // 避免把错误页 HTML 或 JSON 错误对象误当成附件
                if (ct.includes("text/html") || ct.includes("application/json")) continue;
                const ab = await res.arrayBuffer();
                if (!ab || ab.byteLength === 0) continue;
                const cd = String(res.headers.get("content-disposition") || "");
                const fnMatch = cd.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i);
                const filename = fnMatch
                    ? decodeURIComponent(fnMatch[1].replace(/"/g, "").trim())
                    : String(attachmentNameOrIdx);
                return {
                    buffer: Buffer.from(ab),
                    filename,
                    contentType: ct,
                };
            }
        } catch {
            // Namail 附件接口不可用或网络异常时静默回退
        }
        return null;
    }
}

export const namailClient = new NamailClient();
