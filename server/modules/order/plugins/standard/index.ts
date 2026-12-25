import { nanoid } from "nanoid";
import type { PoolPlatform } from "../../../../../shared/modules/account-pool/account-pool.entity";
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

function countryChangeMaterials(std: StandardPluginData, oldCountry: string, country: string, now: number): Partial<StandardPluginData> {
    if (oldCountry === country) return {};
    const materials = Object.entries(std.materials_by_customer || {}).map(([id, items]) => [
        id,
        items.map((item) => {
            const countrySpecific = item.scope === "country" || /(申请表|行程单|预约信|确认信|机票|酒店|解释信)/.test(item.name);
            if (!countrySpecific || item.country === country) return item;
            return {
                ...item,
                scope: "country" as const,
                needs_replacement: Boolean(item.file_url),
                status: item.status === "ready" ? "preparing" as const : item.status,
                note: "递签国已改为 " + country + "，请核对并更新材料",
                updated_at: now,
            };
        }),
    ]);
    return {
        materials_by_customer: Object.fromEntries(materials),
        materials_zip_url: "",
        materials_zip_name: "",
        materials_visago_delivery: null,
        materials_visago_pushed_at: null,
        materials_ready_at: 0,
    };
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

/**
 * 为订单中尚未绑定已提交表单的客户，自动检索并绑定已存在的内置简表（Survey）或麦客表单（MikeCRM）提交。
 * - 内置简表优先（即使未配置 MikeCRM 也能正常工作）
 * - 绑定后自动刷新字段识别结果，并异步触发 `survey.submitted` 自动化事件（非致命）
 */
export async function autoBindExistingForms(
    orderId: string,
    opts?: { onlyMissing?: boolean; ctx?: PluginContext },
): Promise<{ bound: FormAssignment[]; skipped: string[]; reason?: string }> {
    const orderRepo: Repository<OrderEntity> = Repository.instance("Order");
    const order = await orderRepo.findOne({ id: orderId });
    if (!order || order.cancelled_at || order.delete_time) {
        return { bound: [], skipped: [], reason: "order_not_found" };
    }

    const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
    const forms = std.forms || [];
    const customers = effectiveCustomers(order);
    if (customers.length === 0) {
        return { bound: [], skipped: [], reason: "no_customers" };
    }

    const onlyMissing = opts?.onlyMissing !== false;
    const boundCustomerIds = new Set(
        forms.filter((f) => f.status === "completed").map((f) => f.customer_id),
    );
    const existingItemIds = new Set(
        forms.map((f) => f.item_id).filter((id): id is string => Boolean(id)),
    );

    const surveySvc = await import("../../../survey/survey.service");
    let surveyFormNames: string[] = [];
    try {
        const briefs = await surveySvc.getFormBriefList();
        surveyFormNames = briefs.filter((b) => (b.records_num || 0) > 0).map((b) => b.form_name);
    } catch {
        surveyFormNames = [];
    }

    const { mikeClient } = await import("../../../../lib/mike-client");
    const mikeConfigured = mikeClient.isConfigured();

    const added: FormAssignment[] = [];
    const skipped: string[] = [];

    for (const c of customers) {
        const name = (c.name || "").trim();
        if (!name) continue;
        if (onlyMissing && boundCustomerIds.has(c.id)) {
            skipped.push(name);
            continue;
        }

        // 1. 优先搜索内置简表提交（包含本地直填及已同步的麦客记录）
        let surveyHit: { form_name: string; item_id: string; code: string; name: string; submit_time: number } | null = null;
        for (const formName of surveyFormNames) {
            try {
                const hits = await surveySvc.searchByName(formName, name);
                const candidate = hits.find((h) => h.item_id && !existingItemIds.has(h.item_id));
                if (candidate && (!surveyHit || candidate.submit_time > surveyHit.submit_time)) {
                    surveyHit = { form_name: formName, ...candidate };
                }
            } catch {
                // ignore single form lookup failure
            }
        }

        if (surveyHit) {
            added.push({
                id: nanoid(8),
                form_name: surveyHit.form_name,
                form_url: surveySvc.buildFillUrl(surveyHit.item_id, surveyHit.code),
                customer_id: c.id,
                status: "completed",
                provider: "survey",
                item_id: surveyHit.item_id,
                code: surveyHit.code,
                completed_time: surveyHit.submit_time || undefined,
                bound_time: Date.now(),
                matched_name: surveyHit.name || null,
            });
            boundCustomerIds.add(c.id);
            existingItemIds.add(surveyHit.item_id);
            continue;
        }

        // 2. 若配置了 MikeCRM，再从麦客实时检索
        if (mikeConfigured) {
            let mikeHit: any = null;
            try {
                const hits = await mikeClient.findSubmissionsByNameAnyForm(name);
                mikeHit = hits.find((h: any) => h?.key && !existingItemIds.has(String(h.key))) || null;
            } catch {
                mikeHit = null;
            }
            if (mikeHit) {
                added.push({
                    id: nanoid(8),
                    form_name: mikeHit.form_name || "",
                    form_url: "",
                    customer_id: c.id,
                    status: "completed",
                    provider: "mike",
                    item_id: mikeHit.key,
                    completed_time: mikeHit.submit_time || undefined,
                    bound_time: Date.now(),
                    matched_name: mikeHit.submitter_name || null,
                });
                boundCustomerIds.add(c.id);
                existingItemIds.add(String(mikeHit.key));
                continue;
            }
        }

        skipped.push(name);
    }

    const persistForms = async (nextForms: FormAssignment[]) => {
        if (opts?.ctx) {
            await opts.ctx.setPluginData(STANDARD_PLUGIN_ID, { forms: nextForms });
        } else {
            const latest = await orderRepo.findOne({ id: orderId });
            if (!latest) return;
            const latestStd = (latest.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            await orderRepo.update(
                { id: orderId },
                {
                    data: { ...(latest.data || {}), [STANDARD_PLUGIN_ID]: { ...latestStd, forms: nextForms } },
                    version: (latest.version || 1) + 1,
                },
            );
        }
    };

    if (added.length > 0) {
        const merged = [...forms, ...added];
        await persistForms(merged);
        for (const a of added) {
            if (a.provider === "mike" && a.item_id) {
                await claimSubmission(a.item_id, a.id).catch(() => {});
            }
        }
        const { forms: checked } = await refreshFormExtractions(customers, merged);
        await persistForms(checked);

        try {
            const { emitEvent } = await import("../../../automation/automation.service");
            for (const a of added) {
                if (a.item_id) {
                    await emitEvent({
                        type: "survey.submitted",
                        source: "survey",
                        order_id: orderId,
                        payload: { item_id: a.item_id, order_id: orderId, customer_id: a.customer_id, provider: a.provider },
                    }).catch(() => {});
                }
            }
        } catch {
            // non-fatal
        }
    } else if (forms.some((f) => f.status === "completed" && (!f.extraction || f.extraction.error))) {
        const { forms: checked } = await refreshFormExtractions(customers, forms);
        await persistForms(checked);
    }

    return { bound: added, skipped };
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
            // 保存客户名单后立刻尝试自动匹配并绑定已有表单（非致命）
            await autoBindExistingForms(order.id, { ctx }).catch((err) => {
                console.warn(`[edit-order-info] autoBindExistingForms(${order.id}) failed:`, err);
            });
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
            return autoBindExistingForms(order.id, {
                onlyMissing: payload?.only_missing !== false,
                ctx,
            });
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

            // 若存在多条并行国家轨道且已有活跃账号出号（actual_place），标注胜出轨道并追加去重备注（不自动归档/关闭其他轨道）
            const tracks = Array.isArray(std.country_tracks) ? std.country_tracks.map((t) => ({ ...t })) : [];
            const activeTracks = tracks.filter((t) => (t.status as string) === "active" || t.status !== "archived");
            let tracksChanged = false;
            const bookedAccounts = activeAccounts.filter((a: any) => String(a.actual_place || "").trim());

            // VisaGo 来源订单只要已约到日期，直接自动锁定最终递签国家（committed）
            const isVisagoOrder =
                String(order.source || "").toLowerCase() === "visago" ||
                Boolean((order as any).external_id) ||
                String(std.stageWaivers?.info_confirmation?.by || "").toLowerCase() === "visago" ||
                String(std.stageWaivers?.info_confirmation?.reason || "").includes("VisaGo");
            if (isVisagoOrder && bookedAccounts.length > 0 && !tracks.some((t) => t.status === "committed")) {
                const firstBooked = bookedAccounts[0];
                const actualPlace = String(firstBooked.actual_place || "").trim();
                const country =
                    String(firstBooked.destination || customers[0]?.destination || "").trim() ||
                    (order.visa_type === "fr" ? "法国" : order.visa_type === "es" ? "西班牙" : "");
                if (country) {
                    const hit = tracks.find((t) => t.status !== "archived" && t.country === country);
                    if (hit) {
                        hit.status = "committed";
                        hit.updated_time = now;
                        const tag = `已约到：${actualPlace}`;
                        if (!String(hit.note || "").includes(actualPlace)) {
                            hit.note = hit.note ? `${hit.note}；${tag}` : tag;
                        }
                    } else {
                        const plats: PoolPlatform[] = Array.isArray(firstBooked.platforms) && firstBooked.platforms.length > 0
                            ? firstBooked.platforms
                            : country === "法国"
                              ? ["fv", "tls"]
                              : country === "西班牙"
                                ? ["bls"]
                                : ["德国", "瑞士", "英国"].includes(country)
                                  ? ["tls"]
                                  : ["vfs"];
                        tracks.push({
                            id: nanoid(6),
                            country,
                            visa_type: order.visa_type || (country === "法国" ? "fr" : country === "西班牙" ? "es" : "schengen"),
                            platforms: plats,
                            status: "committed",
                            created_time: order.create_time || now,
                            updated_time: now,
                            note: `VisaGo 已约到日期，自动锁定：${actualPlace}`,
                        });
                    }
                    tracksChanged = true;
                    const lockRemark = `【自动锁定递签国】VisaGo 来源订单已约到日期（${actualPlace}），自动锁定 ${country}`;
                    const hasLockRemark = (order.remarks || []).some((r) => String(r?.content || "").includes("【自动锁定递签国】"));
                    if (!hasLockRemark) {
                        await ctx.appendRemark(lockRemark, "auto");
                    }
                }
            }

            if (activeTracks.length > 1) {
                const existingRemarks = Array.isArray(order.remarks) ? [...order.remarks] : [];
                for (const acc of bookedAccounts) {
                    const actualPlace = String(acc.actual_place || "").trim();
                    if (!actualPlace) continue;
                    const accCountry = String(acc.destination_country || acc.destination || acc.country || "").trim();
                    const accPlatforms: string[] = Array.isArray(acc.platforms)
                        ? acc.platforms.map((p: any) => String(p).toLowerCase())
                        : [];

                    const winningTrack = activeTracks.find((t) => {
                        const tc = String(t.country || "").trim();
                        const tvt = String(t.visa_type || "").trim().toLowerCase();
                        if (accCountry) {
                            if (tc === accCountry || tc.toLowerCase() === accCountry.toLowerCase()) return true;
                            if (tvt && tvt === accCountry.toLowerCase()) return true;
                            if (tc && (accCountry.includes(tc) || tc.includes(accCountry))) return true;
                        }
                        if (!accCountry && accPlatforms.length > 0 && Array.isArray(t.platforms)) {
                            const tPlats = t.platforms.map((p) => String(p).toLowerCase());
                            if (accPlatforms.some((p) => tPlats.includes(p))) return true;
                        }
                        return false;
                    });

                    if (winningTrack) {
                        const tag = `已出号：${actualPlace}`;
                        const curNote = String(winningTrack.note || "").trim();
                        if (!curNote.includes(tag)) {
                            winningTrack.note = curNote ? `${curNote}；${tag}` : tag;
                            winningTrack.updated_time = now;
                            tracksChanged = true;
                        }
                        const remarkText = `【并行出号】${winningTrack.country} ${tag}（其余并行轨道保持活跃，未自动关闭）`;
                        const hasRemark = existingRemarks.some(
                            (r) => String(r?.content || "").includes("【并行出号】") && String(r?.content || "").includes(actualPlace),
                        );
                        if (!hasRemark) {
                            await ctx.appendRemark(remarkText, "auto");
                            existingRemarks.push({ id: "", content: remarkText, time: now, source: "auto" } as any);
                        }
                    }
                }
            }

            if (changed || tracksChanged) {
                await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                    ...(changed ? { materials_by_customer: nextMap } : {}),
                    ...(tracksChanged ? { country_tracks: tracks } : {}),
                });
            }

            return {
                initialized_customers: initializedCustomers,
                attached_vouchers: attachedVouchers,
            };
        },

        "save-materials": async (order: OrderEntity, payload: any, ctx: PluginContext) => {
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const nextMatMap: Record<string, OrderMaterialItem[]> = payload?.materials_by_customer || {};

            const customers = effectiveCustomers(order);
            let allReady = customers.length > 0;
            let anyFileUrl = false;
            for (const c of customers) {
                const previous = std.materials_by_customer?.[c.id] || [];
                const items = (nextMatMap[c.id] || []).map((item) => {
                    const old = previous.find((row) => row.id === item.id && row.needs_replacement);
                    if (!old) return item;
                    if (item.file_url && item.file_url !== old.file_url) {
                        return { ...item, needs_replacement: false, country: c.destination || undefined, note: undefined };
                    }
                    return { ...item, needs_replacement: true, status: "preparing" as const };
                });
                nextMatMap[c.id] = items;
                const isItemReady = (it: OrderMaterialItem) =>
                    it.status === "ready" &&
                    !it.needs_replacement &&
                    (!it.file_url || (it.review_status !== "pending_review" && it.review_status !== "rejected"));
                if (items.length === 0 || !items.every(isItemReady)) {
                    allReady = false;
                }
                if (items.some((it) => Boolean(it.file_url))) {
                    anyFileUrl = true;
                }
            }

            const packageInputs = (map: Record<string, OrderMaterialItem[]>) => JSON.stringify(
                customers.map((customer) => (map[customer.id] || []).map((item) =>
                    [item.name, item.status, item.review_status || "", item.file_url, item.file_name, Boolean(item.needs_replacement)],
                )),
            );
            const packageChanged = packageInputs(nextMatMap) !== packageInputs(std.materials_by_customer || {});
            await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                materials_by_customer: nextMatMap,
                materials_ready_at: allReady ? (std.materials_ready_at || Date.now()) : null,
                ...(packageChanged ? {
                    materials_zip_url: "",
                    materials_zip_name: "",
                    materials_visago_pushed_at: null,
                    materials_visago_delivery: null,
                } : {}),
            });

            if (allReady && anyFileUrl && (packageChanged || !std.materials_zip_url)) {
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
            for (const { id: cid } of customers) {
                const items = matMap[cid] || [];
                if (!items.length || items.some((it) => it.status !== "ready" || it.needs_replacement)) {
                    throw "申请人材料尚未齐备，请核对清单后再打包";
                }
                const prefix = customers.length > 1 ? `${nameOf(cid)}_` : "";
                for (const it of items || []) {
                    if (!it.file_url) continue;
                    const fname = path.basename(String(it.file_url).split("?")[0]);
                    const uploadPath = path.join(uploadsDir, fname);
                    const mediaPath = path.join(mediaDir, fname);
                    const full = fs.existsSync(uploadPath) ? uploadPath : (fs.existsSync(mediaPath) ? mediaPath : "");
                    if (!full) throw "材料文件已失效，请重新上传后再打包";
                    const ext = path.extname(it.file_name || fname) || "";
                    const entryName = `${prefix}${it.name}${ext}`;
                    entries.push({ name: entryName, data: fs.readFileSync(full) });
                }
            }
            if (entries.length === 0) throw "当前没有已上传的材料文件可供打包";

            const zipBuf = buildZip(entries);
            const zipFilename = `${(order.order_name || order.id).replace(/[\\/:*?"<>|\s]+/g, "_")}_材料包.zip`;
            const saved = await saveSurveyUpload(zipFilename, zipBuf.toString("base64"));
            const visagoOrderId =
                String(order.external_id || "").trim() ||
                (JSON.stringify(order.remarks || []).match(/VisaGo[^\w]*([A-Z0-9_-]{4,12})/i)?.[1] || "");
            const { saveMaterialPackage, deliverMaterialPackage } = await import("../../../visago/visago-materials");
            await saveMaterialPackage(order, saved.url, zipFilename, visagoOrderId);
            const deliveryStatus = await deliverMaterialPackage(order.id, true);
            const pushedToVisaGo = deliveryStatus === "sent";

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
                delivery_status: deliveryStatus,
            };
        },

        "retry-material-delivery": async (order: OrderEntity) => {
            const { deliverMaterialPackage } = await import("../../../visago/visago-materials");
            return { delivery_status: await deliverMaterialPackage(order.id, true) };
        },

        "classify-materials": async (order: OrderEntity, payload: any) => {
            const fs = await import("fs");
            const path = await import("path");
            const { extractPdfTextAsync, extractPdfEmbeddedJpegs, parseVfsAppointmentPdf } = await import("../../../../lib/vfs-pdf");
            const { isLlmConfigured, llmChat, extractJson } = await import("../../../../lib/llm");

            const files = Array.isArray(payload?.files) ? payload.files : [];
            const MATERIAL_CATEGORIES = [
                "护照首页",
                "签证申请表/预约单",
                "证件照",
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
                "解释信/同意函",
                "身份/亲属证明",
                "其他材料",
            ] as const;

            // 预加载本订单完整核验上下文（订单、客户档案、同行人、申请国轨道、预约账号、完整表单数据），供 AI 交叉质检
            const stdData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const orderCustomers = effectiveCustomers(order);
            const targetCid = String(payload?.customer_id || "").trim();
            const targetCust =
                (targetCid ? orderCustomers.find((c) => c.id === targetCid) : null) || orderCustomers[0] || null;

            let custArchive: CustomerEntity | null = null;
            try {
                if (targetCust?.customer_id) {
                    custArchive = await customerRepo.findOne({ id: targetCust.customer_id });
                }
                if (!custArchive && targetCust?.name) {
                    const allC = await customerRepo.findAllIgnoreDelete();
                    custArchive = allC.find((c) => (c.name || "").trim() === targetCust.name.trim()) || null;
                }
            } catch {
                // non-fatal
            }

            let orderAccounts: AccountEntity[] = [];
            try {
                orderAccounts = (await accountRepo.findBy({ order_id: order.id })).filter((a) => !a.archived);
            } catch {
                orderAccounts = [];
            }

            const custForms = stdData.forms || [];
            const custForm = targetCust
                ? custForms.find((fm) => fm.customer_id === targetCust.id && (fm.status === "completed" || fm.item_id || fm.extraction?.fields))
                : null;
            const formFields: Record<string, any> = custForm?.extraction?.fields || {};
            let rawFormLines: string[] = [];
            if (custForm && (custForm.item_id || custForm.code || targetCust?.name)) {
                try {
                    let rawItems: FormDataItem[] = [];
                    try {
                        rawItems = await getFormProvider(custForm.provider).fetchData({
                            form_key: custForm.form_name,
                            external_id: custForm.item_id || null,
                            code: custForm.code || null,
                            customer_name: targetCust?.name || "",
                        });
                    } catch {
                        rawItems = [];
                    }
                    if (rawItems.length === 0 && custForm.provider === "mike") {
                        rawItems = await getFormProvider("survey").fetchData({
                            form_key: custForm.form_name,
                            external_id: custForm.item_id || null,
                            code: custForm.code || null,
                            customer_name: targetCust?.name || "",
                        });
                    }
                    rawFormLines = rawItems
                        .map((it) => {
                            const k = String(it.label || "").trim();
                            const v = String(it.value || "").trim();
                            return k && v ? `${k}: ${v.slice(0, 120)}` : "";
                        })
                        .filter(Boolean)
                        .slice(0, 35);
                } catch {
                    // non-fatal
                }
            }

            const formPassportNo = String(
                formFields.passport_no || formFields.passport_number || custArchive?.passport_no || "",
            )
                .trim()
                .toUpperCase();
            const committedTrack = (stdData.application_tracks || []).find((t) => t.status === "committed");
            const activeCountries = (stdData.application_tracks || [])
                .filter((t) => t.status === "committed" || t.status === "active")
                .map((t) => `${t.country}(${t.status === "committed" ? "已锁定" : "在办"})`);
            const bookedPlaces = orderAccounts
                .map((a) => {
                    const parts = [a.country || "", a.actual_place || a.expected_place || ""].filter(Boolean);
                    return parts.length ? `${parts.join(" ")}` : "";
                })
                .filter(Boolean);

            const auditContextLines: string[] = [
                `订单号：${order.id}${order.source ? `（来源：${order.source}）` : ""}`,
                targetCust
                    ? `当前申请人：${targetCust.name || "未知"}｜签证类型：${targetCust.visa_type || "未知"}｜出发地：${targetCust.departure || "未知"}｜目的地：${targetCust.destination || committedTrack?.country || "未知"}`
                    : "",
                orderCustomers.length > 1
                    ? `同订单全部申请人：${orderCustomers.map((c) => c.name).filter(Boolean).join("、")}`
                    : "",
                activeCountries.length > 0 ? `申请国家轨道：${activeCountries.join(" / ")}` : "",
                bookedPlaces.length > 0 ? `预约递签位置/时间：${bookedPlaces.join("；")}` : "",
                custArchive
                    ? `客户档案：${[
                          custArchive.passport_no ? `护照号 ${custArchive.passport_no}` : "",
                          custArchive.passport_expiry ? `护照到期 ${custArchive.passport_expiry}` : "",
                          custArchive.dob ? `出生日期 ${custArchive.dob}` : "",
                          custArchive.gender ? `性别 ${custArchive.gender}` : "",
                          custArchive.phone ? `手机 ${custArchive.phone}` : "",
                      ]
                          .filter(Boolean)
                          .join("，")}`
                    : "",
                Object.keys(formFields).length > 0
                    ? `表单提取字段：${Object.entries(formFields)
                          .filter(([, v]) => String(v || "").trim())
                          .map(([k, v]) => `${k}=${String(v).trim()}`)
                          .join("，")}`
                    : "",
                order.remark ? `订单备注：${String(order.remark).slice(0, 200)}` : "",
                rawFormLines.length > 0 ? `表单完整填写摘录：\n${rawFormLines.join("\n").slice(0, 1200)}` : "",
            ].filter(Boolean);
            const orderAuditContext = auditContextLines.join("\n");

            type ClassifyMethod = "filename" | "pdf_rule" | "pdf_llm" | "vision" | "fallback";
            type ExtractedAppointment = {
                kind: "appointment";
                actual_place: string;
                city: string;
                applicants: Array<{
                    name: string;
                    reference_number: string;
                    passport_no: string;
                    appointment_time: string;
                    visa_category: string;
                }>;
            };
            type ExtractedPassport = {
                kind: "passport";
                surname_pinyin?: string;
                givenname_pinyin?: string;
                passport_no?: string;
                dob?: string;
                gender?: string;
                passport_expiry?: string;
            };
            type ClassifiedItem = {
                filename: string;
                url: string;
                category: string;
                method: ClassifyMethod;
                extracted?: ExtractedAppointment | ExtractedPassport;
                review_warning?: string | null;
            };

            const FILENAME_RULES: Array<[RegExp, string]> = [
                [/预约信|预约单|申请表|审核表|签证中心|appointment|application|checklist|\btls\b|\bvfs\b|\bfv\b|visa[\s_-]*(form|app|checklist|receipt)/i, "签证申请表/预约单"],
                [/解释信|同意函|声明书|说明信|cover\s*letter|consent|declaration|explanation/i, "解释信/同意函"],
                [/证件照|白底照|大一寸|小二寸|照片|\bphoto\b|portrait|id[\s_-]*photo/i, "证件照"],
                [/机票|航班|air\s*ticket|flight|e-?ticket|boarding|itinerary[\s+&-]*ticket|\bticket\b/i, "机票预订单"],
                [/酒店|住宿|hotel|booking|accommodation/i, "酒店预订单"],
                [/行程|itinerary|schedule|travel\s*plan/i, "行程单"],
                // 社保/完税/营业执照必须在旅行保险之前匹配，避免 Social Insurance 误判为旅行保险
                [/社保|社会保险|参保证明|social\s*insurance/i, "社保证明"],
                [/个税|完税|纳税|income\s*tax|tax\s*payment/i, "完税证明"],
                [/营业执照|business\s*license/i, "营业执照"],
                [/在职|在读|工作证明|收入证明|准假|employment|student|school|offer|\bcas\b|i-20/i, "在职/在读证明"],
                [/保单|旅行保险|医疗保险|境外险|保险|travel\s*insurance|medical\s*insurance|insurance|policy/i, "旅行保险"],
                [/户口|身份证|结婚证|出生证|亲属|关系证明|identity\s*card|id\s*card|household\s*register|hukou|marriage|birth|family/i, "身份/亲属证明"],
                [/流水|银行|存款|资产|房产|车产|bank|statement|balance|deposit|asset/i, "银行流水"],
                [/邀请|invitation/i, "邀请函"],
                [/护照|passport/i, "护照首页"],
            ];

            const PDF_CONTENT_RULES: Array<[RegExp, string]> = [
                // 预约单/保单必须在护照与酒店之前匹配（预约信正文含 Passport Number，保单含住宿/行程字样）
                [/appointment\s*(letter|confirmation|date)|visa\s*application\s*(centre|center|form)|tlscontact|vfs\s*global|france-visas|预约单|预约信|签证申请表/i, "签证申请表/预约单"],
                [/travel\s*insurance|policy\s*(no|number)|insured\s*person|schengen[\s\S]{0,40}insurance|旅行保险|电子保单|保险单|保单号|境外医疗保险/i, "旅行保险"],
                [/e-?ticket|boarding\s*pass|flight\s*(no|number|itinerary|booking)|airline|电子客票|客票行程单|航班号|机票预订单/i, "机票预订单"],
                [/hotel\s*(booking|confirmation|reservation)|check-?in[\s\S]{0,60}check-?out|booking\.com|agoda|accommodation|酒店预订单|入住日期|退房日期/i, "酒店预订单"],
                [/bank\s*statement|account\s*balance|transaction\s*(history|details)|银行流水|账户余额|交易明细|活期明细|存款证明/i, "银行流水"],
                [/social\s*insurance|社会保险|参保证明|养老保险[\s\S]{0,40}医疗保险/i, "社保证明"],
                [/income\s*tax|tax\s*payment|个人所得税|完税证明|纳税记录/i, "完税证明"],
                [/business\s*license|unified\s*social\s*credit|营业执照|统一社会信用代码/i, "营业执照"],
                [/certificate\s*of\s*employment|leave\s*approval|monthly\s*salary|student\s*status|enrollment|在职证明|在读证明|工作证明|收入证明|准假证明/i, "在职/在读证明"],
                [/invitation\s*letter|hereby\s*invite|邀请函|邀请信/i, "邀请函"],
                [/cover\s*letter|consent\s*letter|解释信|同意函|情况说明/i, "解释信/同意函"],
                [/travel\s*itinerary|day\s*1[\s\S]{0,120}day\s*2|行程单|行程安排/i, "行程单"],
                [/resident\s*identity|household\s*register|marriage\s*certificate|birth\s*certificate|户口本|居民身份证|身份证|结婚证|出生证明|亲属关系证明/i, "身份/亲属证明"],
                [/中华人民共和国护照|passport\s*(no|number)|surname[\s\S]{0,40}given\s*name|护照号/i, "护照首页"],
            ];

            const CITY_ALIASES: Array<[RegExp, string]> = [
                [/\bBeijing\b|北京/i, "北京"],
                [/\bShanghai\b|上海/i, "上海"],
                [/\bGuangzhou\b|广州/i, "广州"],
                [/\bChengdu\b|成都/i, "成都"],
                [/\bShenyang\b|沈阳/i, "沈阳"],
                [/\bWuhan\b|武汉/i, "武汉"],
                [/\bChangsha\b|长沙/i, "长沙"],
                [/\bChongqing\b|重庆/i, "重庆"],
                [/\bNanjing\b|南京/i, "南京"],
                [/\bHangzhou\b|杭州/i, "杭州"],
                [/\bShenzhen\b|深圳/i, "深圳"],
                [/\bXi'?an\b|西安/i, "西安"],
                [/\bKunming\b|昆明/i, "昆明"],
                [/\bFuzhou\b|福州/i, "福州"],
                [/\bJinan\b|济南/i, "济南"],
                [/\bLondon\b|伦敦/i, "伦敦"],
                [/\bManchester\b|曼彻斯特/i, "曼彻斯特"],
                [/\bEdinburgh\b|爱丁堡/i, "爱丁堡"],
            ];

            const extractTlsFallback = (rawText: string): { actual_place: string; city: string } => {
                const txt = String(rawText || "");
                let city = "";
                for (const [re, label] of CITY_ALIASES) {
                    if (re.test(txt)) {
                        city = label;
                        break;
                    }
                }
                let dateStr = "";
                const mIso = txt.match(/(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}:\d{2}))?/);
                const mDmy = txt.match(/(\d{1,2})[-/](\d{1,2})[-/](20\d{2})(?:\s+(\d{1,2}:\d{2}))?/);
                const mCn = txt.match(/(20\d{2})年(\d{1,2})月(\d{1,2})日(?:\s*(\d{1,2}:\d{2}))?/);
                if (mIso) {
                    dateStr = `${mIso[1]}-${mIso[2].padStart(2, "0")}-${mIso[3].padStart(2, "0")}${mIso[4] ? ` ${mIso[4]}` : ""}`;
                } else if (mDmy) {
                    dateStr = `${mDmy[3]}-${mDmy[2].padStart(2, "0")}-${mDmy[1].padStart(2, "0")}${mDmy[4] ? ` ${mDmy[4]}` : ""}`;
                } else if (mCn) {
                    dateStr = `${mCn[1]}-${mCn[2].padStart(2, "0")}-${mCn[3].padStart(2, "0")}${mCn[4] ? ` ${mCn[4]}` : ""}`;
                }
                const actual_place = [dateStr, city].filter(Boolean).join(" ").trim();
                return { actual_place, city };
            };

            const uploadsDir = path.join(process.cwd(), "data", "uploads");
            const mediaDir = path.join(process.cwd(), "data", "media");
            const llmReady = isLlmConfigured();

            const resolveDiskPath = (f: any): string => {
                const candidates: string[] = [];
                if (f?.storage_path) {
                    const sp = String(f.storage_path).trim();
                    if (sp) {
                        candidates.push(path.isAbsolute(sp) ? sp : path.resolve(process.cwd(), sp));
                        const baseSp = path.basename(sp.split("?")[0]);
                        if (baseSp) {
                            candidates.push(path.join(uploadsDir, baseSp));
                            candidates.push(path.join(mediaDir, baseSp));
                        }
                    }
                }
                const urlStr = String(f?.url || "").trim();
                if (urlStr) {
                    const fname = path.basename(urlStr.split("?")[0]);
                    if (fname) {
                        candidates.push(path.join(uploadsDir, fname));
                        candidates.push(path.join(mediaDir, fname));
                    }
                }
                for (const c of candidates) {
                    try {
                        if (c && fs.existsSync(c) && fs.statSync(c).isFile()) return c;
                    } catch {
                        // ignore
                    }
                }
                return "";
            };

            const matchCategory = (raw: string): string | null => {
                const txt = String(raw || "").trim();
                if (!txt) return null;
                for (const cat of MATERIAL_CATEGORIES) {
                    if (txt === cat || txt.includes(cat)) return cat;
                }
                return null;
            };

            const IMAGE_MIME: Record<string, string> = {
                ".jpg": "image/jpeg",
                ".jpeg": "image/jpeg",
                ".png": "image/png",
                ".webp": "image/webp",
            };
            const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

            const classifyOne = async (f: any): Promise<ClassifiedItem> => {
                const name = String(f?.filename || f?.name || "").trim();
                const url = String(f?.url || "");
                let category = "其他材料";
                let method: ClassifyMethod = "fallback";

                // Tier 1 (0ms): 文件名关键词匹配
                for (const [re, cat] of FILENAME_RULES) {
                    if (re.test(name)) {
                        category = cat;
                        method = "filename";
                        break;
                    }
                }

                const diskPath = resolveDiskPath(f);
                const ext = path.extname(name || diskPath).toLowerCase();
                let cachedPdfBuf: Buffer | null = null;
                let cachedPdfText: string | null = null;
                let cachedPdfJpegs: string[] | null = null;
                let cachedImageDataUrl: string | null = null;

                const ensurePdf = async () => {
                    if (!diskPath || ext !== ".pdf") return null;
                    if (!cachedPdfBuf) {
                        cachedPdfBuf = fs.readFileSync(diskPath);
                    }
                    if (cachedPdfText === null) {
                        const rawText = await extractPdfTextAsync(cachedPdfBuf, 6);
                        cachedPdfText = rawText.replace(/\s+/g, " ").trim();
                    }
                    return { buf: cachedPdfBuf, text: cachedPdfText };
                };

                const ensurePdfJpegDataUrls = () => {
                    if (!diskPath || ext !== ".pdf") return [];
                    if (cachedPdfJpegs !== null) return cachedPdfJpegs;
                    if (!cachedPdfBuf) {
                        cachedPdfBuf = fs.readFileSync(diskPath);
                    }
                    const imgs = extractPdfEmbeddedJpegs(cachedPdfBuf, 2);
                    cachedPdfJpegs = imgs.map((b) => `data:image/jpeg;base64,${b.toString("base64")}`);
                    return cachedPdfJpegs;
                };

                const ensureImageDataUrl = () => {
                    if (!diskPath || !IMAGE_MIME[ext]) return null;
                    if (cachedImageDataUrl) return cachedImageDataUrl;
                    const stat = fs.statSync(diskPath);
                    if (stat.size > 0 && stat.size <= MAX_IMAGE_BYTES) {
                        const b64 = fs.readFileSync(diskPath).toString("base64");
                        cachedImageDataUrl = `data:${IMAGE_MIME[ext]};base64,${b64}`;
                        return cachedImageDataUrl;
                    }
                    return null;
                };

                if (category === "其他材料" && diskPath) {
                    // Tier 2: PDF 正文提取 -> 关键词 -> LLM 兜底
                    if (ext === ".pdf") {
                        try {
                            const pdf = await ensurePdf();
                            if (pdf && pdf.text.length > 20) {
                                for (const [re, cat] of PDF_CONTENT_RULES) {
                                    if (re.test(pdf.text)) {
                                        category = cat;
                                        method = "pdf_rule";
                                        break;
                                    }
                                }
                                if (category === "其他材料" && llmReady) {
                                    const reply = await llmChat(
                                        [
                                            {
                                                role: "system",
                                                content: `你是签证材料分类助手。请根据 PDF 文本片段，从以下类别中选择最匹配的一个，只回复类别名称本身：${MATERIAL_CATEGORIES.join("、")}`,
                                            },
                                            {
                                                role: "user",
                                                content: `文件名：${name}\n正文片段：\n${pdf.text.slice(0, 1500)}`,
                                            },
                                        ],
                                        { temperature: 0, maxTokens: 100 },
                                    );
                                    const matched = matchCategory(reply);
                                    if (matched) {
                                        category = matched;
                                        method = "pdf_llm";
                                    }
                                }
                            } else if (llmReady) {
                                // 扫描版/纯图片 PDF：提取内嵌 JPEG 页面交由 Vision 分类（如 VISA.pdf 实际是护照扫描件）
                                const pdfImgs = ensurePdfJpegDataUrls();
                                if (pdfImgs.length > 0) {
                                    const reply = await llmChat(
                                        [
                                            {
                                                role: "user",
                                                content: [
                                                    {
                                                        type: "text",
                                                        text: `请判断这份扫描 PDF 签证材料属于以下哪一类，只回复类别名称本身：\n${MATERIAL_CATEGORIES.join("、")}`,
                                                    },
                                                    {
                                                        type: "image_url",
                                                        image_url: { url: pdfImgs[0], detail: "low" },
                                                    },
                                                ],
                                            },
                                        ],
                                        { temperature: 0, maxTokens: 60 },
                                    );
                                    const matched = matchCategory(reply);
                                    if (matched) {
                                        category = matched;
                                        method = "vision";
                                    }
                                }
                            }
                        } catch {
                            // gracefully fall back to 其他材料
                        }
                    } else if (IMAGE_MIME[ext] && llmReady) {
                        // Tier 3: 图片多模态 Vision 识别（<= 4MB，任何异常静默降级）
                        try {
                            const dataUrl = ensureImageDataUrl();
                            if (dataUrl) {
                                const reply = await llmChat(
                                    [
                                        {
                                            role: "user",
                                            content: [
                                                {
                                                    type: "text",
                                                    text: `请判断这张签证申请材料图片属于以下哪一类，只回复类别名称本身：\n${MATERIAL_CATEGORIES.join("、")}`,
                                                },
                                                {
                                                    type: "image_url",
                                                    image_url: { url: dataUrl, detail: "low" },
                                                },
                                            ],
                                        },
                                    ],
                                    { temperature: 0, maxTokens: 200 },
                                );
                                const matched = matchCategory(reply);
                                if (matched) {
                                    category = matched;
                                    method = "vision";
                                }
                            }
                        } catch {
                            // LLM endpoint may not support image_url; silently fall back to 其他材料
                        }
                    }
                }

                // Structured Auto-Extraction (additive, never blocks or fails classification)
                let extracted: ExtractedAppointment | ExtractedPassport | undefined;
                if (category === "签证申请表/预约单" && ext === ".pdf" && diskPath) {
                    try {
                        const pdf = await ensurePdf();
                        if (pdf) {
                            const parsed = parseVfsAppointmentPdf(pdf.buf);
                            const firstTime = parsed.applicants[0]?.appointment_time || "";
                            let city = parsed.city || "";
                            let actual_place = [firstTime, city].filter(Boolean).join(" ").trim();
                            if (!actual_place || !city) {
                                const fb = extractTlsFallback(parsed.raw_text || pdf.text);
                                if (!city && fb.city) city = fb.city;
                                if (!actual_place && fb.actual_place) actual_place = fb.actual_place;
                                else if (firstTime && city && !actual_place.includes(city)) {
                                    actual_place = `${firstTime} ${city}`.trim();
                                }
                            }
                            if (actual_place || city || parsed.applicants.length > 0) {
                                extracted = {
                                    kind: "appointment",
                                    actual_place,
                                    city,
                                    applicants: parsed.applicants,
                                };
                            }
                        }
                    } catch {
                        // non-fatal
                    }
                } else if (category === "护照首页" && llmReady && diskPath) {
                    try {
                        const passportPrompt =
                            '请从护照首页中提取以下信息并以纯 JSON 返回（缺失字段留空字符串）：{"surname_pinyin":"","givenname_pinyin":"","passport_no":"","dob":"YYYY-MM-DD","gender":"M或F","passport_expiry":"YYYY-MM-DD"}';
                        let reply = "";
                        if (IMAGE_MIME[ext]) {
                            const dataUrl = ensureImageDataUrl();
                            if (dataUrl) {
                                reply = await llmChat(
                                    [
                                        {
                                            role: "user",
                                            content: [
                                                { type: "text", text: passportPrompt },
                                                { type: "image_url", image_url: { url: dataUrl, detail: "low" } },
                                            ],
                                        },
                                    ],
                                    { temperature: 0, maxTokens: 200 },
                                );
                            }
                        } else if (ext === ".pdf") {
                            const pdf = await ensurePdf();
                            if (pdf && pdf.text.length > 20) {
                                reply = await llmChat(
                                    [
                                        { role: "system", content: passportPrompt },
                                        { role: "user", content: pdf.text.slice(0, 1500) },
                                    ],
                                    { temperature: 0, maxTokens: 200 },
                                );
                            }
                        }
                        const obj = extractJson(reply);
                        if (obj && typeof obj === "object") {
                            const clean = (v: any) => String(v ?? "").trim() || undefined;
                            const p: ExtractedPassport = {
                                kind: "passport",
                                surname_pinyin: clean(obj.surname_pinyin),
                                givenname_pinyin: clean(obj.givenname_pinyin),
                                passport_no: clean(obj.passport_no),
                                dob: clean(obj.dob),
                                gender: clean(obj.gender),
                                passport_expiry: clean(obj.passport_expiry),
                            };
                            if (
                                p.surname_pinyin ||
                                p.givenname_pinyin ||
                                p.passport_no ||
                                p.dob ||
                                p.gender ||
                                p.passport_expiry
                            ) {
                                extracted = p;
                            }
                        }
                    } catch {
                        // non-fatal
                    }
                }

                // AI + 规则订单交叉质检：结合本订单信息、客户档案、预约时间/城市与表单完整数据进行核验
                let review_warning: string | null = null;
                try {
                    // 1) 文件大小/空文件检查
                    if (diskPath) {
                        const sz = fs.statSync(diskPath).size;
                        if (sz < 200) {
                            review_warning = "文件损坏或为空";
                        }
                    }

                    // 2) 基于结构化提取结果的确定性检查（护照有效期/护照号不符/预约单过期或日期不符）
                    if (!review_warning && extracted?.kind === "passport") {
                        if (extracted.passport_expiry) {
                            const expTs = Date.parse(extracted.passport_expiry);
                            if (Number.isFinite(expTs)) {
                                const daysLeft = Math.floor((expTs - Date.now()) / 86400_000);
                                if (daysLeft < 0) {
                                    review_warning = `护照已过期(${extracted.passport_expiry})`;
                                } else if (daysLeft < 180) {
                                    review_warning = `护照有效期不足6月`;
                                }
                            }
                        }
                        if (!review_warning && extracted.passport_no && formPassportNo) {
                            const extPn = extracted.passport_no.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
                            const frmPn = formPassportNo.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
                            if (extPn && frmPn && extPn !== frmPn) {
                                review_warning = `护照号与订单不符(${extPn})`;
                            }
                        }
                    } else if (!review_warning && extracted?.kind === "appointment" && extracted.actual_place) {
                        const dm = extracted.actual_place.match(/(\d{4}-\d{2}-\d{2})/);
                        if (dm) {
                            const apptTs = Date.parse(`${dm[1]}T23:59:59`);
                            if (Number.isFinite(apptTs) && apptTs < Date.now() - 86400_000) {
                                review_warning = `预约单已过期(${dm[1]})`;
                            }
                        }
                    }

                    // 3) AI 订单数据交叉质检（PDF 正文或图片 Vision）
                    if (!review_warning && llmReady && diskPath) {
                        const todayStr = new Date().toISOString().slice(0, 10);
                        const reviewInstruction =
                            `你是签证材料初审专员（今天 ${todayStr}）。当前材料类别：「${category}」。\n` +
                            `以下是该订单与申请人的真实基准数据，请拿材料内容与这些数据逐项交叉核对：\n` +
                            `${orderAuditContext}\n\n` +
                            `请重点核查：\n` +
                            `1. 人物一致（最高优先级）：仔细核对文档中出现的中文姓名、拼音姓名、护照号、身份证号、出生日期，只要明确出现其他人的名字（不在本订单申请人名单内），必须判为不通过（例如「非本人(文档为刘忆)」）；\n` +
                            `2. 目的地与领区一致：机票/酒店/行程单/预约单/保险的目的地国家与城市是否与本订单目的地、申请国轨道、预约递签信息一致；\n` +
                            `3. 行程/机票/时间一致性：同一文档内行程单与机票/酒店的日期和城市是否互相冲突；证件/流水/在职证明/预约单是否过期；机票/酒店/保险起止日期是否覆盖出行时间且不早于递签日；\n` +
                            `4. 材料硬伤：画面模糊/反光/关键信息裁切、缺公章或签字、空白损坏、申根保险保额不足3万欧元、非签证材料。\n` +
                            `只返回纯 JSON：{"ok": true或false, "warning": "无问题留空；若是无关/非签证材料直接写画面或文档内容本身（如「宠物疫苗本」「人像与猫自拍」，不要加「非签证材料」前缀）；其余问题写极简短语（18字以内，如「非本人(文档为刘忆)」「目的地不符(新西兰)」「机票与行程日期冲突」「已过期」「缺公章」），不要解释"}`;

                        let reviewReply = "";
                        if (ext === ".pdf") {
                            const pdf = await ensurePdf();
                            const pdfImgs = ensurePdfJpegDataUrls();
                            if (pdf && pdf.text.length >= 20) {
                                // 若 PDF 同时包含正文与内嵌扫描页/机票截图（混合型 PDF），一并交给模型交叉核对
                                if (pdfImgs.length > 0 && /机票|行程|酒店|签证|申请表|预约/.test(category)) {
                                    reviewReply = await llmChat(
                                        [
                                            {
                                                role: "user",
                                                content: [
                                                    {
                                                        type: "text",
                                                        text: `${reviewInstruction}\n\n文件名：${name}\n正文内容：\n${pdf.text.slice(0, 2600)}`,
                                                    },
                                                    ...pdfImgs.map((u) => ({
                                                        type: "image_url" as const,
                                                        image_url: { url: u, detail: "auto" as const },
                                                    })),
                                                ],
                                            },
                                        ],
                                        { temperature: 0, maxTokens: 1500 },
                                    );
                                } else {
                                    reviewReply = await llmChat(
                                        [
                                            { role: "system", content: reviewInstruction },
                                            { role: "user", content: `文件名：${name}\n正文内容：\n${pdf.text.slice(0, 2600)}` },
                                        ],
                                        { temperature: 0, maxTokens: 1500 },
                                    );
                                }
                            } else if (pdfImgs.length > 0) {
                                // 扫描版/纯图片 PDF：提取内嵌 JPEG 页面直接交由多模态 Vision 模型审阅
                                reviewReply = await llmChat(
                                    [
                                        {
                                            role: "user",
                                            content: [
                                                { type: "text", text: `${reviewInstruction}\n文件名：${name}` },
                                                ...pdfImgs.map((u) => ({
                                                    type: "image_url" as const,
                                                    image_url: { url: u, detail: "auto" as const },
                                                })),
                                            ],
                                        },
                                    ],
                                    { temperature: 0, maxTokens: 1500 },
                                );
                            }
                        } else if (IMAGE_MIME[ext]) {
                            const dataUrl = ensureImageDataUrl();
                            if (dataUrl) {
                                reviewReply = await llmChat(
                                    [
                                        {
                                            role: "user",
                                            content: [
                                                { type: "text", text: `${reviewInstruction}\n文件名：${name}` },
                                                { type: "image_url", image_url: { url: dataUrl, detail: "auto" } },
                                            ],
                                        },
                                    ],
                                    { temperature: 0, maxTokens: 1500 },
                                );
                            }
                        }
                        const rObj = extractJson(reviewReply);
                        if (rObj && typeof rObj === "object" && rObj.ok === false) {
                            const w = String(rObj.warning || "").trim();
                            if (w) review_warning = w.slice(0, 80);
                        }
                    }
                } catch (err) {
                    console.warn("[classify-materials] review check error:", err);
                }

                return {
                    filename: name,
                    url,
                    category,
                    method,
                    ...(extracted ? { extracted } : {}),
                    ...(review_warning ? { review_warning } : {}),
                };
            };

            // 限制并发度为 3，保持返回顺序与输入一致
            const items: ClassifiedItem[] = new Array(files.length);
            let cursor = 0;
            const concurrency = Math.min(3, Math.max(1, files.length));
            await Promise.all(
                Array.from({ length: concurrency }, async () => {
                    while (true) {
                        const idx = cursor++;
                        if (idx >= files.length) break;
                        items[idx] = await classifyOne(files[idx]);
                    }
                }),
            );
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
            const targetTrack = prevTracks.find((t) => t.country === country && t.status !== "archived");
            const nextTracks = prevTracks.map((t) =>
                t.id === targetTrack?.id
                    ? { ...t, status: "primary" as const, updated_time: now, note: note || t.note }
                    : { ...t, status: "archived" as const, updated_time: now },
            );
            if (!targetTrack) {
                nextTracks.push({
                    id: nanoid(6),
                    country,
                    visa_type: visaType,
                    platforms,
                    status: "primary",
                    created_time: now,
                    updated_time: now,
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

            await ctx.setPluginData(STANDARD_PLUGIN_ID, {
                country_tracks: nextTracks,
                draft: nextDraft,
                confirmed: nextConfirmed,
                forms: nextForms,
                ...countryChangeMaterials(std, oldCountry, country, now),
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
            const trackId = String(payload?.track_id || "").trim();
            if (order.cancelled_at) throw "已取消的订单不能锁定递签国";
            const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
            const customers = std.draft?.customers || std.confirmed?.customers || [];
            const now = Date.now();
            const oldCountry = customers[0]?.destination || (order.visa_type === "fr" ? "法国" : order.visa_type === "es" ? "西班牙" : "");

            if (!country) throw "请选择递签国";
            const savedTracks = std.country_tracks || [];
            const tracks = savedTracks.length === 0 && country === oldCountry ? [{
                id: "virtual-primary",
                country,
                visa_type: order.visa_type || (country === "法国" ? "fr" : country === "西班牙" ? "es" : "schengen"),
                platforms: (country === "法国" ? ["fv", "tls"] : country === "西班牙" ? ["bls"]
                    : ["德国", "瑞士", "英国"].includes(country) ? ["tls"] : ["vfs"]) as PoolPlatform[],
                status: "primary" as const,
                created_time: order.create_time || now,
            }] : savedTracks;
            const candidates = tracks.filter((t) => t.status !== "archived" && t.country === country && (!trackId || t.id === trackId));
            if (candidates.length !== 1) throw "请选择有效的递签路线";
            const [target] = candidates;
            const nextTracks = tracks.map((t) =>
                t.id === target.id
                    ? { ...t, id: t.id === "virtual-primary" ? nanoid(6) : t.id, status: "committed" as const, updated_time: now }
                    : t.status === "archived" ? t : { ...t, status: "archived" as const, updated_time: now },
            );

            const Repository = (await import("../../../../lib/repository")).default;
            const accountRepo = Repository.instance<any>("AccountPool");
            const allAccounts = (await accountRepo.find({ order_id: order.id })).filter((a) => !a.archived && !a.delete_time);
            const isTarget = (a: typeof allAccounts[number]) => {
                const dest = String(a.destination || "").trim();
                if (dest) return dest === country;
                const platforms = (a.platforms || []) as PoolPlatform[];
                if (platforms.some((p) => p === "bls" || p === "es")) return country === "西班牙";
                if (platforms.includes("fv")) return country === "法国";
                const possibleTracks = tracks.filter((track) => track.status !== "archived"
                    && track.platforms.some((platform) => platforms.some((accountPlatform) => accountPlatform === platform)));
                // Legacy accounts without a unique route need manual review.
                return possibleTracks.length !== 1 || possibleTracks[0].id === target.id;
            };
            const visaType = target.visa_type;
            let archivedCount = 0;
            for (const a of allAccounts.filter((acc) => !isTarget(acc))) {
                await accountRepo.update({ id: a.id }, { archived: true, archived_reason: '已锁定 ' + country + ' 递签', update_time: now });
                archivedCount++;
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
                ...countryChangeMaterials(std, oldCountry, country, now),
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
