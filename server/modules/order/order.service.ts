import type { PoolAccountEntity } from "../../../shared/modules/account-pool/account-pool.entity";
import { nanoid } from "nanoid";
import { tryAutomationEvent } from "../job/event-bus";
import Repository from "../../lib/repository";
import type {
    OrderEntity,
    RemarkEntry,
} from "../../../shared/modules/order/order.entity";
import { OrderDTO } from "../../../shared/modules/order/order.entity";
import type { ApplicantSummary, ApplicantDetail } from "../../../shared/modules/order/order.entity";
import type { ChatEntity, ChatMemberEntity } from "../../../shared/modules/chat/chat.entity";
import type { AccountEntity } from "../../../shared/modules/account/account.entity";
import type { CustomerEntity } from "../../../shared/modules/customer/customer.entity";
import type { ChatSnapshotEntity } from "../../../shared/modules/snapshot/snapshot.entity";
import type { ConversationEntity } from "../../../shared/modules/conversation/conversation.entity";
import { getOrderPlugin, getEnabledOrderPlugins, type PluginContext } from "./plugin-registry";
import {
    STANDARD_PLUGIN_ID,
    effectiveCustomers,
    type StandardPluginData,
    type FormAssignment,
    type OrderMaterialItem,
} from "../../../shared/modules/order/plugins/standard.manifest";
import { getVisaType } from "../../../shared/modules/order/visa";
import { AGENT_OPTIONS, agentLabel, isKnownAgent } from "../../../shared/modules/case/case.entity";

export const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
const chatRepo: Repository<ChatEntity> = Repository.instance("Chat");
const memberRepo: Repository<ChatMemberEntity> = Repository.instance("ChatMember");
const snapshotRepo: Repository<ChatSnapshotEntity> = Repository.instance("ChatSnapshot");
const accountRepo: Repository<AccountEntity> = Repository.instance("Account");
const customerRepo: Repository<CustomerEntity> = Repository.instance("Customer");

const PAGE_SIZE = 20;
const poolAccountRepo = Repository.instance<PoolAccountEntity>("AccountPool");

function orderAlert(
    order: OrderEntity,
    evaluation: Awaited<ReturnType<typeof computeStages>>,
    accounts: PoolAccountEntity[],
): OrderDTO["alert"] {
    if (order.cancelled_at || evaluation.all_done) return null;
    const active = accounts.filter((a) => !a.archived && !a.delete_time);
    const visaAlert = active.find((a) => a.visa_alert)?.visa_alert;
    if (visaAlert) return { label: typeof visaAlert === "string" ? visaAlert : visaAlert.message, severe: true, kind: "visa" };
    const materialStage = evaluation.stages.find((stage) => stage.id === "materials");
    if (materialStage && materialStage.state !== "done" && materialStage.state !== "skipped") {
        const today = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
        const start = Date.parse(today);
        const days = active.flatMap((account) => {
            const match = String(account.actual_place || "").match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
            if (!match) return [];
            const appointment = Date.parse([match[1], match[2].padStart(2, "0"), match[3].padStart(2, "0")].join("-"));
            const day = (appointment - start) / 86_400_000;
            return day >= 0 && day <= 5 ? [day] : [];
        });
        if (days.length) {
            const first = Math.min(...days);
            return { label: first === 0 ? "今日递签·材料未齐" : "距递签 " + first + " 天·材料未齐", severe: first <= 2, kind: "sla" };
        }
    }
    const hours: Record<string, number> = { form_collection: 72, info_confirmation: 72, account_allocation: 48, registration: 72, materials: 120 };
    const index = evaluation.stages.findIndex((stage) => stage.id === evaluation.current);
    const stage = evaluation.stages[index];
    if (stage && hours[stage.id]) {
        const enteredAt = evaluation.stages.slice(0, index).reverse().find((row) => row.completed_time)?.completed_time || order.create_time;
        if (Date.now() - enteredAt > hours[stage.id] * 3_600_000) {
            return { label: stage.label + "超时未完成", severe: false, kind: "sla" };
        }
    }
    return null;
}

async function orderAlerts(orders: OrderEntity[], stageMap: Map<string, Awaited<ReturnType<typeof computeStages>>>) {
    const alerts = new Map<string, OrderDTO["alert"]>();
    if (!orders.length) return alerts;
    const accounts = await poolAccountRepo.find({ order_id: { $in: orders.map((order) => order.id) } });
    const groups = new Map<string, PoolAccountEntity[]>();
    for (const account of accounts) {
        const group = groups.get(account.order_id) || [];
        group.push(account);
        groups.set(account.order_id, group);
    }
    for (const order of orders) {
        const evaluation = stageMap.get(order.id);
        if (evaluation) alerts.set(order.id, orderAlert(order, evaluation, groups.get(order.id) || []));
    }
    return alerts;
}


async function insertOrderAndNotify(fields: Parameters<typeof orderRepo.insert>[0]): Promise<OrderEntity> {
    const order = await orderRepo.insert(fields);
    void tryAutomationEvent(order.id, "order_created");
    return order;
}

export async function findOrders(opts: {
    page: number;
    status?: string;
    agent_id?: string | null;
    agent_ids?: string[] | null;
    /** 签证类型多选，任一命中 */
    visa_types?: string[] | null;
    /** 当前阶段多选，任一命中 */
    stages?: string[] | null;
    customer?: string | null;
    start?: number | null;
    end?: number | null;
    with_counts?: boolean;
    urgent_only?: boolean;
}) {
    let all = await orderRepo.find();

    const agents = [...new Set([...(opts.agent_ids || []), ...(opts.agent_id ? [opts.agent_id] : [])])];
    if (agents.length > 0) all = all.filter((o) => (o.agent_ids || []).some((id) => agents.includes(id)));
    if (opts.visa_types && opts.visa_types.length > 0) {
        all = all.filter((o) => !!o.visa_type && opts.visa_types!.includes(o.visa_type));
    }
    if (opts.customer) {
        const q = opts.customer.toLowerCase();
        all = all.filter((o) =>
            (o.customer_name || "").toLowerCase().includes(q) ||
            (o.customer_remark || "").toLowerCase().includes(q) ||
            (o.order_name || "").toLowerCase().includes(q)
        );
    }
    if (opts.start) all = all.filter((o) => o.create_time >= opts.start!);
    if (opts.end) all = all.filter((o) => o.create_time <= opts.end!);

    if (opts.status === "cancelled") all = all.filter((o) => !!o.cancelled_at);
    else if (opts.status !== "all") all = all.filter((o) => !o.cancelled_at);

    // Evaluate the filtered population before pagination so warning counts cover every page.
    const { evaluateOrderStagesBatch } = await import("./stage.service");
    const stageMap = await evaluateOrderStagesBatch(all);
    if (opts.stages?.length) {
        const wanted = new Set(opts.stages);
        all = all.filter((order) => wanted.has(stageMap.get(order.id)?.current || ""));
    }
    const alerts = await orderAlerts(all, stageMap);
    const urgentCount = [...alerts.values()].filter(Boolean).length;
    if (opts.urgent_only) all = all.filter((order) => alerts.get(order.id));

    const visa_type_counts: Record<string, number> = {};
    if (opts.with_counts) {
        for (const o of all) {
            if (!o.visa_type) continue;
            visa_type_counts[o.visa_type] = (visa_type_counts[o.visa_type] || 0) + 1;
        }
    }

    const total = all.length;
    const offset = (opts.page - 1) * PAGE_SIZE;
    const list = all.slice(offset, offset + PAGE_SIZE);
    return { list, total, visa_type_counts, urgent_count: urgentCount, evaluation: { stageMap, alerts } };
}

export async function findOne(id: string): Promise<OrderEntity | null> {
    return orderRepo.findOne({ id });
}

export async function findByChat(chatId: string): Promise<OrderEntity | null> {
    return orderRepo.findOne({ chat_id: chatId });
}

export async function getRelatedChats(orderId: string): Promise<{
    chats: Array<{
        id: string;
        chat_id: string;
        name: string;
        type: string;
        last_send_time: number;
        is_main: boolean;
    }>;
}> {
    const order = await orderRepo.findOne({ id: orderId });
    if (!order) throw "order not found";

    const seen = new Set<string>();
    const result: Array<{
        id: string;
        chat_id: string;
        name: string;
        type: string;
        last_send_time: number;
        is_main: boolean;
    }> = [];

    const mainChatIds: string[] = [];
    if (order.chat_id) mainChatIds.push(order.chat_id);
    if (order.private_chat_id) mainChatIds.push(order.private_chat_id);

    const [mainChats, mainGroupMembers] = await Promise.all([
        mainChatIds.length > 0 ? chatRepo.findByIds(mainChatIds) : Promise.resolve([]),
        order.chat_id ? memberRepo.find({ chat_id: order.chat_id }) : Promise.resolve([]),
    ]);

    const chatMap = new Map<string, any>();
    for (const c of mainChats) chatMap.set(c.id, c);

    if (order.chat_id) {
        const chat = chatMap.get(order.chat_id);
        if (chat) {
            result.push({
                id: chat.id,
                chat_id: chat.chat_id,
                name: chat.name || "群聊",
                type: chat.type,
                last_send_time: chat.last_send_time || 0,
                is_main: true,
            });
            seen.add(chat.id);
        }
    }

    if (order.private_chat_id) {
        const chat = chatMap.get(order.private_chat_id);
        if (chat) {
            result.push({
                id: chat.id,
                chat_id: chat.chat_id,
                name: chat.name || "私聊",
                type: chat.type,
                last_send_time: chat.last_send_time || 0,
                is_main: false,
            });
            seen.add(chat.id);
        }
    }

    const otherCustomerIds = mainGroupMembers
        .filter((m) => m.role === "customer" && m.wechat_id !== order.customer_id)
        .map((m) => m.wechat_id);
    if (order.customer_id) otherCustomerIds.push(order.customer_id);
    const uniqueOtherCustomers = [...new Set(otherCustomerIds)];

    if (uniqueOtherCustomers.length > 0) {
        const otherMembersArrays = await Promise.all(
            uniqueOtherCustomers.map((cid) => memberRepo.find({ wechat_id: cid }))
        );

        const extraChatIds: string[] = [];
        for (const members of otherMembersArrays) {
            for (const m of members) {
                if (!seen.has(m.chat_id)) extraChatIds.push(m.chat_id);
            }
        }
        const uniqueExtraIds = [...new Set(extraChatIds)];

        if (uniqueExtraIds.length > 0) {
            const extraChats = await chatRepo.findByIds(uniqueExtraIds);
            for (const c of extraChats) chatMap.set(c.id, c);
        }

        for (const members of otherMembersArrays) {
            for (const m of members) {
                if (seen.has(m.chat_id)) continue;
                const chat = chatMap.get(m.chat_id);
                if (chat) {
                    result.push({
                        id: chat.id,
                        chat_id: chat.chat_id,
                        name: chat.name || (chat.type === "group" ? "群聊" : "私聊"),
                        type: chat.type,
                        last_send_time: chat.last_send_time || 0,
                        is_main: false,
                    });
                    seen.add(chat.id);
                }
            }
        }
    }

    result.sort((a, b) => b.last_send_time - a.last_send_time);

    return { chats: result };
}

/** 手工开单建出来的订单没有会话来源，由人工挑一个挂上去：群聊挂 chat_id，私聊挂 private_chat_id */
export async function linkChat(orderId: string, chatId: string): Promise<OrderEntity | null> {
    const order = await orderRepo.findOne({ id: orderId });
    if (!order) return null;
    const chat = await chatRepo.findOne({ id: chatId });
    if (!chat) throw "chat not found";
    await orderRepo.update({ id: orderId }, chat.type === "group" ? { chat_id: chatId } : { private_chat_id: chatId });
    return orderRepo.findOne({ id: orderId });
}

/**
 * 把若干订单并入目标订单。客户、表单、备注、客服、阶段豁免都在订单的 data.standard 里，
 * 确认单、材料、账号池、任务则按 order_id 单独成表，要一起改挂过来。
 */
export async function mergeOrders(targetId: string, sourceIds: string[], by: string): Promise<OrderEntity | null> {
    const target = await orderRepo.findOne({ id: targetId });
    if (!target) throw "订单不存在";
    if (target.cancelled_at) throw "目标订单已取消，不能作为合并结果";

    const ids = [...new Set((sourceIds || []).filter((id) => id && id !== targetId))];
    if (ids.length === 0) throw "请选择要并入的订单";

    const sources: OrderEntity[] = [];
    for (const id of ids) {
        const o = await orderRepo.findOne({ id });
        if (!o) throw "要并入的订单不存在";
        if (o.cancelled_at) throw `订单「${o.order_name}」已取消，不能合并`;
        sources.push(o);
    }

    const targetStd: StandardPluginData = (target.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
    const customers = effectiveCustomers(target).map((c) => ({ ...c }));
    const forms: FormAssignment[] = [...(targetStd.forms || [])];
    const targetMikeForms: any[] = Array.isArray((targetStd as any).mike_forms) ? [...(targetStd as any).mike_forms] : [];
    let hasMikeForms = Array.isArray((targetStd as any).mike_forms);
    const materialsByCustomer: Record<string, OrderMaterialItem[]> = {};
    for (const [cid, items] of Object.entries(targetStd.materials_by_customer || {})) {
        materialsByCustomer[cid] = (items || []).map((it) => ({ ...it }));
    }
    const waivers: Record<string, any> = { ...(targetStd.stageWaivers || {}) };
    const stageNotes: Record<string, string> = { ...((targetStd.stageNotes || {}) as Record<string, string>) };
    const remarks: RemarkEntry[] = [...(target.remarks || [])];
    const agentIds = new Set(target.agent_ids || []);
    const takenIds = new Set(customers.map((c) => c.id));
    const remapBySource = new Map<string, Map<string, string>>();

    const normName = (s?: string | null) => String(s || "").trim().toLowerCase();
    const formRank = (f: Partial<FormAssignment>) =>
        (f.status === "completed" ? 4 : f.status === "sent" ? 2 : 1) +
        (f.item_id ? 2 : 0) +
        (f.extraction && !f.extraction.error ? 2 : 0);
    const matRank = (s?: string) => (s === "ready" ? 3 : s === "preparing" ? 2 : 1);

    const mergeFormInto = (list: any[], rawForm: any, remap: Map<string, string>) => {
        const mappedCid = remap.get(rawForm.customer_id) || rawForm.customer_id;
        const candidate = { ...rawForm, customer_id: mappedCid };
        const candItemId = String(candidate.item_id || "").trim();
        const candFormName = String(candidate.form_name || "").trim();
        const dupIdx = list.findIndex((x) => {
            const xItemId = String(x.item_id || "").trim();
            if (candItemId && xItemId && candItemId === xItemId) return true;
            return x.customer_id === mappedCid && candFormName && String(x.form_name || "").trim() === candFormName;
        });
        if (dupIdx < 0) {
            list.push(candidate);
            return;
        }
        const cur = list[dupIdx];
        // 保留更完整的一份，并补齐缺失字段
        if (formRank(candidate) > formRank(cur)) {
            list[dupIdx] = {
                ...cur,
                ...candidate,
                extraction: candidate.extraction || cur.extraction,
                item_id: candidate.item_id || cur.item_id,
                form_url: candidate.form_url || cur.form_url,
            };
        } else {
            list[dupIdx] = {
                ...candidate,
                ...cur,
                extraction: cur.extraction || candidate.extraction,
                item_id: cur.item_id || candidate.item_id,
                form_url: cur.form_url || candidate.form_url,
            };
        }
    };

    for (const src of sources) {
        const srcStd = (src.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
        // 表单/材料/确认单/账号的 customer_id 指向客户行的本地 id，客户行合并或换 id 时必须同步重映射
        const remap = new Map<string, string>();
        for (const c of effectiveCustomers(src)) {
            const same = c.customer_id
                ? customers.find((x) => x.customer_id === c.customer_id)
                : undefined;
            if (same) {
                remap.set(c.id, same.id);
                if (!same.customer_id && c.customer_id) same.customer_id = c.customer_id;
                if (!same.visa_type && c.visa_type) same.visa_type = c.visa_type;
                if (!same.departure && c.departure) same.departure = c.departure;
                if (!same.destination && c.destination) same.destination = c.destination;
                continue;
            }
            let nextId = c.id;
            while (takenIds.has(nextId)) nextId = nanoid(8);
            takenIds.add(nextId);
            if (nextId !== c.id) remap.set(c.id, nextId);
            customers.push({ ...c, id: nextId });
        }
        remapBySource.set(src.id, remap);

        for (const f of srcStd.forms || []) {
            mergeFormInto(forms, f, remap);
        }
        if (Array.isArray((srcStd as any).mike_forms)) {
            hasMikeForms = true;
            for (const mf of (srcStd as any).mike_forms) {
                mergeFormInto(targetMikeForms, mf, remap);
            }
        }

        for (const [oldCid, srcItems] of Object.entries(srcStd.materials_by_customer || {})) {
            const keptCid = remap.get(oldCid) || oldCid;
            const existing = materialsByCustomer[keptCid] || [];
            const usedItemIds = new Set(existing.map((it) => it.id));
            for (const item of srcItems || []) {
                const matchIdx = existing.findIndex(
                    (ex) =>
                        ex.id === item.id ||
                        (normName(ex.name) === normName(item.name) &&
                            String(ex.country || "").trim() === String(item.country || "").trim()),
                );
                if (matchIdx < 0) {
                    let nextItemId = item.id || `mat_${nanoid(8)}`;
                    while (usedItemIds.has(nextItemId)) nextItemId = `mat_${nanoid(8)}`;
                    usedItemIds.add(nextItemId);
                    existing.push({ ...item, id: nextItemId });
                    continue;
                }
                const ex = existing[matchIdx];
                // 两边各有不同附件文件时保留为独立条目，避免丢文件
                if (ex.file_url && item.file_url && ex.file_url !== item.file_url) {
                    let nextItemId = `mat_${nanoid(8)}`;
                    while (usedItemIds.has(nextItemId)) nextItemId = `mat_${nanoid(8)}`;
                    usedItemIds.add(nextItemId);
                    existing.push({ ...item, id: nextItemId });
                    continue;
                }
                const mergedNote =
                    ex.note && item.note && ex.note !== item.note
                        ? `${ex.note}；${item.note}`
                        : ex.note || item.note;
                existing[matchIdx] = {
                    ...item,
                    ...ex,
                    status: matRank(item.status) > matRank(ex.status) ? item.status : ex.status,
                    file_url: ex.file_url || item.file_url,
                    file_name: ex.file_name || item.file_name,
                    note: mergedNote,
                    updated_at: Math.max(ex.updated_at || 0, item.updated_at || 0) || undefined,
                };
            }
            materialsByCustomer[keptCid] = existing;
        }

        for (const [key, w] of Object.entries(srcStd.stageWaivers || {})) {
            if (!waivers[key]) waivers[key] = w;
        }
        for (const [key, note] of Object.entries((srcStd.stageNotes || {}) as Record<string, string>)) {
            if (!note) continue;
            if (!stageNotes[key]) stageNotes[key] = note;
            else if (!stageNotes[key].includes(note)) stageNotes[key] = `${stageNotes[key]}\n${note}`;
        }
        for (const a of src.agent_ids || []) agentIds.add(a);
        remarks.push(...(src.remarks || []));
        remarks.push({
            id: nanoid(6),
            time: Date.now(),
            content: `【合并订单】「${src.order_name}」已并入本单${by ? `（${by}）` : ""}`,
            source: "manual",
        });
    }

    const nextStd: StandardPluginData & { mike_forms?: any[] } = {
        ...targetStd,
        draft: { ...(targetStd.draft || { order_name: target.order_name || "", price: null, currency: null, customers: [], raw: null }), customers },
        forms,
        materials_by_customer: Object.keys(materialsByCustomer).length > 0 ? materialsByCustomer : targetStd.materials_by_customer,
        stageWaivers: waivers as StandardPluginData["stageWaivers"],
        stageNotes: Object.keys(stageNotes).length > 0 ? (stageNotes as StandardPluginData["stageNotes"]) : targetStd.stageNotes,
        ...(hasMikeForms ? { mike_forms: targetMikeForms } : {}),
    };

    await orderRepo.update({ id: target.id }, {
        agent_ids: [...agentIds],
        remarks,
        chat_id: target.chat_id || sources.find((s) => s.chat_id)?.chat_id || "",
        private_chat_id: target.private_chat_id || sources.find((s) => s.private_chat_id)?.private_chat_id || "",
        data: { ...(target.data || {}), [STANDARD_PLUGIN_ID]: nextStd },
        version: (target.version || 1) + 1,
    });

    const confirmationRepo: Repository<any> = Repository.instance("Confirmation");
    const materialRepo: Repository<any> = Repository.instance("Material");
    const accountPoolRepo: Repository<any> = Repository.instance("AccountPool");
    const jobRepo: Repository<any> = Repository.instance("Job");
    const robotTaskRepo: Repository<any> = Repository.instance("RobotTask");
    const caseRepo: Repository<any> = Repository.instance("Case");

    for (const src of sources) {
        const where = { order_id: src.id };
        const patch = { order_id: target.id };
        const remap = remapBySource.get(src.id) || new Map<string, string>();

        const srcConfs = await confirmationRepo.find(where);
        for (const conf of srcConfs) {
            const nextCid = remap.get(conf.customer_id) || conf.customer_id;
            await confirmationRepo.update({ id: conf.id }, { order_id: target.id, customer_id: nextCid });
        }

        const srcAccounts = await accountPoolRepo.find(where);
        for (const acc of srcAccounts) {
            const nextCids = [...new Set((acc.customer_ids || []).map((cid: string) => remap.get(cid) || cid))];
            const nextFv: Record<string, string> = {};
            for (const [k, v] of Object.entries(acc.fv_numbers || {})) {
                const nk = remap.get(k) || k;
                if (!nextFv[nk] && v) nextFv[nk] = String(v);
            }
            await accountPoolRepo.update(
                { id: acc.id },
                { order_id: target.id, customer_ids: nextCids, fv_numbers: nextFv },
            );
        }

        await materialRepo.update(where, patch);
        await jobRepo.update(where, patch);
        await robotTaskRepo.update(where, patch);
    }

    for (const src of sources) {
        await cancelOrder(src.id, `已合并到「${target.order_name || target.id}」`, by);
        const cid = src.case_id;
        if (!cid) continue;
        const kase = await caseRepo.findOne({ id: cid });
        if (!kase) continue;
        const nextOrderIds = (kase.order_ids || []).filter((x: string) => x !== src.id);
        await caseRepo.update({ id: cid }, { order_ids: nextOrderIds, version: (kase.version || 1) + 1 });
    }

    return orderRepo.findOne({ id: target.id });
}

async function findPrivateChatForCustomer(customerWechatId: string, agentIds: string[]): Promise<string> {
    if (!customerWechatId || agentIds.length === 0) return "";
    const privateChats = await chatRepo.find({ type: "single" });
    for (const pc of privateChats) {
        const pcMembers = await memberRepo.find({ chat_id: pc.id });
        const hasCustomer = pcMembers.some((m) => m.role === "customer" && m.wechat_id === customerWechatId);
        const hasAgent = pcMembers.some((m) => m.role === "agent" && agentIds.includes(m.wechat_id));
        if (hasCustomer && hasAgent) return pc.id;
    }
    return "";
}

/** 查会话对应的订单，没有就返回 null，不新建。群单为主键，私聊挂在 private_chat_id 上 */
export async function findOrderForChat(chatId: string): Promise<OrderEntity | null> {
    return (await orderRepo.findOne({ chat_id: chatId })) || (await orderRepo.findOne({ private_chat_id: chatId }));
}


export async function createOrderFromChat(chatId: string, orderName?: string): Promise<OrderEntity | null> {
    const chat = await chatRepo.findOne({ id: chatId });
    if (!chat) throw "chat not found";

    const existingByChat = await orderRepo.findOne({ chat_id: chatId });
    const existingByPrivate = await orderRepo.findOne({ private_chat_id: chatId });
    if (existingByChat || existingByPrivate) {
        return existingByChat || existingByPrivate;
    }

    const members = await memberRepo.find({ chat_id: chatId });
    const agentIds = [...new Set(members.filter((m) => m.role === "agent").map((m) => m.wechat_id))];
    const customer = members.find((m) => m.role === "customer");
    const snap = await snapshotRepo.findOne({ chat_id: chatId });
    const customerName = snap?.customer_name || customer?.name || "";
    const customerRemark = customer?.remark || "";

    const draftData = {
        [STANDARD_PLUGIN_ID]: {
            draft: {
                order_name: orderName || customerRemark || customerName || "",
                price: null,
                currency: null,
                customers: customer ? [{
                    id: nanoid(8),
                    name: customerName,
                    visa_type: null,
                    departure: null,
                    destination: null,
                }] : [],
                raw: null,
            },
        },
    };

    if (chat.type !== "group") {
        return insertOrderAndNotify({
            order_name: orderName || customerRemark || customerName || "",
            source: "wecom",
            chat_id: "",
            private_chat_id: chatId,
            customer_id: customer?.wechat_id || "",
            customer_name: customerName,
            customer_remark: customerRemark,
            agent_ids: agentIds,
            remarks: [],
            data: draftData,
            version: 1,
        });
    }

    let privateChatId = "";
    if (customer?.wechat_id) {
        privateChatId = await findPrivateChatForCustomer(customer.wechat_id, agentIds);
    }

    return insertOrderAndNotify({
        order_name: orderName || chat?.name || customerRemark || customerName || "",
        source: "wecom",
        chat_id: chatId,
        private_chat_id: privateChatId,
        customer_id: customer?.wechat_id || "",
        customer_name: customerName,
        customer_remark: customerRemark,
        agent_ids: agentIds,
        remarks: [],
        data: draftData,
        version: 1,
    });
}


export async function createManualOrder(input: {
    order_name?: string;
    customer_id?: string | null;
    customer_name?: string;
    source?: "email" | "manual";
}): Promise<OrderEntity> {
    let customerName = (input.customer_name || "").trim();
    let customerWechatId = "";

    if (input.customer_id) {
        const profile = await customerRepo.findOne({ id: input.customer_id });
        if (profile) {
            customerName = customerName || profile.name || "";
            customerWechatId = profile.wechat_id || "";
        }
    }
    if (!customerName) throw "customer_name or customer_id is required";

    const draftData = {
        [STANDARD_PLUGIN_ID]: {
            draft: {
                order_name: input.order_name || customerName,
                price: null,
                currency: null,
                customers: [{
                    id: nanoid(8),
                    customer_id: input.customer_id || null,
                    name: customerName,
                    visa_type: null,
                    departure: null,
                    destination: null,
                }],
                raw: null,
            },
        },
    };

    return insertOrderAndNotify({
        order_name: input.order_name || customerName,
        source: input.source || "manual",
        chat_id: "",
        private_chat_id: "",
        customer_id: customerWechatId,
        customer_name: customerName,
        customer_remark: "",
        agent_ids: [],
        remarks: [],
        data: draftData,
        version: 1,
    });
}


export async function cancelOrder(id: string, reason: string, by: string): Promise<OrderEntity | null> {
    const cur = await orderRepo.findOne({ id });
    if (!cur) throw "order not found";
    if (cur.cancelled_at) return cur;
    const trimmed = (reason || "").trim();
    if (!trimmed) throw "取消订单必须填写原因";

    await orderRepo.atomicPatch({ id }, (row) => {
        if (!row) return null;
        const remarks = [...(row.remarks || [])];
        remarks.push({
            id: nanoid(6),
            time: Date.now(),
            content: `【取消订单】${trimmed}${by ? `（${by}）` : ""}`,
            source: "manual",
        });
        return { cancelled_at: Date.now(), cancel_reason: trimmed, cancelled_by: by || "", remarks, version: row.version + 1 };
    });
    const order = await orderRepo.findOne({ id });
    if (order && order.cancelled_at) void tryAutomationEvent(id, "order_cancelled");
    return order;
}

export async function reopenOrder(id: string, reason: string, by: string): Promise<OrderEntity | null> {
    const cur = await orderRepo.findOne({ id });
    if (!cur) throw "order not found";
    if (!cur.cancelled_at) return cur;

    await orderRepo.atomicPatch({ id }, (row) => {
        if (!row) return null;
        const remarks = [...(row.remarks || [])];
        remarks.push({
            id: nanoid(6),
            time: Date.now(),
            content: `【恢复订单】${(reason || "").trim() || "未填原因"}${by ? `（${by}）` : ""}`,
            source: "manual",
        });
        return { cancelled_at: null, cancel_reason: null, cancelled_by: null, remarks, version: row.version + 1 };
    });
    const order = await orderRepo.findOne({ id });
    if (order && !order.cancelled_at) void tryAutomationEvent(id, "order_reopened");
    return order;
}


export async function setPluginData(orderId: string, pluginId: string, patch: Record<string, any>): Promise<void> {
    await orderRepo.atomicPatch({ id: orderId }, (row) => {
        if (!row) return null;
        const data = { ...(row.data || {}) };
        data[pluginId] = { ...(data[pluginId] || {}), ...patch };
        return { data };
    });
}

export async function updateCustomerRemark(orderId: string, customerRemark: string): Promise<OrderEntity | null> {
    await orderRepo.update({ id: orderId }, { customer_remark: customerRemark });
    return orderRepo.findOne({ id: orderId });
}

export async function setOrderVisaType(orderId: string, visaType: string): Promise<OrderEntity | null> {
    const value = String(visaType || "").trim();
    if (value && !getVisaType(value)) throw "未知的签证类型";
    await orderRepo.update({ id: orderId }, { visa_type: value });
    void tryAutomationEvent(orderId, "visa_type_changed");
    return orderRepo.findOne({ id: orderId });
}


export async function appendRemark(orderId: string, content: string, source: "auto" | "manual"): Promise<OrderEntity | null> {
    const trimmed = (content || "").trim();
    if (!trimmed) return orderRepo.findOne({ id: orderId });
    const entry: RemarkEntry = { id: nanoid(6), time: Date.now(), content: trimmed, source };
    await orderRepo.atomicPatch({ id: orderId }, (row) => {
        if (!row) return null;
        return { remarks: [...(row.remarks || []), entry] };
    });
    return orderRepo.findOne({ id: orderId });
}


export async function dispatchPluginAction(
    orderId: string,
    pluginId: string,
    action: string,
    payload: Record<string, any>,
): Promise<{ result: any; order: OrderEntity }> {
    const { ensurePluginsRegistered } = await import("./plugins/index");
    ensurePluginsRegistered();

    const order = await orderRepo.findOne({ id: orderId });
    if (!order) throw "order not found";
    const plugin = getOrderPlugin(pluginId);
    if (!plugin) throw `plugin not found: ${pluginId}`;
    const fn = plugin.actions?.[action];
    if (!fn) throw `action not found: ${pluginId}.${action}`;

    const gate = plugin.actionGates?.[action];
    if (gate?.at) {
        const { checkActionGate } = await import("./stage.service");
        const blocked = await checkActionGate(order, { at: gate.at, require: gate.require });
        if (blocked) throw blocked;
    }

    const ctx: PluginContext = {
        setPluginData: (pid, patch) => setPluginData(orderId, pid, patch),
        appendRemark: (content, source = "manual") => appendRemark(orderId, content, source).then(() => undefined),
    };
    const result = await fn(order, payload, ctx);
    const updated = (await orderRepo.findOne({ id: orderId })) || order;
    return { result, order: updated };
}


export async function runMessageHooks(order: OrderEntity, msg: ConversationEntity): Promise<void> {
    const { ensurePluginsRegistered } = await import("./plugins/index");
    ensurePluginsRegistered();

    for (const plugin of getEnabledOrderPlugins()) {
        if (!plugin.onMessage) continue;
        try {
            const result = await plugin.onMessage(order, msg);
            if (!result) continue;
            if (result.dataPatch) await setPluginData(order.id, plugin.manifest.id, result.dataPatch);
            if (result.remark) await appendRemark(order.id, result.remark, "auto");
        } catch (e) {
            console.error(`[order] plugin "${plugin.manifest.id}" onMessage failed:`, e);
        }
    }
    void tryAutomationEvent(order.id, "message_received");
}


async function resolveAgentNames(agentIds: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(agentIds.filter(Boolean))];
    const map = new Map<string, string>();
    if (unique.length === 0) return map;
    const accounts = await accountRepo.find({ wechat_id: { $in: unique } });
    for (const a of accounts) {
        if (a.wechat_id) map.set(a.wechat_id, a.name || a.wechat_id);
    }
    for (const id of unique) {
        if (map.has(id)) continue;
        if (isKnownAgent(id)) map.set(id, agentLabel(id));
        else if (AGENT_OPTIONS.some((a) => a.label === id)) map.set(id, id);
    }
    return map;
}

async function resolveApplicantsDetail(
    orders: OrderEntity[],
): Promise<Map<string, ApplicantDetail[]>> {
    const map = new Map<string, ApplicantDetail[]>();
    const profileIds = [
        ...new Set(orders.flatMap((o) => effectiveCustomers(o).map((c) => c.customer_id).filter(Boolean))),
    ] as string[];
    const profiles = profileIds.length > 0 ? await customerRepo.find({ id: { $in: profileIds } }) : [];
    const byProfile = new Map(profiles.map((p) => [p.id, p]));

    for (const order of orders) {
        const customers = effectiveCustomers(order);
        map.set(
            order.id,
            customers.map((c, i) => {
                const p = c.customer_id ? byProfile.get(c.customer_id) : undefined;
                return {
                    id: c.id,
                    seq: i + 1,
                    is_lead: i === 0,
                    customer_id: c.customer_id || null,
                    name: p?.name || c.name || "",
                    gender: p?.gender ?? null,
                    dob: p?.dob ?? null,
                    passport_no: p?.passport_no ?? null,
                    passport_expiry: p?.passport_expiry ?? null,
                    visa_country: (p as any)?.visa_country ?? null,
                    visa_type: c.visa_type ?? null,
                    departure: c.departure ?? null,
                    status: "active",
                    status_label: "在办",
                };
            }),
        );
    }
    return map;
}

async function resolveApplicantsSummaries(
    orders: OrderEntity[],
): Promise<Map<string, ApplicantSummary[]>> {
    const map = new Map<string, ApplicantSummary[]>();
    for (const order of orders) {
        map.set(
            order.id,
            effectiveCustomers(order).map((c) => ({
                id: c.id,
                name: c.name || "",
                status: "active",
                status_label: "在办",
            })),
        );
    }
    return map;
}

export async function toDTO(order: OrderEntity): Promise<OrderDTO> {
    const nameMap = await resolveAgentNames(order.agent_ids || []);
    const sumMap = await resolveApplicantsSummaries([order]);
    const detailMap = await resolveApplicantsDetail([order]);
    const evaluation = await computeStages(order);
    const accounts = await poolAccountRepo.find({ order_id: order.id });
    return new OrderDTO(order, {
        agent_names: (order.agent_ids || []).map((id) => nameMap.get(id) || id),
        applicants_summary: sumMap.get(order.id) || [],
        applicants_detail: detailMap.get(order.id) || [],
        stages: evaluation.stages,
        current_stage: evaluation.current,
        stages_done: evaluation.all_done,
        duration_ms: evaluation.duration_ms,
        alert: orderAlert(order, evaluation, accounts),
    });
}

export async function toDTOs(
    orders: OrderEntity[],
    withStages = false,
    evaluation?: {
        stageMap: Map<string, Awaited<ReturnType<typeof computeStages>>>;
        alerts: Map<string, OrderDTO["alert"]>;
    },
): Promise<OrderDTO[]> {
    const [nameMap, sumMap] = await Promise.all([
        resolveAgentNames(orders.flatMap((o) => o.agent_ids || [])),
        resolveApplicantsSummaries(orders),
    ]);
    let stageMap = evaluation?.stageMap || new Map<string, Awaited<ReturnType<typeof computeStages>>>();
    if (withStages && !evaluation) {
        const { evaluateOrderStagesBatch } = await import("./stage.service");
        stageMap = await evaluateOrderStagesBatch(orders);
    }
    const alerts = evaluation?.alerts;
    return orders.map(
        (o) => new OrderDTO(o, {
            agent_names: (o.agent_ids || []).map((id) => nameMap.get(id) || id),
            applicants_summary: sumMap.get(o.id) || [],
            applicants_detail: [],
            stages: withStages ? stageMap.get(o.id)?.stages : undefined,
            alert: alerts?.get(o.id),
            current_stage: stageMap.get(o.id)?.current ?? null,
            stages_done: stageMap.get(o.id)?.all_done ?? false,
            duration_ms: stageMap.get(o.id)?.duration_ms ?? null,
        }),
    );
}

async function computeStages(order: OrderEntity) {
    const { evaluateOrderStages } = await import("./stage.service");
    return evaluateOrderStages(order);
}

export async function getPublicOrderStatus(orderId: string) {
    const order = await findOne(orderId);
    if (!order) throw "order not found";

    const { evaluateOrderStages } = await import("./stage.service");
    const { visaProgressLabel } = await import("../../../shared/modules/account-pool/account-pool.entity");
    const stageEval = await evaluateOrderStages(order);

    const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
    const formLinks = (std.forms || [])
        .filter((f) => f.form_url)
        .map((f) => ({
            form_name: f.form_name,
            url: f.form_url || "",
            status: f.status,
        }));

    const confirmationRepo = Repository.instance<any>("Confirmation");
    const confirmations = await confirmationRepo.find({ order_id: order.id });
    const confirmationLinks = confirmations.map((c: any) => ({
        customer_name: c.customer_name || "",
        url: `/confirm/${c.id}`,
        signed: !!c.customer_signed_at,
    }));

    const accountPoolRepo = Repository.instance<any>("AccountPool");
    const accounts = await accountPoolRepo.find({ order_id: order.id });
    const visaStatus = accounts.map((a: any) => ({
        label: a.label || `账号 ${a.seq}`,
        status: a.visa_status || "submitted",
        progress: visaProgressLabel(a.visa_status),
    }));

    return {
        order_id: order.id,
        order_name: order.order_name || "",
        status: order.cancelled_at ? "cancelled" : stageEval.all_done ? "done" : "active",
        stages: stageEval.stages.map((s) => ({ id: s.id, label: s.label, state: s.state })),
        visa_status: visaStatus,
        form_links: formLinks,
        confirmation_links: confirmationLinks,
    };
}

export type BatchOrderAction =
    | "auto_allocate_accounts"
    | "auto_init_materials"
    | "auto_bind_forms"
    | "sync_visa_status"
    | "pack_materials";

const VALID_BATCH_ACTIONS = new Set<BatchOrderAction>([
    "auto_allocate_accounts",
    "auto_init_materials",
    "auto_bind_forms",
    "sync_visa_status",
    "pack_materials",
]);

export interface BatchOrderActionResult {
    total: number;
    succeeded: number;
    failed: number;
    results: Array<{ order_id: string; ok: boolean; message: string }>;
}

export async function batchRunOrderAction(
    orderIds: string[],
    action: BatchOrderAction,
): Promise<BatchOrderActionResult> {
    if (!VALID_BATCH_ACTIONS.has(action)) {
        throw `不支持的批量操作: ${action}`;
    }

    const ids = [
        ...new Set(
            (Array.isArray(orderIds) ? orderIds : [])
                .map((id) => String(id || "").trim())
                .filter(Boolean),
        ),
    ];

    if (ids.length === 0) {
        return { total: 0, succeeded: 0, failed: 0, results: [] };
    }

    const results: Array<{ order_id: string; ok: boolean; message: string }> = new Array(ids.length);
    let cursor = 0;
    const concurrency = Math.min(4, ids.length);

    const runOne = async (orderId: string): Promise<{ order_id: string; ok: boolean; message: string }> => {
        try {
            if (action === "auto_allocate_accounts") {
                const { autoAllocateAccountsForOrder } = await import("../account-pool/account-pool.service");
                const r = await autoAllocateAccountsForOrder(orderId);
                const msg = r.created > 0
                    ? `已分配 ${r.created} 个办签账号`
                    : (r.skipped_reason || "无需分配");
                return { order_id: orderId, ok: true, message: msg };
            }
            if (action === "auto_init_materials") {
                const { result } = await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "auto-init-materials", {});
                const initCount = Number(result?.initialized_customers || 0);
                const voucherCount = Number(result?.attached_vouchers || 0);
                const msg = initCount > 0 || voucherCount > 0
                    ? `初始化 ${initCount} 人材料${voucherCount > 0 ? `，挂接 ${voucherCount} 份凭证` : ""}`
                    : "材料清单已就绪";
                return { order_id: orderId, ok: true, message: msg };
            }
            if (action === "auto_bind_forms") {
                const { result } = await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "auto-bind-mike", {});
                const bound = Number(result?.bound ?? result?.matched ?? 0);
                const msg = bound > 0
                    ? `已自动绑定 ${bound} 份简表`
                    : (typeof result?.message === "string" && result.message ? result.message : "已完成简表匹配");
                return { order_id: orderId, ok: true, message: msg };
            }
            if (action === "sync_visa_status") {
                const { syncVisaStatusFromEmails } = await import("../account-pool/visa-status.service");
                const r = await syncVisaStatusFromEmails({ orderId, limit: 50 });
                return {
                    order_id: orderId,
                    ok: true,
                    message: `扫描 ${r.scanned_emails} 封，命中 ${r.matched_emails} 封，更新 ${r.updated_accounts} 个账号`,
                };
            }
            const { result } = await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "pack-materials", {});
            const fileCount = Number(result?.file_count || 0);
            return {
                order_id: orderId,
                ok: true,
                message: fileCount > 0 ? `已打包 ${fileCount} 份材料` : "材料包已生成",
            };
        } catch (err: any) {
            const message = typeof err === "string" ? err : (err?.message || String(err || "执行失败"));
            return { order_id: orderId, ok: false, message };
        }
    };

    const worker = async () => {
        while (true) {
            const idx = cursor++;
            if (idx >= ids.length) return;
            results[idx] = await runOne(ids[idx]);
        }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    let succeeded = 0;
    let failed = 0;
    for (const r of results) {
        if (r.ok) succeeded += 1;
        else failed += 1;
    }

    return {
        total: ids.length,
        succeeded,
        failed,
        results,
    };
}

/** 接收 VisaGo 上传的预约信 PDF：解析 VFS PDF 预约时间/申请人信息，按 ea_order_id 或护照号/姓名精准归单并推进至材料准备 */
export async function ingestVisagoAppointmentPdf(input: {
    ea_order_id?: string;
    visago_id?: string;
    filename: string;
    pdf_base64: string;
    position?: string;
    city?: string;
    passports?: Array<{ name_cn?: string; first_name?: string; last_name?: string; passport_number?: string }>;
}) {
    const rawB64 = String(input.pdf_base64 || "").replace(/^data:[^;]+;base64,/, "").trim();
    if (!rawB64) throw "pdf_base64 is required";
    const buf = Buffer.from(rawB64, "base64");
    const filename = input.filename || "appointment.pdf";

    const { parseVfsAppointmentPdf } = await import("../../lib/vfs-pdf");
    const { saveSurveyUpload } = await import("../survey/survey.service");
    const { emitEvent } = await import("../automation/automation.service");
    const Repository = (await import("../../lib/repository")).default;
    const { nanoid } = await import("nanoid");

    const parsed = parseVfsAppointmentPdf(buf);
    const saved = await saveSurveyUpload(filename, rawB64);
    const now = Date.now();
    const accRepo = Repository.instance<any>("AccountPool");

    const normName = (s: string) => s.replace(/[^A-Za-z]+/g, " ").trim().toUpperCase();
    const activeOrders = (await orderRepo.find({}, { limit: 1000 })).filter((o) => !o.cancelled_at && !o.delete_time);

    // 构造待匹配目标列表：优先来自 PDF 解析到的申请人，其次来自 VisaGo 传入的 passports
    const targets: Array<{
        order_id?: string;
        passport_no: string;
        name_pinyin: string;
        name_cn: string;
        appointment_time: string;
        city: string;
    }> = [];

    if (parsed.applicants.length > 0) {
        for (const a of parsed.applicants) {
            const pMatch = (input.passports || []).find(
                (p) => String(p.passport_number || "").replace(/\s+/g, "").toUpperCase() === a.passport_no,
            );
            targets.push({
                order_id: input.ea_order_id,
                passport_no: a.passport_no,
                name_pinyin: a.name,
                name_cn: String(pMatch?.name_cn || "").trim(),
                appointment_time: a.appointment_time || input.position || "",
                city: parsed.city || input.city || "",
            });
        }
    } else if ((input.passports || []).length > 0) {
        for (const p of input.passports || []) {
            targets.push({
                order_id: input.ea_order_id,
                passport_no: String(p.passport_number || "").replace(/\s+/g, "").toUpperCase(),
                name_pinyin: normName(`${p.first_name || ""} ${p.last_name || ""}`),
                name_cn: String(p.name_cn || "").trim(),
                appointment_time: input.position || "",
                city: parsed.city || input.city || "",
            });
        }
    } else if (input.ea_order_id) {
        targets.push({
            order_id: input.ea_order_id,
            passport_no: "",
            name_pinyin: "",
            name_cn: "",
            appointment_time: input.position || "",
            city: parsed.city || input.city || "",
        });
    }

    const matchedOrders: Array<{ order_id: string; order_name: string; actual_place: string; matched_by: string }> = [];
    const seenOrderIds = new Set<string>();

    for (const t of targets) {
        let hitOrder: OrderEntity | null = null;
        let hitCustomerId = "";
        let matchedBy = "";

        // 1. 优先按 ea_order_id 直达（单人单或直接关联单）
        if (t.order_id && targets.length === 1) {
            const direct = activeOrders.find((o) => o.id === t.order_id) || null;
            if (direct) {
                hitOrder = direct;
                matchedBy = "VisaGo 关联订单";
            }
        }

        // 2. 按护照号 / 姓名拼音 / 中文名精准匹配
        if (!hitOrder) {
            const pNo = t.passport_no;
            const nPin = normName(t.name_pinyin);
            const nParts = nPin.split(" ").filter(Boolean);
            const nRev = nParts.length >= 2 ? [...nParts].reverse().join(" ") : nPin;

            for (const o of activeOrders) {
                const std = (o.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
                for (const f of std.forms || []) {
                    const fields = f.extraction?.fields || {};
                    const fp = String(fields.passport_no || "").replace(/\s+/g, "").toUpperCase();
                    if (pNo && fp && fp === pNo) {
                        hitOrder = o;
                        hitCustomerId = f.customer_id;
                        matchedBy = `护照号 ${pNo}`;
                        break;
                    }
                    const sn = normName(String(fields.surname_pinyin || ""));
                    const gn = normName(String(fields.givenname_pinyin || ""));
                    const full1 = [gn, sn].filter(Boolean).join(" ");
                    const full2 = [sn, gn].filter(Boolean).join(" ");
                    if (nPin && ((full1 && (full1 === nPin || full1 === nRev)) || (full2 && (full2 === nPin || full2 === nRev)))) {
                        hitOrder = o;
                        hitCustomerId = f.customer_id;
                        matchedBy = `姓名拼音 ${t.name_pinyin}`;
                        break;
                    }
                }
                if (hitOrder) break;
                if (t.name_cn) {
                    const custs = effectiveCustomers(o);
                    const hitC = custs.find((c) => String(c.name || "").trim() === t.name_cn);
                    if (hitC) {
                        hitOrder = o;
                        hitCustomerId = hitC.id;
                        matchedBy = `中文姓名 ${t.name_cn}`;
                        break;
                    }
                }
            }
        }

        // 兜底：如果仍未按人匹配到，但传了 ea_order_id，归到 ea_order_id
        if (!hitOrder && t.order_id) {
            const direct = activeOrders.find((o) => o.id === t.order_id) || null;
            if (direct) {
                hitOrder = direct;
                matchedBy = "VisaGo 关联订单";
            }
        }

        if (!hitOrder) continue;
        const alreadyProcessedOrder = seenOrderIds.has(hitOrder.id);
        seenOrderIds.add(hitOrder.id);

        const actualPlace = t.appointment_time
            ? (t.city && !t.appointment_time.includes(t.city) ? `${t.appointment_time} ${t.city}` : t.appointment_time)
            : (t.city || "已上传预约信");

        const voucher = {
            file_id: nanoid(8),
            filename,
            storage_name: saved.url,
            content_type: "application/pdf",
            upload_time: now,
        };

        const orderAccounts = await accRepo.find({ order_id: hitOrder.id }, { limit: 100 });
        const centerAcct = orderAccounts.find(
            (a: any) => !a.archived && (a.platforms || []).some((p: string) => p === "vfs" || p === "tls" || p === "bls" || p === "es"),
        );
        const customers = effectiveCustomers(hitOrder);
        const cust = customers.find((c) => c.id === hitCustomerId) || customers[0];

        if (!centerAcct) {
            await accRepo.insert({
                id: nanoid(8),
                create_time: now,
                update_time: now,
                delete_time: null,
                order_id: hitOrder.id,
                seq: orderAccounts.length + 1,
                label: `${cust?.destination || "VFS"} 签证中心`,
                email: "",
                mailbox_id: null,
                mailbox_labels: [],
                grant_end_time: null,
                password: "",
                customer_ids: hitCustomerId ? [hitCustomerId] : customers.map((c) => c.id),
                platforms: ["vfs"],
                departure: cust?.departure || "",
                destination: cust?.destination || "",
                archived: false,
                archived_reason: null,
                fv_numbers: {},
                tls_links: [],
                expected_place: "",
                actual_place: actualPlace,
                vouchers: [],
                appointment_vouchers: [voucher],
                visa_status: "pending",
                remark: `VisaGo 上传预约信自动同步（${input.visago_id || parsed.group_urn || ""}）`,
                error: null,
                task_id: null,
                registered_time: now,
                version: 1,
            });
        } else {
            const existingVouchers = centerAcct.appointment_vouchers || [];
            const nextVouchers = existingVouchers.some((v: any) => v.filename === filename)
                ? existingVouchers
                : [...existingVouchers, voucher];
            const prevCids: string[] = Array.isArray(centerAcct.customer_ids) ? centerAcct.customer_ids : [];
            const nextCids = hitCustomerId && !prevCids.includes(hitCustomerId) ? [...prevCids, hitCustomerId] : prevCids;
            await accRepo.update(
                { id: centerAcct.id },
                {
                    customer_ids: nextCids,
                    actual_place: actualPlace,
                    appointment_vouchers: nextVouchers,
                    update_time: now,
                },
            );
        }

        void emitEvent({
            type: "appointment.booked",
            source: "visago",
            order_id: hitOrder.id,
            dedupe_key: `appt:${hitOrder.id}:${actualPlace}`,
            payload: { order_id: hitOrder.id, actual_place: actualPlace },
        }).catch(() => {});

        if (!alreadyProcessedOrder) {
            await appendRemark(
                hitOrder.id,
                `[VisaGo 预约信同步] 收到上传的预约信 ${filename}（按${matchedBy}匹配），已自动写入预约时间「${actualPlace}」并挂接 PDF`,
                "auto",
            ).catch(() => {});

            await ensureFormOrWaiveOnAppointment(hitOrder.id).catch(() => {});

            matchedOrders.push({
                order_id: hitOrder.id,
                order_name: hitOrder.order_name || "",
                actual_place: actualPlace,
                matched_by: matchedBy,
            });
        }
    }

    void emitEvent({
        type: "visago.appointment_uploaded",
        source: "visago",
        order_id: matchedOrders[0]?.order_id || input.ea_order_id || null,
        payload: {
            visago_id: input.visago_id || "",
            filename,
            pdf_url: saved.url,
            parsed_applicants: parsed.applicants.length,
            matched_orders: matchedOrders,
        },
    }).catch(() => {});

    return {
        matched_orders: matchedOrders,
        parsed_applicants: parsed.applicants.length,
        pdf_url: saved.url,
    };
}

/** 已有预约信时：先尝试从内置简表库读取并绑定表单；确实查不到有效表单时再自动跳过「表单收集」 */
export async function ensureFormOrWaiveOnAppointment(orderId: string): Promise<{ action: "already_done" | "bound" | "waived" }> {
    const order = await findOne(orderId);
    if (!order) return { action: "already_done" };
    const { evaluateOrderStages } = await import("./stage.service");
    const before = await evaluateOrderStages(order);
    const fcBefore = before.stages.find((s) => s.id === "form_collection");
    if (!fcBefore || fcBefore.state === "done" || fcBefore.state === "skipped") {
        return { action: "already_done" };
    }

    // 1. 先尝试自动匹配并读取已有简表
    try {
        await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "auto-bind-mike", { only_missing: true });
    } catch {
        // ignore bind failure, fall through to re-check
    }

    const reloaded = await findOne(orderId);
    if (!reloaded) return { action: "already_done" };
    const after = await evaluateOrderStages(reloaded);
    const fcAfter = after.stages.find((s) => s.id === "form_collection");
    if (fcAfter && (fcAfter.state === "done" || fcAfter.state === "skipped")) {
        return { action: "bound" };
    }

    // 2. 确实查不到表单记录，自动跳过表单收集
    await dispatchPluginAction(orderId, STANDARD_PLUGIN_ID, "waive-stage", {
        stage: "form_collection",
        reason: "已有预约信（暂未查到简表记录，自动跳过）",
        by: "系统",
    });
    return { action: "waived" };
}

export interface OrderNextAction {
    action_key: string;
    label: string;
    urgency: "high" | "medium" | "low";
    reason: string;
    stage_id?: string;
    batch_action?: BatchOrderAction;
}

export interface OrderNextActionsResult {
    order_id: string;
    current_stage: string | null;
    actions: OrderNextAction[];
    ai_follow_up: string | null;
}

export async function computeOrderNextActions(
    orderId: string,
    opts?: { withAi?: boolean },
): Promise<OrderNextActionsResult> {
    const order = await findOne(orderId);
    if (!order) throw "order not found";

    const [{ evaluateOrderStages }, rawAccounts] = await Promise.all([
        import("./stage.service"),
        Repository.instance<any>("AccountPool").find({ order_id: order.id }, { limit: 100 }),
    ]);

    const accounts = rawAccounts || [];
    const stageEval = await evaluateOrderStages(order, { accounts });
    const activeAccounts = accounts.filter((a: any) => !a.archived && !a.delete_time);

    const actions: OrderNextAction[] = [];

    // 1. 使馆/邮件紧急预警
    const alertReasons: string[] = [];
    for (const acc of activeAccounts) {
        const alert = acc.visa_alert;
        const msg = typeof alert === "string" ? alert.trim() : String(alert?.message || "").trim();
        if (msg && !alertReasons.includes(msg)) {
            alertReasons.push(msg);
        }
    }
    if (alertReasons.length > 0) {
        actions.push({
            action_key: "handle_visa_alert",
            label: "处理使馆紧急预警",
            urgency: "high",
            reason: alertReasons.join("；"),
            stage_id: "visa_status",
        });
    }

    const currentStage = stageEval.current;

    if (!stageEval.all_done) {
        // 2. 表单收集
        if (currentStage === "form_collection") {
            actions.push({
                action_key: "auto_bind_forms",
                label: "自动检索并绑定客户表单",
                urgency: "medium",
                reason: "存在尚未绑定/提交的客户表单",
                stage_id: "form_collection",
                batch_action: "auto_bind_forms",
            });
        }

        // 3. 信息确认
        if (currentStage === "info_confirmation") {
            actions.push({
                action_key: "follow_confirmation",
                label: "跟进客户签署确认单",
                urgency: "medium",
                reason: "确认单尚未全部回签",
                stage_id: "info_confirmation",
            });
        }

        // 4. 账号分配
        if (currentStage === "account_allocation") {
            actions.push({
                action_key: "auto_allocate_accounts",
                label: "自动分配办签账号",
                urgency: "medium",
                reason: "存在客户尚未分配办签账号",
                stage_id: "account_allocation",
                batch_action: "auto_allocate_accounts",
            });
        }

        // 5. 材料准备
        if (currentStage) {
            const now = Date.now();
            const today = new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);
            const todayStartMs = Date.parse(`${today}T00:00:00Z`);
            let minDaysLeft: number | null = null;
            for (const acc of activeAccounts) {
                const m = String(acc.actual_place || "").match(/(\d{4}-\d{2}-\d{2})/);
                if (!m) continue;
                const apptMs = Date.parse(`${m[1]}T00:00:00Z`);
                if (!Number.isFinite(apptMs)) continue;
                const daysLeft = Math.floor((apptMs - todayStartMs) / 86_400_000);
                if (daysLeft >= 0 && daysLeft <= 5) {
                    if (minDaysLeft === null || daysLeft < minDaysLeft) {
                        minDaysLeft = daysLeft;
                    }
                }
            }

            const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = effectiveCustomers(order);
            const matsByCustomer = std.materials_by_customer || {};
            const allItems = customers.flatMap((c) => matsByCustomer[c.id] || []);
            const materialsInitialized =
                customers.length > 0 && customers.every((c) => (matsByCustomer[c.id] || []).length > 0);
            const materialsAllReady =
                materialsInitialized && allItems.length > 0 && allItems.every((it) => it.status === "ready" && !it.needs_replacement);

            if (currentStage === "materials" && minDaysLeft !== null && !materialsAllReady) {
                actions.push({
                    action_key: "urgent_materials",
                    label: "临近递签，立即核对材料",
                    urgency: "high",
                    reason: `距递签仅剩 ${minDaysLeft} 天且材料未齐备`,
                    stage_id: "materials",
                });
            } else if (currentStage === "materials" && !materialsInitialized) {
                actions.push({
                    action_key: "auto_init_materials",
                    label: "初始化默认材料清单",
                    urgency: "medium",
                    reason: "尚未初始化材料清单",
                    stage_id: "materials",
                    batch_action: "auto_init_materials",
                });
            } else if (materialsAllReady && allItems.some((it) => it.file_url) && !std.materials_zip_url) {
                actions.push({
                    action_key: "pack_materials",
                    label: "打包材料并推送 VisaGo",
                    urgency: "medium",
                    reason: "材料已齐备，可一键打包推送给客户",
                    stage_id: "materials",
                    batch_action: "pack_materials",
                });
            }
        }

        // 6. 预约 / 签证状态
        if (currentStage === "appointment" || currentStage === "visa_status") {
            actions.push({
                action_key: "sync_visa_status",
                label: "同步最新签证/预约邮件",
                urgency: "low",
                reason: "主动拉取邮箱检查预约信或签证进度更新",
                stage_id: currentStage,
                batch_action: "sync_visa_status",
            });
        }
    }

    let aiFollowUp: string | null = null;
    if (opts?.withAi) {
        try {
            const { isLlmConfigured, llmChat } = await import("../../lib/llm");
            if (isLlmConfigured()) {
                const customerNames =
                    effectiveCustomers(order)
                        .map((c) => String(c.name || "").trim())
                        .filter(Boolean)
                        .join("、") ||
                    order.customer_name ||
                    order.order_name ||
                    "客户";
                const stageLabel =
                    stageEval.stages.find((s) => s.id === currentStage)?.label || currentStage || "办理中";
                const topReason = actions[0]?.reason || "订单正在正常推进中";
                const prompt = `你是专业、热情且高效的签证客服，请为企业微信群/私聊起草一条简短礼貌的中文跟进消息（80~140字，不要用 Markdown 标题或多余格式，可直接复制发送）。\n客户姓名：${customerNames}\n当前阶段：${stageLabel}\n待办事项/原因：${topReason}`;
                const draft = await llmChat([{ role: "user", content: prompt }], {
                    maxTokens: 300,
                    temperature: 0.4,
                });
                if (draft && draft.trim()) {
                    aiFollowUp = draft.trim();
                }
            }
        } catch {
            aiFollowUp = null;
        }
    }

    return {
        order_id: orderId,
        current_stage: currentStage || null,
        actions,
        ai_follow_up: aiFollowUp,
    };
}
