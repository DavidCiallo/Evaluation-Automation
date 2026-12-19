import { tryAutomationEvent } from "../job/event-bus";
import Repository from "../../lib/repository";
import { nanoid } from "nanoid";
import type {
    PoolAccountEntity,
    PoolAccountDTO,
    AccountFillPlan,
    ApplicantPayload,
    PoolPlatform,
    PoolVoucher,
    VisaProgressStatus,
    VisaStatusEvent,
} from "../../../shared/modules/account-pool/account-pool.entity";
import { toPoolAccountDTO, visaProgressLabel } from "../../../shared/modules/account-pool/account-pool.entity";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import { effectiveCustomers } from "../../../shared/modules/order/plugins/standard.manifest";
import type { OrderCustomerInfo } from "../../../shared/modules/order/plugins/standard.manifest";
import { buildSnapshot } from "../confirmation/confirmation.service";
import { emailClient } from "../../lib/email-client";
import { flushVisagoProgress } from "../visago/visago-progress";
import { appendRemark } from "../order/order.service";

const repo: Repository<PoolAccountEntity> = Repository.instance("AccountPool");
const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
const confirmRepo: Repository<any> = Repository.instance("Confirmation");

async function customersOf(orderId: string): Promise<OrderCustomerInfo[]> {
    const order = await orderRepo.findOne({ id: orderId });
    return order ? effectiveCustomers(order) : [];
}

export async function assertAllocatable(orderId: string): Promise<void> {
    const order = await orderRepo.findOne({ id: orderId });
    if (!order) throw new Error("订单不存在");
    const { evaluateOrderStages } = await import("../order/stage.service");
    const { stages } = await evaluateOrderStages(order);
    const stage = stages.find((s) => s.id === "account_allocation");
    if (stage && stage.state === "blocked") throw new Error("需先完成信息确认，再分配办签账号");
}

export async function listByOrder(orderId: string): Promise<PoolAccountEntity[]> {
    const rows = await repo.find({ order_id: orderId }, { limit: 200 });
    return rows.sort((a, b) => (a.seq || 0) - (b.seq || 0));
}

export async function listDTO(orderId: string, withSecret = false): Promise<PoolAccountDTO[]> {
    const rows = await listByOrder(orderId);
    return toDTOs(rows, orderId, withSecret);
}

export async function toDTOs(rows: PoolAccountEntity[], orderId: string, withSecret = false): Promise<PoolAccountDTO[]> {
    const names = await nameLookup(orderId);
    return rows.map((r) => toPoolAccountDTO(r, withSecret, names));
}

async function nameLookup(orderId: string): Promise<(id: string) => string> {
    const customers = await customersOf(orderId);
    const byId = new Map(customers.map((c) => [c.id, c.name || "未命名"]));
    return (id) => byId.get(id) || id;
}

let mailboxCache: { at: number; byAddress: Map<string, { id: string; labels: string[] }> } | null = null;
const MAILBOX_CACHE_TTL_MS = 5 * 60 * 1000;

async function getMailboxIndex(): Promise<Map<string, { id: string; labels: string[] }>> {
    if (mailboxCache && Date.now() - mailboxCache.at < MAILBOX_CACHE_TTL_MS) {
        return mailboxCache.byAddress;
    }
    const boxes = await emailClient.listMailboxes();
    const byAddress = new Map(boxes.map((b) => [b.address.toLowerCase(), { id: b.id, labels: b.labels }]));
    mailboxCache = { at: Date.now(), byAddress };
    return byAddress;
}

export async function attachMailboxLabels(rows: PoolAccountDTO[]): Promise<PoolAccountDTO[]> {
    const need = rows.filter((r) => r.email && !r.mailbox_id);
    if (need.length === 0) return rows;
    try {
        const byAddress = await getMailboxIndex();
        for (const r of need) {
            const box = byAddress.get(r.email.toLowerCase());
            if (!box) continue;
            r.mailbox_id = box.id;
            r.mailbox_labels = box.labels;
        }
    } catch (e: any) {
        console.error("[account-pool] 取邮箱标签失败:", e?.message || e);
    }
    return rows;
}

export async function findOne(id: string): Promise<PoolAccountEntity | null> {
    return (await repo.findOne({ id })) as PoolAccountEntity | null;
}

export async function toDTO(e: PoolAccountEntity, withSecret = false, orderId?: string): Promise<PoolAccountDTO> {
    const names = orderId ? await nameLookup(orderId) : undefined;
    return toPoolAccountDTO(e, withSecret, names);
}

export async function findByEmail(email: string, excludeId?: string): Promise<PoolAccountEntity | null> {
    const key = String(email || "").trim().toLowerCase();
    if (!key) return null;
    const rows = await repo.find({}, { limit: 2000 });
    return (
        rows.find((r) => String(r.email || "").trim().toLowerCase() === key && r.id !== excludeId) || null
    );
}

const accountPlansInFlight = new Map<string, Promise<PoolAccountEntity[]>>();

export async function planAccounts(orderId: string, platform?: PoolPlatform, addAnother = false): Promise<PoolAccountEntity[]> {
    const key = JSON.stringify([orderId, platform]);
    const pending = accountPlansInFlight.get(key);
    if (pending) return pending;

    const plan = createPlannedAccount(orderId, platform, addAnother);
    accountPlansInFlight.set(key, plan);
    try {
        return await plan;
    } finally {
        accountPlansInFlight.delete(key);
    }
}

async function createPlannedAccount(orderId: string, platform: PoolPlatform | undefined, addAnother: boolean): Promise<PoolAccountEntity[]> {
    await assertAllocatable(orderId);
    const existing = await listByOrder(orderId);
    const order = await orderRepo.findOne({ id: orderId });
    const customers = order ? effectiveCustomers(order) : [];
    const defaultPlatform: PoolPlatform =
        platform ||
        (order?.visa_type === "fr" ? "fv" : order?.visa_type === "es" ? "bls" : "vfs");

    const destination = defaultPlatform === "bls" || defaultPlatform === "es" ? "西班牙"
        : defaultPlatform === "fv" ? "法国" : customers[0]?.destination || "";
    const matching = existing.filter((a) => !a.archived && (a.platforms || []).includes(defaultPlatform)
        && (!a.destination || a.destination === destination));
    if (matching.some((account) => !account.customer_ids?.length && !account.email && !account.actual_place)
        || (matching.length && !addAnother)) return existing;

    const spare = existing.find((a) => !a.archived && (a.customer_ids || []).length === 0 && (a.platforms || []).length === 0);
    if (spare) {
        await repo.update({ id: spare.id }, { platforms: [defaultPlatform], destination: destination || spare.destination || "" });
        return listByOrder(orderId);
    }

    // VFS / BLS / ES 支持一邮多单（共享账号），拟定账号时不自动占用新的空邮箱
    let mailbox: Awaited<ReturnType<typeof emailClient.pickFreeMailbox>> = null;
    if (defaultPlatform === "fv" || defaultPlatform === "tls") {
        try {
            mailbox = await emailClient.pickFreeMailbox(["icloud.com", "163.com"]);
        } catch (e: any) {
            console.error("[account-pool] 取邮箱失败，留空由客服手填:", e?.message || e);
        }
    }

    const now = Date.now();
    const row: PoolAccountEntity = {
        id: nanoid(8),
        create_time: now,
        update_time: null,
        delete_time: null,
        order_id: orderId,
        seq: existing.length + 1,
        label: `账号 ${existing.length + 1}`,
        email: mailbox?.address || "",
        mailbox_id: mailbox?.id || null,
        mailbox_labels: mailbox?.labels || [],
        grant_end_time: null,
        password: "",
        customer_ids: [],
        platforms: [defaultPlatform],
        departure: customers[0]?.departure || "",
        destination,
        fv_numbers: {},
        tls_links: [],
        expected_place: "",
        actual_place: "",
        vouchers: [],
        appointment_vouchers: [],
        remark: null,
        error: null,
        task_id: null,
        registered_time: null,
        version: 1,
    };
    await repo.insert(row);

    return listByOrder(orderId);
}

export async function autoAllocateAccountsForOrder(
    orderId: string,
): Promise<{ created: number; skipped_reason?: string }> {
    const order = await orderRepo.findOne({ id: orderId });
    if (!order) return { created: 0, skipped_reason: "订单不存在" };

    const allExisting = await listByOrder(orderId);
    const existing = allExisting.filter((a) => !a.archived);
    if (existing.length > 0) return { created: 0, skipped_reason: "已有活跃办签账号" };

    const customers = effectiveCustomers(order);
    if (customers.length === 0) return { created: 0, skipped_reason: "尚无客户名单" };

    const dest = String(customers[0]?.destination || "").trim();
    const visaType = String(order.visa_type || "").trim().toLowerCase();

    let platforms: PoolPlatform[];
    let needMailbox = false;
    if (visaType === "fr" || dest === "法国") {
        platforms = ["fv", "tls"];
        needMailbox = true;
    } else if (visaType === "es" || dest === "西班牙") {
        platforms = ["bls"];
    } else {
        platforms = ["vfs"];
    }

    let mailbox: Awaited<ReturnType<typeof emailClient.pickFreeMailbox>> = null;
    if (needMailbox) {
        try {
            mailbox = await emailClient.pickFreeMailbox(["icloud.com", "163.com"]);
        } catch (e: any) {
            console.error("[account-pool] 自动分配取邮箱失败，留空由客服手填:", e?.message || e);
        }
    }

    const now = Date.now();
    const customerIds = customers.map((c) => c.id);
    const departure = customers[0]?.departure || "";
    let nextSeq = allExisting.reduce((m, a) => Math.max(m, a.seq || 0), allExisting.length) + 1;

    for (const plat of platforms) {
        const seq = nextSeq++;
        const row: PoolAccountEntity = {
            id: nanoid(8),
            create_time: now,
            update_time: null,
            delete_time: null,
            order_id: orderId,
            seq,
            label: `账号 ${seq}`,
            email: mailbox?.address || "",
            mailbox_id: mailbox?.id || null,
            mailbox_labels: mailbox?.labels || [],
            grant_end_time: null,
            password: "",
            customer_ids: customerIds,
            platforms: [plat],
            departure,
            destination: dest,
            fv_numbers: {},
            tls_links: [],
            expected_place: "",
            actual_place: "",
            vouchers: [],
            appointment_vouchers: [],
            remark: null,
            error: null,
            task_id: null,
            registered_time: null,
            version: 1,
        };
        await repo.insert(row);
    }

    const platText = platforms.map((p) => p.toUpperCase()).join(" + ");
    const mailNote = mailbox?.address ? `，已分配邮箱 ${mailbox.address}` : "";
    await appendRemark(
        orderId,
        `【自动分配账号】已创建 ${platforms.length} 个办签账号（${platText}），关联 ${customers.length} 位申请人${mailNote}`,
        "auto",
    ).catch(() => {});

    return { created: platforms.length };
}

export async function upsertAccount(
    id: string,
    patch: {
        email?: string;
        password?: string;
        label?: string;
        platforms?: PoolPlatform[];
        fv_numbers?: Record<string, string>;
        tls_links?: string[];
        expected_place?: string;
        actual_place?: string;
        vouchers?: PoolVoucher[];
        appointment_vouchers?: PoolVoucher[];
        visa_status?: VisaProgressStatus;
        visa_courier?: string;
        visa_tracking_no?: string;
        clear_visa_alert?: boolean;
        remark?: string;
    },
): Promise<PoolAccountEntity> {
    const row = await findOne(id);
    if (!row) throw new Error("账号不存在");

    if (patch.email !== undefined) {
        const effectivePlatforms = patch.platforms ?? row.platforms ?? [];
        const isSharedPlatform =
            effectivePlatforms.length > 0 &&
            effectivePlatforms.every((p) => p === "vfs" || p === "bls" || p === "es");
        if (!isSharedPlatform) {
            const dup = await findByEmail(patch.email, id);
            if (dup) throw new Error(`邮箱 ${patch.email} 已被订单 ${dup.order_id} 的账号占用`);
        }
        const same = patch.email && patch.email === row.email;
        await repo.update(
            { id },
            same ? { email: patch.email } : { email: patch.email, mailbox_id: null, mailbox_labels: [] },
        );
    }
    if (patch.platforms !== undefined) await repo.update({ id }, { platforms: patch.platforms });
    if (patch.fv_numbers !== undefined) await repo.update({ id }, { fv_numbers: patch.fv_numbers });
    if (patch.tls_links !== undefined) await repo.update({ id }, { tls_links: patch.tls_links });
    if (patch.expected_place !== undefined) await repo.update({ id }, { expected_place: patch.expected_place });
    const progressChanged = (patch.actual_place !== undefined && patch.actual_place !== row.actual_place)
        || (patch.visa_status !== undefined && patch.visa_status !== (row.visa_status || "pending"));
    const visagoOrder = progressChanged ? await orderRepo.findOne({ id: row.order_id }) : null;
    if (patch.actual_place !== undefined) {
        await repo.update({ id }, {
            actual_place: patch.actual_place,
            ...(visagoOrder?.external_id && patch.actual_place !== row.actual_place
                ? { visago_appointment_pending: Date.now() + ":" + nanoid(8) } : {}),
        });
    }
    if (patch.vouchers !== undefined) await repo.update({ id }, { vouchers: patch.vouchers });
    if (patch.appointment_vouchers !== undefined) {
        await repo.update({ id }, { appointment_vouchers: patch.appointment_vouchers });
    }
    if (patch.visa_status !== undefined && patch.visa_status !== (row.visa_status || "pending")) {
        const now = Date.now();
        const event: VisaStatusEvent = {
            id: nanoid(8),
            status: patch.visa_status,
            time: now,
            source: "manual",
            summary: `人工更新为「${visaProgressLabel(patch.visa_status)}」`,
            matched_by: "manual",
        };
        const events = [...(row.visa_events || []), event];
        await repo.update(
            { id },
            {
                visa_status: patch.visa_status,
                visa_status_time: now,
                visa_events: events,
                ...(visagoOrder?.external_id ? { visago_status_pending: nanoid(12) } : {}),
            },
        );
    }
    if (patch.visa_courier !== undefined) await repo.update({ id }, { visa_courier: patch.visa_courier });
    if (patch.visa_tracking_no !== undefined) await repo.update({ id }, { visa_tracking_no: patch.visa_tracking_no });
    if (patch.clear_visa_alert) await repo.update({ id }, { visa_alert: null });
    if (patch.password !== undefined) await repo.update({ id }, { password: patch.password });
    if (patch.label !== undefined) await repo.update({ id }, { label: patch.label });
    if (patch.remark !== undefined) await repo.update({ id }, { remark: patch.remark });

    const next = (await findOne(id))!;
    if (next.email && next.password) void tryAutomationEvent(next.order_id, "account_bound");

    const prevActual = String(row.actual_place || "").trim();
    const nextActual = patch.actual_place !== undefined ? String(patch.actual_place || "").trim() : prevActual;
    if (!prevActual && nextActual) {
        void tryAutomationEvent(row.order_id, "appointment_booked");
        void import("../automation/automation.service")
            .then(({ emitEvent }) =>
                emitEvent({
                    type: "appointment.booked",
                    source: "account-pool",
                    order_id: row.order_id,
                    dedupe_key: "appt:" + row.id + ":" + nextActual,
                    payload: { order_id: row.order_id, account_id: row.id, actual_place: nextActual },
                }),
            )
            .catch(() => {});

    }

    if (visagoOrder?.external_id) void flushVisagoProgress();
    return next;
}

export async function grantMailbox(account: PoolAccountEntity, note?: string): Promise<PoolAccountEntity> {
    if (!account.mailbox_id) return account;
    if (account.grant_end_time && account.grant_end_time > Date.now()) return account;

    const { grant } = await emailClient.createGrant({
        mailbox_id: account.mailbox_id,
        days: 60,
        note: note || account.label || "",
        can_send: false,
    });
    await repo.update({ id: account.id }, { grant_end_time: Number(grant?.end_time) || null });
    return (await findOne(account.id))!;
}

export async function assignCustomers(
    orderId: string,
    accountId: string,
    customerIds: string[],
): Promise<PoolAccountEntity[]> {
    const all = await listByOrder(orderId);
    const ids = new Set(customerIds);

    const customers = await customersOf(orderId);
    const ownIds = new Set(customers.map((c) => c.id));
    for (const id of ids) {
        if (!ownIds.has(id)) throw new Error(`客户 ${id} 不属于本订单`);
    }
    if (accountId && !all.some((a) => a.id === accountId)) throw new Error("目标账号不属于本订单");

    const target = all.find((a) => a.id === accountId);
    const targetPlats = new Set(target?.platforms || []);
    const targetDst = (target?.destination || "").trim();

    for (const acct of all) {
        const isTarget = acct.id === accountId;
        if (isTarget) {
            const next = [...ids];
            if (JSON.stringify(next) !== JSON.stringify(acct.customer_ids || [])) {
                await repo.update({ id: acct.id }, { customer_ids: next, version: (acct.version || 1) + 1 });
            }
            continue;
        }
        // 只在同一平台 + 同一目的国（且未归档）的账号间互斥，不同平台（如 FV 与 TLS）或并行多国账号允许挂同一客户
        if (acct.archived) continue;
        const samePlatform = (acct.platforms || []).some((p) => targetPlats.has(p));
        const sameDst = (acct.destination || "").trim() === targetDst;
        if (!samePlatform || !sameDst) continue;

        const next = (acct.customer_ids || []).filter((x) => !ids.has(x));
        if (JSON.stringify(next) !== JSON.stringify(acct.customer_ids || [])) {
            await repo.update({ id: acct.id }, { customer_ids: next, version: (acct.version || 1) + 1 });
        }
    }

    return listByOrder(orderId);
}

export async function removeAccount(id: string): Promise<PoolAccountEntity[]> {
    const row = await findOne(id);
    if (!row) throw new Error("账号不存在");
    await repo.delete({ id });
    return listByOrder(row.order_id);
}

export async function markAccountResult(
    id: string,
    patch: {
        email?: string;
        password?: string;
        fv_numbers?: Record<string, string>;
        tls_links?: string[];
        registered_time?: number | null;
        error?: string | null;
        task_id?: string | null;
    },
): Promise<void> {
    const row = await findOne(id);
    if (!row) return;
    const next: any = { version: (row.version || 1) + 1 };
    if (patch.email !== undefined) next.email = patch.email;
    if (patch.password !== undefined) next.password = patch.password;
    if (patch.fv_numbers && Object.keys(patch.fv_numbers).length > 0) {
        const merged = { ...(row.fv_numbers || {}) };
        for (const [cid, val] of Object.entries(patch.fv_numbers)) {
            const v = String(val || "").trim();
            if (v) merged[cid] = v;
        }
        next.fv_numbers = merged;
    }
    if (patch.tls_links && patch.tls_links.length > 0) {
        const existing = (row.tls_links || []).map((l) => String(l || "").trim()).filter(Boolean);
        const merged = [...existing];
        for (const link of patch.tls_links) {
            const v = String(link || "").trim();
            if (v && !merged.includes(v)) merged.push(v);
        }
        next.tls_links = merged;
    }
    if (patch.registered_time !== undefined) next.registered_time = patch.registered_time;
    if (patch.error !== undefined) next.error = patch.error;
    if (patch.task_id !== undefined) next.task_id = patch.task_id;
    await repo.update({ id }, next);
}

export async function buildFillPlan(account: PoolAccountEntity): Promise<AccountFillPlan> {
    const customers = await customersOf(account.order_id);
    const byId = new Map(customers.map((c) => [c.id, c]));
    const applicants: ApplicantPayload[] = [];

    for (const cid of account.customer_ids || []) {
        const customer = byId.get(cid);
        if (!customer) continue;

        let snap: any = null;
        const confs = await confirmRepo.find({ order_id: account.order_id, customer_id: cid }, { limit: 10 });
        const signed = confs.find((c: any) => c.status === "signed");
        if (signed?.snapshot) snap = signed.snapshot;

        const base = await buildSnapshot(customer);
        applicants.push({
            ...base,
            name: snap?.name || base.name,
            gender: snap?.gender ?? base.gender,
            dob: snap?.dob ?? base.dob,
            passport_no: snap?.passport_no ?? base.passport_no,
            passport_expiry: snap?.passport_expiry ?? base.passport_expiry,
            phone: snap?.phone ?? base.phone,
            email: snap?.email ?? base.email,
            customer_id: cid,
        });
    }

    return {
        account_id: account.id,
        platforms: account.platforms || [],
        email: account.email || "",
        password: account.password || "",
        applicants,
    };
}
