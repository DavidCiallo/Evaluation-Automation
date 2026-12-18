import { emailRoutes } from "../../../shared/modules/email/email.router";
import * as svc from "./email.service";

async function mailboxes(request: any) {
    return svc.listMailboxes(request?.type ? String(request.type) : undefined);
}

async function mailboxSave(request: any) {
    if (!request?.mailbox) throw "mailbox is required";
    return { mailbox: await svc.saveMailbox({ id: request.id ? String(request.id) : undefined, mailbox: request.mailbox }) };
}

async function mailboxDelete(request: any) {
    if (!request?.id) throw "id is required";
    await svc.deleteMailbox(String(request.id));
    return { ok: true };
}

async function mailboxSync(request: any) {
    if (!request?.id) throw "id is required";
    return svc.syncMailbox(String(request.id));
}

async function mailboxLabelSave(request: any) {
    if (!request?.id || !request?.label) throw "id and label are required";
    return { mailbox: await svc.addMailboxLabel(String(request.id), String(request.label)) };
}

async function mailboxLabelRemove(request: any) {
    if (!request?.id || !request?.label) throw "id and label are required";
    return { mailbox: await svc.removeMailboxLabel(String(request.id), String(request.label)) };
}

async function mailboxProviders() {
    return { presets: await svc.listProviders() };
}

async function grantList() {
    return svc.listGrants();
}

async function grantCreate(request: any) {
    if (!request?.mailbox_id) throw "mailbox_id is required";
    return svc.createGrant({
        mailbox_id: String(request.mailbox_id),
        days: request.days != null ? Number(request.days) : 7,
        note: request.note ? String(request.note) : "",
        can_send: request.can_send === true,
    });
}

async function grantRevoke(request: any) {
    if (!request?.id) throw "id is required";
    await svc.revokeGrant(String(request.id));
    return { ok: true };
}

async function strategyList() {
    return { list: await svc.listStrategies() };
}

async function strategySave(request: any) {
    if (!request?.strategy) throw "strategy is required";
    await svc.saveStrategy(request.strategy);
    return { ok: true };
}

async function strategyDelete(request: any) {
    if (!request?.id) throw "id is required";
    await svc.deleteStrategy(String(request.id));
    return { ok: true };
}

async function safetyList(request: any) {
    return { list: await svc.listSafety(request?.type ? String(request.type) : undefined) };
}

async function safetySave(request: any) {
    if (!request?.entry) throw "entry is required";
    await svc.saveSafety(request.entry);
    return { ok: true };
}

async function safetyDelete(request: any) {
    if (!request?.id) throw "id is required";
    await svc.deleteSafety(String(request.id));
    return { ok: true };
}

async function deleteEmail(request: any) {
    if (!request?.id) throw "id is required";
    await svc.deleteEmail(String(request.id));
    return { ok: true };
}

async function scanEmails() {
    return svc.scanEmails();
}

async function list(request: any) {
    return svc.listEmails({
        account: request.account || undefined,
        to: request.to || undefined,
        keyword: request.keyword || undefined,
        blocked: typeof request.blocked === "boolean" ? request.blocked : undefined,
        has_code: request.has_code === true ? true : undefined,
        has_links: request.has_links === true ? true : undefined,
        has_attachments: request.has_attachments === true ? true : undefined,
        page: Number(request.page || 1),
        limit: Math.min(Number(request.limit || 20), 100),
    });
}

async function detail(request: any) {
    if (!request.id) throw "id is required";
    return { email: await svc.getEmailDetail(String(request.id)) };
}

async function send(request: any) {
    const { from, to, subject, html, file_ids } = request || {};
    if (!from || !to || !subject) throw "from, to, subject are required";
    return svc.sendEmail({
        from: String(from),
        to: String(to),
        subject: String(subject),
        html: String(html || ""),
        fileIds: Array.isArray(file_ids) ? file_ids.map(String) : [],
    });
}

async function attachment(request: any) {
    if (!request.id) throw "id is required";
    const { buffer, contentType, filename } = await svc.downloadAttachment(String(request.id), Number(request.index || 0));
    return new Response(new Uint8Array(buffer), {
        headers: {
            "Content-Type": contentType,
            "Content-Disposition": `attachment; filename="${encodeURIComponent(filename)}"`,
        },
    });
}

async function sendLog(request: any) {
    return svc.sendLog(Number(request.page || 1), Math.min(Number(request.limit || 30), 100));
}

async function summarize(request: any) {
    if (!request.id) throw "id is required";
    return svc.summarizeEmail(String(request.id));
}

async function draftReply(request: any) {
    if (!request.id) throw "id is required";
    return svc.draftReply(String(request.id), request.instruction ? String(request.instruction) : undefined);
}

async function customerLinks(request: any) {
    return {
        list: await svc.customerLinks({
            customer_id: request.customer_id || undefined,
            email: request.email || undefined,
            limit: Math.min(Number(request.limit || 30), 100),
        }),
    };
}

async function scanLinks(request: any) {
    return { matched: await svc.scanCustomerLinks(Math.min(Number(request.limit || 100), 200)) };
}

async function namailAccounts() {
    const { namailClient } = await import("../../lib/namail-client");
    const list = await namailClient.getStatus();
    list.sort((a, b) => (b.lastReceived || "").localeCompare(a.lastReceived || ""));
    return { list };
}

async function namailMails(request: any) {
    const account = String(request?.account || "").trim();
    if (!account) throw "account is required";
    const { namailClient } = await import("../../lib/namail-client");
    const list = await namailClient.listMails(account, Math.min(100, Number(request?.limit || 50)));
    return { list };
}

async function namailDetail(request: any) {
    const account = String(request?.account || "").trim();
    const id = request?.id;
    if (!account || id == null) throw "account and id are required";
    const { namailClient } = await import("../../lib/namail-client");
    const mail = await namailClient.getMailDetail(account, id);
    return { mail };
}

export const emailMount = {
    routes: emailRoutes,
    handlers: {
        mailboxes,
        mailboxSave,
        mailboxDelete,
        mailboxSync,
        mailboxLabelSave,
        mailboxLabelRemove,
        mailboxProviders,
        grantList,
        grantCreate,
        grantRevoke,
        strategyList,
        strategySave,
        strategyDelete,
        safetyList,
        safetySave,
        safetyDelete,
        deleteEmail,
        scanEmails,
        list,
        detail,
        send,
        attachment,
        sendLog,
        summarize,
        draftReply,
        customerLinks,
        scanLinks,
        namailAccounts,
        namailMails,
        namailDetail,
    },
};
