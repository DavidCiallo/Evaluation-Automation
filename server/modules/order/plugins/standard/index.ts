import { nanoid } from "nanoid";
import Repository from "../../../../lib/repository";
import type { OrderEntity } from "../../../../../shared/modules/order/order.entity";
import type { AccountEntity } from "../../../../../shared/modules/account/account.entity";
import type { CustomerEntity } from "../../../../../shared/modules/customer/customer.entity";
import type { ConversationEntity } from "../../../../../shared/modules/conversation/conversation.entity";
import type { IntentDraftData } from "../../../../../shared/modules/intent/intent.interface";
import type { ServerOrderPlugin, PluginMessageResult, PluginContext } from "../../plugin-registry";
import { agentLabel, isKnownAgent } from "../../../../../shared/modules/case/case.entity";
import {
    standardManifest,
    STANDARD_PLUGIN_ID,
    effectiveCustomers,
    buildDefaultMaterialItems,
    type OrderCustomerInfo,
    type OrderInfoDraft,
    type OrderInfoConfirmed,
    type OrderMaterialItem,
    type FormAssignment,
    type StandardPluginData,
} from "../../../../../shared/modules/order/plugins/standard.manifest";
import { extractDraft, detectRemarkUpdates, loadRecentMessages, hasIntentSignal } from "../../../intent/intent.service";
import { getFormProvider, listAllForms, type FormDataItem } from "../../../../lib/form-providers";
import { claimSubmission } from "../../../form/mike-ingest";
import { checkFormAssignment, refreshFormExtractions, type FormCheckResult } from "../../../form/form-check";
import { REQUIRED_FORM_FIELDS, REQUIRED_FORM_FIELD_LABEL } from "./form-ai";
import { ORDER_STAGES, type OrderStageId } from "../../../../../shared/modules/order/stage";
import { getStageWaivers } from "../../stage.service";

const accountRepo: Repository<AccountEntity> = Repository.instance("Account");
const customerRepo: Repository<CustomerEntity> = Repository.instance("Customer");

async function resolveCustomerIdByName(name: string): Promise<string | null> {
    const q = name.trim().toLowerCase();
    if (!q) return null;
    const all = await customerRepo.findAllIgnoreDelete();
    const hit = all.find((c: any) => (c.name || "").trim().toLowerCase() === q);
    if (hit?.id) return hit.id;
    const created = await customerRepo.insert({
        name: name.trim(),
        gender: null,
        dob: null,
        passport_no: null,
        passport_expiry: null,
        phone: null,
        email: null,
        wechat_id: null,
        remark: "",
        source: "manual",
    });
    return created.id;
}

function extractionToDraft(ex: IntentDraftData, orderName: string): OrderInfoDraft {
    const customer: OrderCustomerInfo = {
        id: nanoid(8),
        name: "",
        visa_type: ex.visa_type || null,
        departure: ex.departure || null,
        destination: ex.destination || ex.visa_country || null,
    };
    return {
        order_name: orderName || null,
        price: null,
        currency: null,
        customers: [customer],
        raw: ex,
    };
}

function migrateLegacyDraft(std: StandardPluginData, orderName: string): OrderInfoDraft | null {
    const legacy = std.draft as any;
    if (!legacy) return null;
    if (Array.isArray(legacy.customers)) return legacy as OrderInfoDraft;
    const legacyContent = legacy.content as string | undefined;
    let destination = legacy.destination || null;
    let visaType = legacy.type || null;
    if (legacyContent) {
        const destMatch = legacyContent.match(/目的地[：:]\s*(.+)/);
        if (destMatch) destination = destMatch[1].trim();
        const typeMatch = legacyContent.match(/签证类型[：:]\s*(.+)/);
        if (typeMatch) visaType = typeMatch[1].trim();
    }
    const customer: OrderCustomerInfo = {
        id: nanoid(8),
        name: "",
        visa_type: visaType,
        departure: legacy.departure || null,
        destination,
    };
    return {
        order_name: orderName || null,
        price: legacy.price ?? null,
        currency: legacy.currency ?? null,
        customers: [customer],
        raw: legacy.raw || null,
    };
}

function migrateLegacyConfirmed(std: StandardPluginData): OrderInfoConfirmed | null {
    const legacy = std.confirmed as any;
    if (!legacy) return null;
    if (Array.isArray(legacy.customers)) return legacy as OrderInfoConfirmed;
    const legacyContent = (legacy as any).content as string | undefined;
    let destination = legacy.destination || null;
    let visaType = legacy.type || null;
    if (legacyContent) {
        const destMatch = legacyContent.match(/目的地[：:]\s*(.+)/);
        if (destMatch) destination = destMatch[1].trim();
        const typeMatch = legacyContent.match(/签证类型[：:]\s*(.+)/);
        if (typeMatch) visaType = typeMatch[1].trim();
    }
    const customer: OrderCustomerInfo = {
        id: nanoid(8),
        name: "",
        visa_type: visaType,
        departure: legacy.departure || null,
        destination,
    };
    return {
        order_name: "",
        price: legacy.price ?? null,
        currency: legacy.currency ?? null,
        customers: [customer],
    };
}

async function resolveAgentNames(agentIds: string[]): Promise<string[]> {
    const unique = [...new Set((agentIds || []).filter(Boolean))];
    if (unique.length === 0) return [];
    const accounts = await accountRepo.find({ wechat_id: { $in: unique } });
    const map = new Map<string, string>();
    for (const a of accounts) if (a.wechat_id) map.set(a.wechat_id, a.name || a.wechat_id);
    for (const id of unique) if (!map.has(id) && isKnownAgent(id)) map.set(id, agentLabel(id));
    return unique.map((id) => map.get(id) || id);
}

function fmtDate(ts: number | null | undefined): string {
    if (!ts) return "—";
    return new Date(ts).toLocaleDateString("zh-CN");
}

async function buildContract(order: OrderEntity): Promise<{ content: string; filename: string }> {
    const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
    const draft = migrateLegacyDraft(std, order.order_name);
    const confirmed = migrateLegacyConfirmed(std) || undefined;
    const source = confirmed || (draft ? {
        order_name: draft.order_name || order.order_name || "",
        price: draft.price,
        customers: draft.customers,
    } : undefined);

    const agentNames = await resolveAgentNames(order.agent_ids || []);
    const remarks = (order.remarks || []).map((r) => `- ${r.content}`).join("\n") || "（无）";

    const customerLines = (source?.customers || []).map((c, i) =>
        `- **客户${source!.customers.length > 1 ? (i + 1) : ""}**：${c.name || "—"} | 签证类型：${c.visa_type || "—"} | 出发地：${c.departure || "—"} | 目的地：${c.destination || "—"}`
    ).join("\n") || "—";

    const content = `# 签证服务合同

**订单编号**：${order.id}
**订单名称**：${source?.order_name || order.order_name || "—"}
**经办客服**：${agentNames.join("、") || "—"}
**生成日期**：${fmtDate(Date.now())}

## 一、服务内容

${customerLines}

**订单价格**：${source?.price != null ? `¥${source.price}` : "—"}

## 二、备注

${remarks}

## 三、说明

本合同由系统根据订单信息自动生成，最终以双方确认为准。

---

客户签字：__________________      客服签字：__________________

日期：__________________        日期：__________________
`;
    return { content, filename: `contract_${order.id}.md` };
}

export const standardOrderPlugin: ServerOrderPlugin = {
    manifest: standardManifest,

    automationLinks: (order) => {
        const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
        return (std.forms || []).map((f) => f.item_id).filter((x): x is string => Boolean(x));
    },

    actions: {
        "edit-order-info": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const draft = migrateLegacyDraft(std, order.order_name);
            const raw = Array.isArray(payload?.customers) ? payload.customers : (draft?.customers || []);

            const customers: OrderCustomerInfo[] = [];
            for (const c of raw) {
                let customerId = c?.customer_id || null;
                const name = String(c?.name || "").trim();
                if (!customerId && name) {
                    customerId = await resolveCustomerIdByName(name);
                }
                customers.push({
                    id: c?.id || nanoid(8),
                    customer_id: customerId,
                    name,
                    visa_type: c?.visa_type ?? null,
                    departure: c?.departure ?? null,
                    destination: c?.destination ?? null,
                });
            }

            if (customers.length === 0) throw "请至少保留一位客户";
            if (customers.some((c) => !c.name)) throw "每位客户都必须有姓名";
            if (payload?.price != null && (!Number.isFinite(Number(payload.price)) || Number(payload.price) < 0)) {
                throw "订单价格必须是非负数字";
            }

            const next: OrderInfoDraft = {
                order_name: payload?.order_name ?? draft?.order_name ?? order.order_name ?? "",
                price: "price" in (payload || {}) ? payload.price : (draft?.price ?? null),
                currency: "currency" in (payload || {}) ? payload.currency : (draft?.currency ?? null),
                customers,
                raw: draft?.raw ?? null,
            };
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { draft: next });
            // 订单名同时是列表和页头显示的字段，改完要回写顶层，否则两处对不上
            if (next.order_name && next.order_name !== order.order_name) {
                const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
                await orderRepo.update({ id: order.id }, { order_name: next.order_name });
            }
            return { draft: next };
        },

        "list-customers": async () => {
            const all = await customerRepo.findAllIgnoreDelete();
            const list = all
                .filter((c: any) => !c?.delete_time)
                .map((c: any) => ({
                    id: c.id,
                    name: c.name || "",
                    passport_no: c.passport_no ?? null,
                    phone: c.phone ?? null,
                }))
                .sort((a: any, b: any) => String(a.name).localeCompare(String(b.name), "zh-CN"));
            return { list };
        },

        "generate-contract": async (order: OrderEntity) => {
            return buildContract(order);
        },

        "search-form-submissions": async (order: OrderEntity, payload: any) => {
            if (!payload?.form_name || !payload?.customer_id) throw "form_name and customer_id are required";
            const providerDef = getFormProvider(payload.provider || "mike");
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const customerName = customers.find((c) => c.id === payload.customer_id)?.name || "";
            const listed = await providerDef.listMatches({ form_key: payload.form_name, customer_name: customerName });
            const matches = listed.matches;
            let suggested: string | null = null;
            if (matches.length > 0 && !listed.fallback) {
                const anchor = order.create_time || Date.now();
                suggested = matches.reduce((best, cur) =>
                    Math.abs(cur.submit_time - anchor) < Math.abs(best.submit_time - anchor) ? cur : best,
                ).key;
            }
            return { matches, suggested, customer_name: customerName, fallback: !!listed.fallback };
        },

        "assign-form": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.form_name || !payload?.customer_id) throw "form_name and customer_id are required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const forms = std.forms || [];
            const providerDef = getFormProvider(payload.provider);

            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const customer = customers.find((c) => c.id === payload.customer_id);
            if (!customer) throw "所选客户不属于本订单，请从订单信息的客户名单中选择";
            if (forms.some((f) => f.customer_id === payload.customer_id && f.form_name === payload.form_name)) {
                throw "该客户已分配此表单";
            }
            const customerName = customer?.name || "";

            const created = await providerDef.createAssignment({
                form_key: payload.form_name,
                customer_name: customerName,
                submission_key: payload.submission_key || null,
                order_create_time: order.create_time,
            });

            const assignment: FormAssignment = {
                id: nanoid(8),
                form_name: payload.form_name,
                form_url: created.url,
                customer_id: payload.customer_id,
                status: created.completed ? "completed" : "sent",
                provider: providerDef.id,
                item_id: created.external_id || undefined,
                code: created.code || undefined,
                completed_time: created.completed_time || undefined,
                matched_name: created.matched_name,
            };
            const nextForms = [...forms, assignment];
            if (providerDef.id === "mike" && created.external_id) {
                await claimSubmission(created.external_id, assignment.id).catch(() => {});
            }
            // 阶段评估只读落库的识别结果，绑完不立刻识别就会一直停在「尚未识别」
            if (assignment.status === "completed") {
                const { forms: checked } = await refreshFormExtractions(customers, nextForms);
                await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: checked });
                return { assignment: checked.find((f) => f.id === assignment.id) || assignment };
            }
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: nextForms });
            return { assignment };
        },

        "search-mike-submissions": async (_order: OrderEntity, payload: any) => {
            const { mikeClient } = await import("../../../../lib/mike-client");
            if (!mikeClient.isConfigured()) return { list: [], live: false };
            const kw = String(payload?.keyword || "").trim();
            try {
                const { list } = await mikeClient.getSubmissions({ keyword: kw || undefined, limit: Number(payload?.limit) || 50 });
                return { list, live: true };
            } catch {
                const submissionRepo: Repository<any> = Repository.instance("Submission");
                const all = await submissionRepo.find({});
                const filtered = kw
                    ? all.filter((s: any) => (s.submitter_name || "").includes(kw) || (s.form_name || "").includes(kw))
                    : all;
                return { list: filtered.slice(0, Number(payload?.limit) || 50), live: false };
            }
        },

        "link-mike-submission": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.form_id || !payload?.submission_key) throw "form_id and submission_key are required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const forms = std.forms || [];
            const form = forms.find((f) => f.id === payload.form_id);
            if (!form) throw "form assignment not found";
            if (form.provider !== "mike") throw "link-mike-submission only applies to mike forms";
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const customer = customers.find((c) => c.id === form.customer_id);
            if (!customer) throw "该表单关联的客户已不在订单客户名单中，无法校验内容";

            const submitTime = Number(payload.submit_time) || 0;
            const updatedForms = forms.map((f) =>
                f.id === payload.form_id
                    ? {
                          ...f,
                          item_id: String(payload.submission_key),
                          status: "completed" as const,
                          completed_time: submitTime || Date.now(),
                          matched_name: payload.submitter_name || f.matched_name || null,
                      }
                    : f,
            );
            await claimSubmission(String(payload.submission_key), form.id).catch(() => {});
            const linked = updatedForms.find((f) => f.id === form.id)!;
            const check = await checkFormAssignment(linked, customer);
            const checked = updatedForms.map((f) => (f.id === form.id ? { ...f, extraction: check.extraction } : f));
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: checked });
            return { forms: checked, valid: check.ok, reason: check.reason };
        },

        "auto-bind-mike": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const { mikeClient } = await import("../../../../lib/mike-client");
            if (!mikeClient.isConfigured()) return { bound: [], skipped: [], reason: "not_configured" };

            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const forms = std.forms || [];
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            if (customers.length === 0) return { bound: [], skipped: [], reason: "no_customers" };

            const onlyMissing = payload?.only_missing !== false;
            const boundIds = new Set(
                forms.filter((f) => f.provider === "mike").map((f) => f.customer_id),
            );

            const added: FormAssignment[] = [];
            const skipped: string[] = [];
            for (const c of customers) {
                const name = (c.name || "").trim();
                if (!name) continue;
                if (onlyMissing && boundIds.has(c.id)) { skipped.push(name); continue; }
                let hit: any = null;
                try {
                    hit = (await mikeClient.findSubmissionsByNameAnyForm(name))[0] || null;
                } catch {
                    continue;
                }
                if (!hit) { skipped.push(name); continue; }
                if (forms.some((f) => f.provider === "mike" && f.item_id === hit.key)) continue;
                added.push({
                    id: nanoid(8),
                    form_name: hit.form_name || "",
                    form_url: "",
                    customer_id: c.id,
                    status: "completed",
                    provider: "mike",
                    item_id: hit.key,
                    completed_time: hit.submit_time || undefined,
                    bound_time: Date.now(),
                    matched_name: hit.submitter_name || null,
                });
                boundIds.add(c.id);
            }

            if (added.length > 0) {
                await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: [...forms, ...added] });
                for (const a of added) {
                    if (a.item_id) await claimSubmission(a.item_id, a.id).catch(() => {});
                }
                const { forms: checked } = await refreshFormExtractions(customers, [...forms, ...added]);
                await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: checked });
            } else if (forms.some((f) => f.status === "completed" && (!f.extraction || f.extraction.error))) {
                const { forms: checked } = await refreshFormExtractions(customers, forms);
                await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: checked });
            }
            return { bound: added, skipped };
        },

        "list-forms": async () => {            const { forms, errors } = await listAllForms();
            return { forms, errors };
        },

        "update-form-status": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.form_id || !payload?.status) throw "form_id and status are required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const nextForms = (std.forms || []).map((f) =>
                f.id === payload.form_id ? { ...f, status: payload.status } : f
            );
            if (payload.status === "completed") {
                const customers = std.draft?.customers || std.confirmed?.customers || [];
                const { forms: checked } = await refreshFormExtractions(customers, nextForms);
                await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: checked });
                return { forms: checked };
            }
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: nextForms });
            return { forms: nextForms };
        },

        "check-form-completion": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.form_id) throw "form_id is required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const forms = std.forms || [];
            const form = forms.find((f) => f.id === payload.form_id);
            if (!form) throw "form assignment not found";

            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const customerName = customers.find((c) => c.id === form.customer_id)?.name || "";
            const providerDef = getFormProvider(form.provider);
            const re = await providerDef.recheck({ form_key: form.form_name, external_id: form.item_id || null, code: form.code || null, customer_name: customerName });

            const updatedForms = forms.map((f) => {
                if (f.id !== payload.form_id) return f;
                return {
                    ...f,
                    status: re.completed ? ("completed" as const) : f.status,
                    completed_time: re.completed ? (re.completed_time || Date.now()) : f.completed_time,
                    item_id: re.external_id || f.item_id,
                    matched_name: re.matched_name ?? f.matched_name,
                };
            });
            let finalForms = updatedForms;
            let check: FormCheckResult | null = null;
            if (re.completed) {
                const checked = await refreshFormExtractions(customers, updatedForms);
                finalForms = checked.forms;
                check = checked.byCustomer.get(form.customer_id)?.result ?? null;
            }
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: finalForms });
            return {
                completed: re.completed,
                completedTime: re.completed ? re.completed_time || Date.now() : null,
                valid: check ? check.ok : null,
                reason: check ? check.reason : null,
            };
        },

        /** 识别不出或没有的必备项，允许人工补；补完直接盖掉落库的识别结果 */
        "override-form-fields": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.form_id) throw "form_id is required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const forms = std.forms || [];
            const form = forms.find((f) => f.id === payload.form_id);
            if (!form) throw "form assignment not found";

            const input = (payload.fields || {}) as Record<string, any>;
            const prev = form.extraction;
            const fields: Record<string, string> = { ...((prev?.fields as Record<string, string> | undefined) || {}) };
            const originals: Record<string, string> = { ...(prev?.original_fields || {}) };
            for (const key of REQUIRED_FORM_FIELDS) {
                if (!(key in input)) continue;
                const value = String(input[key] ?? "").trim();
                const before = fields[key] || "";
                if (value === before) continue;
                // 第一次改某个字段时记下原值，之后再用作界面上的划线对比
                if (!(key in originals)) originals[key] = before;
                if (value) fields[key] = value;
                else delete fields[key];
            }
            for (const key of Object.keys(originals)) {
                if ((fields[key] || "") === originals[key]) delete originals[key];
            }

            // 必备项之外，任意原始字段也能改：按字段名覆盖，确认单正文直接用改后的值
            const fieldOverrides: Record<string, { from: string; to: string }> = {
                ...((prev?.field_overrides as Record<string, { from: string; to: string }> | undefined) || {}),
            };
            for (const item of Array.isArray(payload?.raw_overrides) ? payload.raw_overrides : []) {
                const name = String(item?.name || "").trim();
                if (!name) continue;
                const from = String(item?.from ?? "");
                const to = String(item?.to ?? "").trim();
                if (to === from) delete fieldOverrides[name];
                else fieldOverrides[name] = { from, to };
            }

            const missing = REQUIRED_FORM_FIELDS.filter((k) => !String(fields[k] ?? "").trim()).map(
                (k) => REQUIRED_FORM_FIELD_LABEL[k],
            );
            const extraction = {
                fields,
                filled_count: Math.max(prev?.filled_count || 0, Object.keys(fields).length),
                min_items: prev?.min_items || 20,
                missing,
                checked_time: Date.now(),
                error: null,
                overridden: Object.keys(originals).length > 0 || Object.keys(fieldOverrides).length > 0,
                original_fields: originals,
                field_overrides: fieldOverrides,
            };
            const next = forms.map((f) => (f.id === form.id ? { ...f, extraction } : f));
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: next });
            return { extraction };
        },

        "get-form-data": async (order: OrderEntity, payload: any) => {            if (!payload?.form_id) throw "form_id is required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const form = (std.forms || [])
                .filter((f) => f.id === payload.form_id && (payload.customer_id ? f.customer_id === payload.customer_id : true))
                .sort((a, b) => (b.completed_time || 0) - (a.completed_time || 0))[0];
            if (!form) throw "form assignment not found";

            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const customerName = customers.find((c) => c.id === form.customer_id)?.name || "";
            const providerDef = getFormProvider(form.provider);
            let data: FormDataItem[] = [];
            try {
                data = await providerDef.fetchData({ form_key: form.form_name, external_id: form.item_id || null, code: form.code || null, customer_name: customerName });
            } catch {
                data = [];
            }
            if (data.length === 0 && form.provider === "mike") {
                data = await getFormProvider("survey").fetchData({ form_key: form.form_name, external_id: form.item_id || null, code: form.code || null, customer_name: customerName });
            }
            return { data };
        },

        "remove-form": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.form_id) throw "form_id is required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const forms = (std.forms || []).filter((f) => f.id !== payload.form_id);
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { forms });
            return { forms };
        },

        "auto-init-materials": async (order: OrderEntity, _payload: any, ctx: PluginContext) => {
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = effectiveCustomers(order);
            if (customers.length === 0) {
                return { initialized_customers: 0, attached_vouchers: 0 };
            }

            const existingMap = std.materials_by_customer || {};
            const nextMap: Record<string, OrderMaterialItem[]> = {};
            for (const [cid, list] of Object.entries(existingMap)) {
                nextMap[cid] = Array.isArray(list) ? list.map((it) => ({ ...it })) : [];
            }

            let initializedCustomers = 0;
            let attachedVouchers = 0;
            let changed = false;

            for (const c of customers) {
                if (!nextMap[c.id] || nextMap[c.id].length === 0) {
                    nextMap[c.id] = buildDefaultMaterialItems(c.visa_type, c.destination || undefined);
                    initializedCustomers += 1;
                    changed = true;
                }
            }

            // 检查活跃办签账号上的预约凭证，自动归入「签证申请表/预约单」条目
            const accountPoolRepo = Repository.instance<any>("AccountPool");
            const accounts = await accountPoolRepo.find({ order_id: order.id }, { limit: 200 });
            const activeAccounts = accounts.filter((a: any) => !a.archived && !a.delete_time);
            const allCustomerIds = new Set(customers.map((c) => c.id));
            const now = Date.now();

            for (const acc of activeAccounts) {
                const vouchers = Array.isArray(acc.appointment_vouchers) ? acc.appointment_vouchers : [];
                const voucher = vouchers.find((v: any) => v && String(v.storage_name || "").trim());
                if (!voucher) continue;

                const rawUrl = String(voucher.storage_name || "").trim();
                const fileUrl =
                    rawUrl.startsWith("/") || /^https?:\/\//i.test(rawUrl) ? rawUrl : `/api/media/${rawUrl}`;
                const coveredIds: string[] =
                    Array.isArray(acc.customer_ids) && acc.customer_ids.length > 0
                        ? acc.customer_ids.filter((id: string) => allCustomerIds.has(id))
                        : customers.map((c) => c.id);

                for (const cid of coveredIds) {
                    const items = nextMap[cid];
                    if (!items || items.length === 0) continue;
                    const idx = items.findIndex(
                        (it) => it.name === "签证申请表/预约单" || /预约单|预约信/.test(String(it.name || "")),
                    );
                    if (idx >= 0 && !items[idx].file_url) {
                        items[idx] = {
                            ...items[idx],
                            file_url: fileUrl,
                            file_name: voucher.filename || items[idx].file_name,
                            status: "ready",
                            note: "预约信已自动归入",
                            updated_at: now,
                        };
                        attachedVouchers += 1;
                        changed = true;
                    }
                }
            }

            if (changed) {
                await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                    materials_by_customer: nextMap,
                });
            }

            return {
                initialized_customers: initializedCustomers,
                attached_vouchers: attachedVouchers,
            };
        },

        "save-materials": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const nextMatMap: Record<string, OrderMaterialItem[]> = payload?.materials_by_customer || {};
            await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                materials_by_customer: nextMatMap,
            });

            const customers = effectiveCustomers(order);
            if (customers.length > 0) {
                let allReady = true;
                let anyFileUrl = false;
                for (const c of customers) {
                    const items = nextMatMap[c.id] || [];
                    if (items.length === 0 || !items.every((it) => it.status === "ready")) {
                        allReady = false;
                        break;
                    }
                    if (items.some((it) => Boolean(it.file_url))) {
                        anyFileUrl = true;
                    }
                }
                if (allReady && anyFileUrl) {
                    const { emitEvent } = await import("../../../automation/automation.service");
                    void emitEvent({
                        type: "materials.ready",
                        source: "materials",
                        order_id: order.id,
                        payload: { order_id: order.id },
                    }).catch(() => {});
                    const { tryAutomationEvent } = await import("../../../job/event-bus");
                    void tryAutomationEvent(order.id, "materials_ready");
                }
            }

            return { ok: true };
        },

        "pack-materials": async (order: OrderEntity, _payload: any, ctx: PluginContext) => {
            const fs = await import("fs");
            const path = await import("path");
            const { buildZip } = await import("../../../../lib/mini-zip");
            const { saveSurveyUpload } = await import("../../../survey/survey.service");

            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const matMap = std.materials_by_customer || {};
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const nameOf = (cid: string) => customers.find((c) => c.id === cid)?.name || "申请人";

            const entries: Array<{ name: string; data: Uint8Array }> = [];
            const uploadsDir = path.join(process.cwd(), "data", "uploads");
            const mediaDir = path.join(process.cwd(), "data", "media");
            for (const [cid, items] of Object.entries(matMap)) {
                const prefix = customers.length > 1 ? `${nameOf(cid)}_` : "";
                for (const it of items || []) {
                    if (!it.file_url) continue;
                    const fname = path.basename(String(it.file_url).split("?")[0]);
                    const uploadPath = path.join(uploadsDir, fname);
                    const mediaPath = path.join(mediaDir, fname);
                    const full = fs.existsSync(uploadPath) ? uploadPath : (fs.existsSync(mediaPath) ? mediaPath : "");
                    if (!full) continue;
                    const ext = path.extname(it.file_name || fname) || "";
                    const entryName = `${prefix}${it.name}${ext}`;
                    entries.push({ name: entryName, data: fs.readFileSync(full) });
                }
            }
            if (entries.length === 0) throw "当前没有已上传的材料文件可供打包";

            const zipBuf = buildZip(entries);
            const zipFilename = `${(order.order_name || order.id).replace(/[\\/:*?"<>|\s]+/g, "_")}_材料包.zip`;
            const saved = await saveSurveyUpload(zipFilename, zipBuf.toString("base64"));
            const readyAt = Date.now();
            await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                materials_zip_url: saved.url,
                materials_zip_name: zipFilename,
                materials_ready_at: readyAt,
            });

            // 若订单来自 VisaGo，自动推送压缩包链接给 VisaGo
            const visagoOrderId =
                String((order as any).external_id || "").trim() ||
                (JSON.stringify(order.remarks || []).match(/VisaGo[^\w]*([A-Z0-9_-]{4,12})/i)?.[1] || "");
            let pushedToVisaGo = false;
            if (visagoOrderId) {
                const visagoBase = process.env.VISAGO_BASE_URL || "http://192.168.1.14:4200";
                const publicOrigin = process.env.STUDIO_PUBLIC_URL || "https://studio.noworrytourism.cn";
                try {
                    const r = await fetch(`${visagoBase}/api/visa/order/materials-webhook`, {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            order_id: visagoOrderId,
                            zip_url: `${publicOrigin}${saved.url}`,
                            zip_name: zipFilename,
                        }),
                        signal: AbortSignal.timeout(5000),
                    });
                    pushedToVisaGo = r.ok;
                } catch (e) {
                    console.warn("[pack-materials] push to VisaGo failed:", e);
                }
            }

            const { emitEvent } = await import("../../../automation/automation.service");
            void emitEvent({
                type: "material.packed",
                source: "materials",
                order_id: order.id,
                payload: { order_id: order.id, zip_url: saved.url, zip_name: zipFilename, file_count: entries.length, pushed_to_visago: pushedToVisaGo },
            }).catch(() => {});

            return {
                zip_url: saved.url,
                zip_name: zipFilename,
                file_count: entries.length,
                pushed_to_visago: pushedToVisaGo,
            };
        },

        "classify-materials": async (_order: OrderEntity, payload: any) => {
            const files = Array.isArray(payload?.files) ? payload.files : [];
            const RULES: Array<[RegExp, string]> = [
                [/护照|passport/i, "护照首页"],
                [/申请表|预约单|application|appointment|tls|vfs|fv/i, "签证申请表/预约单"],
                [/机票|航班|flight|ticket|eticket|itinerary.*flight/i, "机票预订单"],
                [/酒店|住宿|hotel|booking|accommodation/i, "酒店预订单"],
                [/行程|itinerary|schedule|plan/i, "行程单"],
                [/在职|在读|工作证明|营业执照|employment|student|school|offer|cas|i-20/i, "在职/在读证明"],
                [/流水|银行|存款|资产|bank|statement|balance/i, "银行流水"],
                [/保险|insurance/i, "旅行保险"],
                [/邀请|invitation/i, "邀请函"],
                [/户口|身份证|结婚|出生|亲属|idcard|hukou/i, "身份/亲属证明"],
            ];
            const items = files.map((f: any) => {
                const name = String(f?.filename || f?.name || "").trim();
                let category = "其他材料";
                for (const [re, cat] of RULES) {
                    if (re.test(name)) {
                        category = cat;
                        break;
                    }
                }
                return {
                    filename: name,
                    url: String(f?.url || ""),
                    category,
                };
            });
            return { items };
        },

        /** 阶段备注：客服写给客服自己看的，同时作为 AI 生成的上下文 */
        "save-stage-note": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            if (!payload?.stage) throw "stage is required";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const notes = { ...((std.stageNotes as Record<string, string> | undefined) || {}) };
            const content = String(payload.content ?? "").trim();
            if (content) notes[String(payload.stage)] = content;
            else delete notes[String(payload.stage)];
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { stageNotes: notes as StandardPluginData["stageNotes"] });
            return { stageNotes: notes };
        },

        "generate-draft": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const messages = await loadRecentMessages(order.chat_id, 20);
            const { draft } = await extractDraft(messages);
            if (!draft) return { draft: null };
            const mapped = extractionToDraft(draft, order.order_name || "");
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { draft: mapped });
            return { draft: mapped };
        },


        "waive-stage": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const stage = String(payload?.stage || "") as OrderStageId;
            const meta = ORDER_STAGES.find((s) => s.id === stage);
            if (!meta) throw "未知阶段";
            if (!meta.waivable) throw `「${meta.label}」为必经阶段，不可跳过`;
            const reason = String(payload?.reason || "").trim();
            if (!reason) throw "请填写跳过原因";
            const waivers = { ...getStageWaivers(order) };
            waivers[stage] = { by: String(payload?.by || "客服"), time: Date.now(), reason };
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { stageWaivers: waivers });
            await ctx.appendRemark(`【跳过阶段】${meta.label}：${reason}`, "manual");
            return { stage_waivers: waivers };
        },

        "unwaive-stage": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const stage = String(payload?.stage || "") as OrderStageId;
            const waivers = { ...getStageWaivers(order) };
            const prev = waivers[stage];
            if (!prev) return { stage_waivers: waivers };
            delete waivers[stage];
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { stageWaivers: waivers });
            const meta = ORDER_STAGES.find((s) => s.id === stage);
            await ctx.appendRemark(`【恢复阶段】${meta?.label || stage}：取消跳过`, "manual");
            return { stage_waivers: waivers };
        },


        "eval-stages": async (order: OrderEntity) => {
            const { evaluateOrderStages } = await import("../../stage.service");
            const evaluation = await evaluateOrderStages(order);
            return { evaluation };
        },

        /** 并行加刷：保留原国家账号继续排号，新增一个目标国轨道与对应平台账号 */
        "add-parallel-country": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const country = String(payload?.country || "").trim();
            if (!country) throw "请选择要加刷的目标国家";
            const note = String(payload?.note || "").trim();
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const now = Date.now();

            const countryDefaults = (c: string): { visa_type: string; platforms: ("fv" | "tls" | "vfs" | "bls" | "es")[] } => {
                if (c === "法国") return { visa_type: "fr", platforms: ["fv", "tls"] };
                if (c === "西班牙") return { visa_type: "es", platforms: ["bls"] };
                if (["德国", "瑞士", "英国"].includes(c)) return { visa_type: "schengen", platforms: ["tls"] };
                return { visa_type: "schengen", platforms: ["vfs"] };
            };

            const existingTracks = Array.isArray(std.country_tracks) ? [...std.country_tracks] : [];
            if (existingTracks.length === 0) {
                const curCountry = customers[0]?.destination || (order.visa_type === "fr" ? "法国" : order.visa_type === "es" ? "西班牙" : "申根");
                const curDef = countryDefaults(curCountry);
                existingTracks.push({
                    id: nanoid(6),
                    country: curCountry,
                    visa_type: order.visa_type || curDef.visa_type,
                    platforms: curDef.platforms,
                    status: "primary",
                    created_time: order.create_time || now,
                });
            }

            const def = countryDefaults(country);
            const platforms = Array.isArray(payload?.platforms) && payload.platforms.length > 0 ? payload.platforms : def.platforms;
            const visaType = String(payload?.visa_type || def.visa_type);

            const dup = existingTracks.find((t) => t.country === country && t.status !== "archived");
            if (dup) throw `「${country}」已在当前并行刷位列表中`;

            existingTracks.push({
                id: nanoid(6),
                country,
                visa_type: visaType,
                platforms,
                status: "parallel",
                created_time: now,
                note: note || undefined,
            });
            await ctx.setPluginData(STANDARD_PLUGIN_ID, { country_tracks: existingTracks });

            // 自动为新国家创建对应平台的办签账号（不关闭/不归档原国家账号）
            const createdAccounts: any[] = [];
            if (payload?.create_account !== false) {
                const Repository = (await import("../../../../lib/repository")).default;
                const accountRepo = Repository.instance<any>("AccountPool");
                const existingAccounts = await accountRepo.find({ order_id: order.id }, { limit: 200 });
                let seq = existingAccounts.length;
                const dep = customers[0]?.departure || "";
                const customerIds = customers.map((c) => c.id);
                for (const plat of platforms) {
                    seq += 1;
                    const row = {
                        id: nanoid(8),
                        create_time: now,
                        update_time: null,
                        delete_time: null,
                        order_id: order.id,
                        seq,
                        label: `${country} ${String(plat).toUpperCase()}`,
                        email: "",
                        mailbox_id: null,
                        mailbox_labels: [],
                        grant_end_time: null,
                        password: "",
                        customer_ids: customerIds,
                        platforms: [plat],
                        departure: dep,
                        destination: country,
                        archived: false,
                        archived_reason: null,
                        fv_numbers: {},
                        tls_links: [],
                        expected_place: "",
                        actual_place: "",
                        vouchers: [],
                        appointment_vouchers: [],
                        visa_status: "pending",
                        remark: note ? `并行加刷：${note}` : "并行加刷账号",
                        error: null,
                        task_id: null,
                        registered_time: null,
                        version: 1,
                    };
                    await accountRepo.insert(row);
                    createdAccounts.push(row);
                }
            }

            await ctx.appendRemark(
                `【并行加刷】新增 ${country}（${platforms.map((p: string) => p.toUpperCase()).join("+")}）并行刷位，保留原国家继续排号${note ? `；备注：${note}` : ""}`,
                "manual",
            );
            return { country_tracks: existingTracks, created_accounts: createdAccounts.length };
        },

        /** 彻底转签：归档旧国家账号，切换主签证类型/目的地/表单国家覆盖值，并新建目标国账号 */
        "switch-country": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const country = String(payload?.country || "").trim();
            if (!country) throw "请选择目标国家";
            const note = String(payload?.note || "").trim();
            const revokeConfirmation = Boolean(payload?.revoke_confirmation);
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const now = Date.now();
            const oldCountry = customers[0]?.destination || (order.visa_type === "fr" ? "法国" : order.visa_type === "es" ? "西班牙" : "");

            const countryDefaults = (c: string): { visa_type: string; platforms: ("fv" | "tls" | "vfs" | "bls" | "es")[] } => {
                if (c === "法国") return { visa_type: "fr", platforms: ["fv", "tls"] };
                if (c === "西班牙") return { visa_type: "es", platforms: ["bls"] };
                if (["德国", "瑞士", "英国"].includes(c)) return { visa_type: "schengen", platforms: ["tls"] };
                return { visa_type: "schengen", platforms: ["vfs"] };
            };

            const def = countryDefaults(country);
            const platforms = Array.isArray(payload?.platforms) && payload.platforms.length > 0 ? payload.platforms : def.platforms;
            const visaType = String(payload?.visa_type || def.visa_type);

            // 1. 归档旧国账号（保留历史数据，不再参与阶段校验）
            const Repository = (await import("../../../../lib/repository")).default;
            const accountRepo = Repository.instance<any>("AccountPool");
            const allAccounts = await accountRepo.find({ order_id: order.id }, { limit: 200 });
            let archivedCount = 0;
            for (const a of allAccounts) {
                if (!a.archived && (a.destination || "").trim() !== country) {
                    await accountRepo.update({ id: a.id }, { archived: true, archived_reason: `转签至 ${country}`, update_time: now });
                    archivedCount++;
                }
            }

            // 2. 更新轨道：旧轨道全部归档，新国家设为 primary
            const prevTracks = Array.isArray(std.country_tracks) ? [...std.country_tracks] : [];
            if (prevTracks.length === 0 && oldCountry) {
                const od = countryDefaults(oldCountry);
                prevTracks.push({
                    id: nanoid(6),
                    country: oldCountry,
                    visa_type: order.visa_type || od.visa_type,
                    platforms: od.platforms,
                    status: "archived",
                    created_time: order.create_time || now,
                    updated_time: now,
                    note: `已转签至 ${country}`,
                });
            }
            const nextTracks = prevTracks.map((t) =>
                t.country === country
                    ? { ...t, status: "primary" as const, updated_time: now, note: note || t.note }
                    : { ...t, status: "archived" as const, updated_time: now },
            );
            if (!nextTracks.some((t) => t.country === country)) {
                nextTracks.push({
                    id: nanoid(6),
                    country,
                    visa_type: visaType,
                    platforms,
                    status: "primary",
                    created_time: now,
                    note: note || undefined,
                });
            }

            // 3. 更新客户目的地与订单 visa_type
            const nextCustomers = customers.map((c) => ({ ...c, destination: country }));
            const nextDraft = std.draft ? { ...std.draft, customers: nextCustomers } : std.draft;
            const nextConfirmed = std.confirmed ? { ...std.confirmed, customers: nextCustomers } : std.confirmed;

            // 4. 自动覆盖表单中的「申请国家」原始字段（复用 95% 通用信息）
            const nextForms = (std.forms || []).map((f) => {
                if (!f.extraction) return f;
                const fo = { ...(f.extraction.field_overrides || {}) };
                fo["您需要办哪个国家的签证"] = { from: oldCountry || "原国家", to: country };
                return {
                    ...f,
                    extraction: { ...f.extraction, overridden: true, field_overrides: fo },
                };
            });

            // 5. 标记国家专属材料需要更新（通用材料保持 ready 复用）
            const nextMaterials: Record<string, any[]> = {};
            for (const [cid, items] of Object.entries(std.materials_by_customer || {})) {
                nextMaterials[cid] = (items || []).map((it: any) => {
                    const isCountrySpecific =
                        it.scope === "country" || /(申请表|行程单|预约信|确认信|机票|酒店|解释信)/.test(String(it.name || ""));
                    if (isCountrySpecific && it.country !== country) {
                        return {
                            ...it,
                            scope: "country",
                            status: it.status === "ready" ? "preparing" : it.status,
                            note: `已转签 ${country}，请更新为 ${country} 版本`,
                            updated_at: now,
                        };
                    }
                    return { ...it, scope: it.scope || "common" };
                });
            }

            await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                country_tracks: nextTracks,
                draft: nextDraft,
                confirmed: nextConfirmed,
                forms: nextForms,
                ...(Object.keys(nextMaterials).length > 0 ? { materials_by_customer: nextMaterials } : {}),
            });

            const orderRepo = Repository.instance<any>("Order");
            await orderRepo.update({ id: order.id }, { visa_type: visaType, update_time: now });

            // 6. 可选：撤销旧确认单
            if (revokeConfirmation) {
                const confRepo = Repository.instance<any>("Confirmation");
                const confs = await confRepo.find({ order_id: order.id }, { limit: 100 });
                for (const cf of confs) {
                    if (cf.status !== "revoked") {
                        await confRepo.update({ id: cf.id }, { status: "revoked", update_time: now });
                    }
                }
            }

            // 7. 若新国家还没有活跃账号，自动创建待分配账号
            const hasTargetAcct = allAccounts.some((a: any) => !a.archived && (a.destination || "").trim() === country);
            if (!hasTargetAcct && payload?.create_account !== false) {
                let seq = allAccounts.length;
                const dep = nextCustomers[0]?.departure || "";
                const customerIds = nextCustomers.map((c) => c.id);
                for (const plat of platforms) {
                    seq += 1;
                    await accountRepo.insert({
                        id: nanoid(8),
                        create_time: now,
                        update_time: null,
                        delete_time: null,
                        order_id: order.id,
                        seq,
                        label: `${country} ${String(plat).toUpperCase()}`,
                        email: "",
                        mailbox_id: null,
                        mailbox_labels: [],
                        grant_end_time: null,
                        password: "",
                        customer_ids: customerIds,
                        platforms: [plat],
                        departure: dep,
                        destination: country,
                        archived: false,
                        archived_reason: null,
                        fv_numbers: {},
                        tls_links: [],
                        expected_place: "",
                        actual_place: "",
                        vouchers: [],
                        appointment_vouchers: [],
                        visa_status: "pending",
                        remark: note ? `转签新建：${note}` : `转签至 ${country}`,
                        error: null,
                        task_id: null,
                        registered_time: null,
                        version: 1,
                    });
                }
            }

            await ctx.appendRemark(
                `【转签换国】${oldCountry || "原国家"} → ${country}（已归档旧账号 ${archivedCount} 个${revokeConfirmation ? "，已作废旧确认单" : ""}）${note ? `；原因：${note}` : ""}`,
                "manual",
            );
            return { country_tracks: nextTracks, archived_accounts: archivedCount };
        },

        /** 竞速收口：锁定最终递签国家，将其余备选国家与账号自动归档 */
        "commit-country": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const country = String(payload?.country || "").trim();
            if (!country) throw "请选择要锁定的国家";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const now = Date.now();
            const oldCountry = customers[0]?.destination || "";

            const tracks = Array.isArray(std.country_tracks) ? [...std.country_tracks] : [];
            const target = tracks.find((t) => t.country === country);
            const visaType = target?.visa_type || (country === "法国" ? "fr" : country === "西班牙" ? "es" : "schengen");
            const nextTracks = tracks.map((t) =>
                t.country === country
                    ? { ...t, status: "committed" as const, updated_time: now }
                    : { ...t, status: "archived" as const, updated_time: now },
            );
            if (!target) {
                nextTracks.push({
                    id: nanoid(6),
                    country,
                    visa_type: visaType,
                    platforms: country === "法国" ? ["fv", "tls"] : country === "西班牙" ? ["bls"] : ["vfs"],
                    status: "committed",
                    created_time: now,
                });
            }

            const Repository = (await import("../../../../lib/repository")).default;
            const accountRepo = Repository.instance<any>("AccountPool");
            const allAccounts = await accountRepo.find({ order_id: order.id }, { limit: 200 });
            let archivedCount = 0;
            for (const a of allAccounts) {
                const dest = (a.destination || "").trim();
                const isTarget = dest === country || (!dest && country === "法国" && (a.platforms || []).some((p: string) => p === "fv" || p === "tls"));
                if (!a.archived && !isTarget) {
                    await accountRepo.update({ id: a.id }, { archived: true, archived_reason: `已锁定 ${country} 递签`, update_time: now });
                    archivedCount++;
                }
            }

            const nextCustomers = customers.map((c) => ({ ...c, destination: country }));
            const nextDraft = std.draft ? { ...std.draft, customers: nextCustomers } : std.draft;
            const nextConfirmed = std.confirmed ? { ...std.confirmed, customers: nextCustomers } : std.confirmed;
            const nextForms = (std.forms || []).map((f) => {
                if (!f.extraction || oldCountry === country) return f;
                const fo = { ...(f.extraction.field_overrides || {}) };
                fo["您需要办哪个国家的签证"] = { from: oldCountry || "原国家", to: country };
                return { ...f, extraction: { ...f.extraction, overridden: true, field_overrides: fo } };
            });

            await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                country_tracks: nextTracks,
                draft: nextDraft,
                confirmed: nextConfirmed,
                forms: nextForms,
            });
            const orderRepo = Repository.instance<any>("Order");
            await orderRepo.update({ id: order.id }, { visa_type: visaType, update_time: now });

            await ctx.appendRemark(`【锁定递签国】确定办理 ${country}，其余备选路线及 ${archivedCount} 个备选账号已归档`, "manual");
            return { country_tracks: nextTracks, archived_accounts: archivedCount };
        },
    },

    actionGates: {
        "edit-order-info": { at: "order_info" },
        "list-customers": {},
        "generate-contract": { at: "order_info", require: ["customers_present"] },

        "assign-form": { at: "form_collection", require: ["customers_present"] },
        "update-form-status": { at: "form_collection" },
        "check-form-completion": { at: "form_collection" },
        "get-form-data": { at: "form_collection" },
        "override-form-fields": { at: "form_collection" },
        "remove-form": { at: "form_collection" },
        "search-mike-submissions": { at: "form_collection" },
        "link-mike-submission": { at: "form_collection" },
        "search-form-submissions": { at: "form_collection" },
        "auto-bind-mike": { at: "form_collection", require: ["customers_present"] },
        "list-forms": {},

        "waive-stage": {},
        "save-stage-note": {},
        "unwaive-stage": {},
        "eval-stages": {},
        "generate-draft": {},
        "add-parallel-country": {},
        "switch-country": {},
        "commit-country": {},
        "auto-init-materials": {},
    },

    onMessage: async (order: OrderEntity, msg: ConversationEntity): Promise<PluginMessageResult | void> => {
        if (msg.from_role !== "customer") return;
        const text = msg.content || "";
        if (!text) return;

        const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
        const hasDraft = !!std.draft;
        const result: PluginMessageResult = {};

        if (!hasDraft && !hasIntentSignal(text)) return;

        const messages = await loadRecentMessages(order.chat_id, 20);

        const { draft } = await extractDraft(messages);
        if (draft) result.dataPatch = { ...(result.dataPatch || {}), draft: extractionToDraft(draft, order.order_name || "") };

        const remark = await detectRemarkUpdates(messages);
        if (remark) result.remark = remark;

        return result;
    },
};
