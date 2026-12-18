import {
    EmailDTO,
    EmailDetailDTO,
    EmailLinkDTO,
    MailboxInfo,
    EmailProviderPresetDTO,
    MailboxGrantDTO,
    EmailStrategyDTO,
    EmailSafetyDTO,
} from "./email.entity";

export const emailRoutes = {
    base: "/api",
    prefix: "/email",
    mailboxes: {
        path: "/mailboxes",
        request: {} as { type?: string; auth?: string },
        response: {} as { success: boolean; data?: { list: MailboxInfo[]; domains?: string[]; labels?: string[]; base_url?: string }; message?: string },
    },
    mailboxSave: {
        path: "/mailbox-save",
        request: {} as { id?: string; mailbox: Record<string, any>; auth?: string },
        response: {} as { success: boolean; data?: { mailbox: MailboxInfo }; message?: string },
    },
    mailboxDelete: {
        path: "/mailbox-delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    mailboxSync: {
        path: "/mailbox-sync",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { imported: number; scanned: number }; message?: string },
    },
    mailboxLabelSave: {
        path: "/mailbox-label-save",
        request: {} as { id: string; label: string; auth?: string },
        response: {} as { success: boolean; data?: { mailbox: MailboxInfo }; message?: string },
    },
    mailboxLabelRemove: {
        path: "/mailbox-label-remove",
        request: {} as { id: string; label: string; auth?: string },
        response: {} as { success: boolean; data?: { mailbox: MailboxInfo }; message?: string },
    },
    mailboxProviders: {
        path: "/mailbox-providers",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { presets: EmailProviderPresetDTO[] }; message?: string },
    },
    grantList: {
        path: "/grant-list",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { list: MailboxGrantDTO[]; base_url?: string }; message?: string },
    },
    grantCreate: {
        path: "/grant-create",
        request: {} as { mailbox_id: string; days?: number; note?: string; can_send?: boolean; auth?: string },
        response: {} as { success: boolean; data?: { token: string; grant: MailboxGrantDTO; link?: string }; message?: string },
    },
    grantRevoke: {
        path: "/grant-revoke",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    strategyList: {
        path: "/strategy-list",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { list: EmailStrategyDTO[] }; message?: string },
    },
    strategySave: {
        path: "/strategy-save",
        request: {} as { strategy: Partial<EmailStrategyDTO>; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    strategyDelete: {
        path: "/strategy-delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    safetyList: {
        path: "/safety-list",
        request: {} as { type?: string; auth?: string },
        response: {} as { success: boolean; data?: { list: EmailSafetyDTO[] }; message?: string },
    },
    safetySave: {
        path: "/safety-save",
        request: {} as { entry: Partial<EmailSafetyDTO>; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    safetyDelete: {
        path: "/safety-delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    deleteEmail: {
        path: "/delete",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    scanEmails: {
        path: "/scan",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { scanned: number; imported: number }; message?: string },
    },
    list: {
        path: "/list",
        request: {} as {
            account?: string;
            to?: string;
            keyword?: string;
            blocked?: boolean;
            has_code?: boolean;
            has_links?: boolean;
            has_attachments?: boolean;
            page?: number;
            limit?: number;
            auth?: string;
        },
        response: {} as { success: boolean; data?: { list: EmailDTO[]; total: number; accounts: string[] }; message?: string },
    },
    detail: {
        path: "/detail",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { email: EmailDetailDTO }; message?: string },
    },
    send: {
        path: "/send",
        request: {} as { from: string; to: string; subject: string; html: string; file_ids?: string[]; auth?: string },
        response: {} as { success: boolean; data?: { status: string }; message?: string },
    },
    attachment: {
        path: "/attachment",
        request: {} as { id: string; index: number; auth?: string },
        response: {} as { success: boolean; data?: { ok: boolean }; message?: string },
    },
    sendLog: {
        path: "/send-log",
        request: {} as { page?: number; limit?: number; auth?: string },
        response: {} as { success: boolean; data?: { list: any[]; total: number }; message?: string },
    },
    summarize: {
        path: "/summarize",
        request: {} as { id: string; auth?: string },
        response: {} as { success: boolean; data?: { summary: string; intent: string }; message?: string },
    },
    draftReply: {
        path: "/draft-reply",
        request: {} as { id: string; instruction?: string; auth?: string },
        response: {} as { success: boolean; data?: { draft: string }; message?: string },
    },
    customerLinks: {
        path: "/customer-links",
        request: {} as { customer_id?: string; email?: string; limit?: number; auth?: string },
        response: {} as { success: boolean; data?: { list: EmailLinkDTO[] }; message?: string },
    },
    scanLinks: {
        path: "/scan-links",
        request: {} as { limit?: number; auth?: string },
        response: {} as { success: boolean; data?: { matched: number }; message?: string },
    },
    namailAccounts: {
        path: "/namail-accounts",
        request: {} as { auth?: string },
        response: {} as { success: boolean; data?: { list: any[] }; message?: string },
    },
    namailMails: {
        path: "/namail-mails",
        request: {} as { account: string; limit?: number; auth?: string },
        response: {} as { success: boolean; data?: { list: any[] }; message?: string },
    },
    namailDetail: {
        path: "/namail-detail",
        request: {} as { account: string; id: number | string; auth?: string },
        response: {} as { success: boolean; data?: { mail: any }; message?: string },
    },
} as const;
