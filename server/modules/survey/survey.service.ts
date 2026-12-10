import fs from "fs";
import path from "path";
import { nanoid } from "nanoid";
import Repository from "../../lib/repository";
import { codeGenerate } from "../../methods/crypto";
import { maybeSamePerson } from "../../lib/name-match";
import type {
    SurveyFieldEntity,
    SurveyFieldType,
    SurveyFormBrief,
    SurveyGroupedRecord,
    SurveyHistoryResult,
    SurveyRadioEntity,
    SurveyRecordEntity,
    SurveySettingEntity,
    SurveyTheme,
} from "../../../shared/modules/survey/survey.entity";
import type { OrderEntity } from "../../../shared/modules/order/order.entity";
import {
    STANDARD_PLUGIN_ID,
    effectiveCustomers,
    type StandardPluginData,
} from "../../../shared/modules/order/plugins/standard.manifest";

const fieldRepo: Repository<SurveyFieldEntity> = Repository.instance("SurveyField");
const radioRepo: Repository<SurveyRadioEntity> = Repository.instance("SurveyRadio");
const recordRepo: Repository<SurveyRecordEntity> = Repository.instance("SurveyRecord");
const settingRepo: Repository<SurveySettingEntity> = Repository.instance("SurveySetting");
const orderRepo: Repository<OrderEntity> = Repository.instance("Order");

const RECORD_NOTE_FIELD_ID = "__record_note__";
const LINK_EXPIRE_DAYS = 30;
const UPLOADS_DIR = path.resolve(process.cwd(), "data/uploads");

export function buildFillUrl(itemId: string, code: string): string {
    const base = String(process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
    return `${base}/fill?t=${itemId}#code:${code}`;
}

export function buildPublicFormUrl(firstFieldId: string): string {
    const base = String(process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
    return `${base}/fill?t=${firstFieldId}`;
}

export async function getFormTheme(formName: string): Promise<SurveyTheme | null> {
    if (!formName) return null;
    const row = await settingRepo.findOne({ key: `form_theme:${formName}` });
    if (!row) return null;
    if (row.value && typeof row.value === "object") return row.value as SurveyTheme;
    if (typeof row.value === "string" && row.value.trim()) {
        try {
            return JSON.parse(row.value) as SurveyTheme;
        } catch {
            return null;
        }
    }
    return null;
}

export async function getFieldList(formName: string): Promise<SurveyFieldEntity[]> {
    const [fields, allRadios] = await Promise.all([
        fieldRepo.find({ form_name: formName }, { limit: 1000 }),
        radioRepo.find({}, { limit: 5000 }),
    ]);
    fields.sort((a, b) => (a.position || 0) - (b.position || 0));
    const radioMap = new Map<string, SurveyRadioEntity[]>();
    for (const r of allRadios) {
        const arr = radioMap.get(r.field_id) || [];
        arr.push(r);
        radioMap.set(r.field_id, arr);
    }
    return fields.map((f) => ({
        ...f,
        radios: radioMap.get(f.id) || [],
    }));
}

export async function getFormNameByField(fieldId: string): Promise<string> {
    const f = await fieldRepo.findOne({ id: fieldId });
    return f?.form_name || "";
}

export async function getFirstFieldId(formName: string): Promise<string | null> {
    const fields = await fieldRepo.find({ form_name: formName }, { limit: 500 });
    if (fields.length === 0) return null;
    fields.sort((a, b) => (a.position || 0) - (b.position || 0));
    return fields[0].id;
}

export async function getFormBriefList(): Promise<SurveyFormBrief[]> {
    const [allFields, allRecords] = await Promise.all([
        fieldRepo.find({}, { limit: 5000 }),
        recordRepo.find({}, { limit: 50000 }),
    ]);

    const formMap = new Map<
        string,
        { fields: SurveyFieldEntity[]; items: Set<string>; lastSubmit: number }
    >();
    const fieldToForm = new Map<string, string>();

    for (const f of allFields) {
        const name = String(f.form_name || "").trim();
        if (!name) continue;
        fieldToForm.set(f.id, name);
        let entry = formMap.get(name);
        if (!entry) {
            entry = { fields: [], items: new Set(), lastSubmit: 0 };
            formMap.set(name, entry);
        }
        entry.fields.push(f);
    }

    for (const r of allRecords) {
        if (r.field_id === RECORD_NOTE_FIELD_ID) continue;
        const formName = fieldToForm.get(r.field_id);
        if (!formName) continue;
        const entry = formMap.get(formName);
        if (!entry) continue;
        entry.items.add(r.item_id);
        const t = r.update_time || r.create_time || 0;
        if (t > entry.lastSubmit) entry.lastSubmit = t;
    }

    const out: SurveyFormBrief[] = [];
    for (const [form_name, entry] of formMap.entries()) {
        entry.fields.sort((a, b) => (a.position || 0) - (b.position || 0));
        out.push({
            form_name,
            records_num: entry.items.size,
            last_submit: entry.lastSubmit,
            first_field_id: entry.fields[0]?.id || null,
            field_count: entry.fields.length,
        });
    }
    return out;
}

export async function createForm(formName: string): Promise<{ form_name: string; first_field_id: string }> {
    const name = String(formName || "").trim();
    if (!name) throw "表单名称不能为空";
    const exist = await fieldRepo.findOne({ form_name: name });
    if (exist) throw "同名表单已存在";

    const now = Date.now();
    const id = nanoid(6);
    await fieldRepo.insert({
        id,
        form_name: name,
        field_name: "中文姓名",
        field_type: "text",
        required: true,
        disabled: false,
        comment: "",
        placeholder: "请输入姓名",
        position: 1,
        create_time: now,
        update_time: now,
        delete_time: null,
    });
    return { form_name: name, first_field_id: id };
}

export async function renameForm(formName: string, newName: string): Promise<void> {
    const oldN = String(formName || "").trim();
    const nextN = String(newName || "").trim();
    if (!oldN || !nextN) throw "表单名称不能为空";
    if (oldN === nextN) return;
    const exist = await fieldRepo.findOne({ form_name: nextN });
    if (exist) throw "目标表单名已存在";
    const rows = await fieldRepo.find({ form_name: oldN }, { limit: 1000 });
    if (rows.length === 0) throw "原表单不存在";
    for (const r of rows) {
        await fieldRepo.update({ id: r.id }, { form_name: nextN });
    }
    const theme = await settingRepo.findOne({ key: `form_theme:${oldN}` });
    if (theme) {
        await settingRepo.update({ id: theme.id }, { key: `form_theme:${nextN}` });
    }
}

export async function deleteForm(formName: string): Promise<void> {
    const fields = await fieldRepo.find({ form_name: formName }, { limit: 1000 });
    for (const f of fields) {
        const radios = await radioRepo.find({ field_id: f.id }, { limit: 500 });
        for (const r of radios) await radioRepo.delete({ id: r.id });
        const recs = await recordRepo.find({ field_id: f.id }, { limit: 10000 });
        for (const rec of recs) await recordRepo.delete({ id: rec.id });
        await fieldRepo.delete({ id: f.id });
    }
}

export async function createField(input: {
    form_name: string;
    field_name: string;
    field_type: SurveyFieldType;
    required?: boolean;
    comment?: string;
    placeholder?: string;
}): Promise<SurveyFieldEntity> {
    const form_name = String(input.form_name || "").trim();
    const field_name = String(input.field_name || "").trim();
    if (!form_name || !field_name) throw "表单名与字段名不能为空";
    const existing = await fieldRepo.find({ form_name }, { limit: 1000 });
    if (existing.some((f) => f.field_name === field_name)) throw "该表单下已存在同名字段";
    const maxPos = existing.reduce((m, f) => Math.max(m, f.position || 0), 0);
    const now = Date.now();
    const row = await fieldRepo.insert({
        id: nanoid(6),
        form_name,
        field_name,
        field_type: input.field_type || "text",
        required: !!input.required,
        disabled: false,
        comment: String(input.comment || ""),
        placeholder: String(input.placeholder || ""),
        position: maxPos + 1,
        create_time: now,
        update_time: now,
        delete_time: null,
    });
    return { ...row, radios: [] };
}

export async function updateField(
    id: string,
    patch: Partial<Pick<SurveyFieldEntity, "field_name" | "field_type" | "required" | "disabled" | "comment" | "placeholder" | "position">>,
): Promise<SurveyFieldEntity> {
    const cur = await fieldRepo.findOne({ id });
    if (!cur) throw "字段不存在";
    const next: Record<string, any> = {};
    for (const k of ["field_name", "field_type", "required", "disabled", "comment", "placeholder", "position"] as const) {
        if (patch[k] !== undefined) next[k] = patch[k];
    }
    await fieldRepo.update({ id }, next);
    const updated = (await fieldRepo.findOne({ id }))!;
    const radios = await radioRepo.find({ field_id: id }, { limit: 200 });
    return { ...updated, radios };
}

export async function deleteField(id: string): Promise<void> {
    const radios = await radioRepo.find({ field_id: id }, { limit: 200 });
    for (const r of radios) await radioRepo.delete({ id: r.id });
    await fieldRepo.delete({ id });
}

export async function createRadio(input: {
    field_id: string;
    radio_name: string;
    has_input?: boolean;
    input_required?: boolean;
    input_placeholder?: string;
}): Promise<SurveyRadioEntity> {
    if (!input.field_id || !String(input.radio_name || "").trim()) throw "field_id 与选项名不能为空";
    const now = Date.now();
    return radioRepo.insert({
        id: nanoid(6),
        field_id: input.field_id,
        radio_name: String(input.radio_name).trim(),
        useful: true,
        has_input: !!input.has_input,
        input_required: !!input.input_required,
        input_placeholder: String(input.input_placeholder || ""),
        create_time: now,
        update_time: now,
        delete_time: null,
    });
}

export async function updateRadio(
    id: string,
    patch: Partial<Pick<SurveyRadioEntity, "radio_name" | "useful" | "has_input" | "input_required" | "input_placeholder">>,
): Promise<void> {
    const cur = await radioRepo.findOne({ id });
    if (!cur) throw "选项不存在";
    const next: Record<string, any> = {};
    for (const k of ["radio_name", "useful", "has_input", "input_required", "input_placeholder"] as const) {
        if (patch[k] !== undefined) next[k] = patch[k];
    }
    await radioRepo.update({ id }, next);
}

export async function deleteRadio(id: string): Promise<void> {
    await radioRepo.delete({ id });
}

async function getRecords(itemId: string): Promise<SurveyRecordEntity[]> {
    return recordRepo.find({ item_id: itemId }, { limit: 500 });
}

function dropNoteRows(rows: SurveyRecordEntity[]): SurveyRecordEntity[] {
    return rows.filter((r) => r.field_id !== RECORD_NOTE_FIELD_ID);
}

function itemExpireTime(rows: SurveyRecordEntity[]): number {
    let found = 0;
    for (const r of rows) {
        if (r.expire_time && r.expire_time > found) found = r.expire_time;
    }
    return found;
}

async function isLinkExpired(itemId: string): Promise<boolean> {
    const rows = await getRecords(itemId);
    const exp = itemExpireTime(rows);
    return exp > 0 && Date.now() > exp;
}

async function stampLinkExpiry(itemId: string): Promise<void> {
    if (!itemId) return;
    const rows = await getRecords(itemId);
    if (rows.some((r) => (r.expire_time || 0) > 0)) return;
    const expire = Date.now() + LINK_EXPIRE_DAYS * 86400_000;
    for (const r of rows) {
        await recordRepo.update({ id: r.id }, { expire_time: expire });
    }
}

export async function recordHistory(input: {
    id: string;
    code?: string;
    item_id?: string;
}): Promise<SurveyHistoryResult> {
    const id = String(input.id || "").trim();
    const code = String(input.code || "").trim();
    const storedItemId = String(input.item_id || "").trim();
    if (!id) throw "参数错误";

    // 1. id 是 item_id（已存在记录）
    const existing = await getRecords(id);
    if (existing.length > 0) {
        let formName = "";
        for (const r of existing) {
            if (r.field_id !== RECORD_NOTE_FIELD_ID) {
                formName = await getFormNameByField(r.field_id);
                if (formName) break;
            }
        }
        if (!formName) throw "表单不存在";
        if (!code || code !== codeGenerate(id)) throw "鉴权失败";
        const exp = itemExpireTime(existing);
        if (exp > 0 && Date.now() > exp) throw "链接已过期";
        await stampLinkExpiry(id);
        return {
            form_name: formName,
            form_theme: await getFormTheme(formName),
            item_id: id,
            code,
            fields: await getFieldList(formName),
            records: dropNoteRows(existing),
        };
    }

    // 2. id 是 field_id -> 查对应表单
    const urlFormName = await getFormNameByField(id);
    if (!urlFormName) throw "表单不存在";

    // 尝试复用浏览器草稿
    if (storedItemId && code === codeGenerate(storedItemId)) {
        const draft = await getRecords(storedItemId);
        if (draft.length === 0) {
            return {
                form_name: urlFormName,
                form_theme: await getFormTheme(urlFormName),
                item_id: storedItemId,
                code,
                fields: await getFieldList(urlFormName),
                records: [],
            };
        }
        let draftForm = "";
        for (const r of draft) {
            if (r.field_id !== RECORD_NOTE_FIELD_ID) {
                draftForm = await getFormNameByField(r.field_id);
                if (draftForm) break;
            }
        }
        if (draftForm === urlFormName) {
            const exp = itemExpireTime(draft);
            if (exp > 0 && Date.now() > exp) throw "链接已过期";
            await stampLinkExpiry(storedItemId);
            return {
                form_name: urlFormName,
                form_theme: await getFormTheme(urlFormName),
                item_id: storedItemId,
                code,
                fields: await getFieldList(urlFormName),
                records: dropNoteRows(draft),
            };
        }
    }

    // 3. 全新记录
    const itemId = nanoid(6);
    return {
        form_name: urlFormName,
        form_theme: await getFormTheme(urlFormName),
        item_id: itemId,
        code: codeGenerate(itemId),
        fields: await getFieldList(urlFormName),
        records: [],
    };
}

export async function recordSubmit(input: {
    item_id: string;
    field_id: string;
    field_value: string | number | boolean;
}): Promise<void> {
    const item_id = String(input.item_id || "").trim();
    const field_id = String(input.field_id || "").trim();
    if (!item_id || !field_id) throw "参数错误";
    if (String(input.field_value ?? "").length > 1000) throw "内容过长";
    if (await isLinkExpired(item_id)) throw "链接已过期";

    const existing = await recordRepo.findOne({ item_id, field_id });
    if (existing) {
        await recordRepo.update({ id: existing.id }, { field_value: input.field_value });
    } else {
        const now = Date.now();
        await recordRepo.insert({
            id: nanoid(8),
            item_id,
            field_id,
            field_value: input.field_value,
            expire_time: now + LINK_EXPIRE_DAYS * 86400_000,
            create_time: now,
            update_time: now,
            delete_time: null,
        });
    }
}

/** 客户在填表页点击「提交」时，立即同步关联订单的表单状态并触发自动化流程 */
async function syncLinkedOrdersOnComplete(itemId: string): Promise<void> {
    const orders = await orderRepo.find({}, { limit: 1000 });
    const now = Date.now();
    const { refreshFormExtractions } = await import("../form/form-check");
    const { tryAutomationEvent } = await import("../job/event-bus");

    for (const order of orders) {
        if (order.cancelled_at || order.delete_time) continue;
        const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
        const forms = std.forms || [];
        const hit = forms.some((f) => f.provider === "survey" && f.item_id === itemId);
        if (!hit) continue;

        const nextForms = forms.map((f) =>
            f.provider === "survey" && f.item_id === itemId
                ? { ...f, status: "completed" as const, completed_time: now }
                : f,
        );
        const customers = effectiveCustomers(order);
        const { forms: checked } = await refreshFormExtractions(customers, nextForms);
        await orderRepo.update(
            { id: order.id },
            {
                data: { ...(order.data || {}), [STANDARD_PLUGIN_ID]: { ...std, forms: checked } },
                version: (order.version || 1) + 1,
            },
        );
        void tryAutomationEvent(order.id, "form_submitted");
    }
}

export async function recordComplete(input: { item_id: string; code: string }): Promise<{ submitted: boolean }> {
    const itemId = String(input.item_id || "").trim();
    const code = String(input.code || "").trim();
    if (!itemId) throw "参数错误";
    if (!code || code !== codeGenerate(itemId)) throw "鉴权失败";
    if (await isLinkExpired(itemId)) throw "链接已过期";
    const rows = await getRecords(itemId);
    if (rows.length === 0) throw "记录不存在";
    await syncLinkedOrdersOnComplete(itemId);
    return { submitted: true };
}

export async function getAllRecords(input: {
    form_name: string;
    page?: number;
    page_size?: number;
    search?: string;
}): Promise<{ records: SurveyGroupedRecord[]; fields: SurveyFieldEntity[]; total: number }> {
    const fields = await getFieldList(input.form_name);
    const fieldIds = new Set(fields.map((f) => f.id));
    if (fieldIds.size === 0) return { records: [], fields: [], total: 0 };

    const radioLabelMap = new Map<string, string>();
    for (const f of fields) {
        for (const r of f.radios || []) radioLabelMap.set(r.id, r.radio_name);
    }

    const allRows = await recordRepo.find({}, { limit: 50000 });
    const groups = new Map<string, SurveyRecordEntity[]>();
    for (const row of allRows) {
        if (!fieldIds.has(row.field_id)) continue;
        const arr = groups.get(row.item_id) || [];
        arr.push(row);
        groups.set(row.item_id, arr);
    }

    const needle = String(input.search || "").trim().toLowerCase();
    const items: SurveyGroupedRecord[] = [];
    for (const [item_id, data] of groups.entries()) {
        data.sort((a, b) => (b.update_time || b.create_time || 0) - (a.update_time || a.create_time || 0));
        const submit_time = data[0]?.update_time || data[0]?.create_time || 0;
        if (needle) {
            const matched =
                item_id.toLowerCase().includes(needle) ||
                data.some((d) => {
                    const raw = String(d.field_value ?? "");
                    const resolved = radioLabelMap.get(raw) || raw;
                    return raw.toLowerCase().includes(needle) || resolved.toLowerCase().includes(needle);
                });
            if (!matched) continue;
        }
        items.push({ item_id, code: codeGenerate(item_id), submit_time, data });
    }

    items.sort((a, b) => b.submit_time - a.submit_time);
    const page = Math.max(1, Number(input.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(input.page_size || 10)));
    const start = (page - 1) * pageSize;
    return {
        records: items.slice(start, start + pageSize),
        fields,
        total: items.length,
    };
}

export async function deleteRecordByItem(itemId: string): Promise<void> {
    const rows = await getRecords(itemId);
    for (const r of rows) {
        await recordRepo.delete({ id: r.id });
    }
}

export async function saveSurveyUpload(filename: string, base64Data: string): Promise<{ url: string; filename: string }> {
    if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const ext = path.extname(String(filename || "")).replace(/[^a-zA-Z0-9.]/g, "").slice(0, 10) || ".bin";
    const stored = `${Date.now()}_${nanoid(6)}${ext}`;
    const buf = Buffer.from(base64Data, "base64");
    if (buf.length > 20 * 1024 * 1024) throw "文件不能超过 20MB";
    fs.writeFileSync(path.join(UPLOADS_DIR, stored), buf);
    return { url: `/uploads/${stored}`, filename: stored };
}

export function serveSurveyUpload(filename: string): { buffer: Buffer; contentType: string } | null {
    if (!filename || filename.includes("..") || filename.includes("/") || filename.includes("\\")) return null;
    const full = path.join(UPLOADS_DIR, filename);
    if (!fs.existsSync(full)) return null;
    const ext = path.extname(filename).toLowerCase();
    const mime: Record<string, string> = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".pdf": "application/pdf",
    };
    return {
        buffer: fs.readFileSync(full),
        contentType: mime[ext] || "application/octet-stream",
    };
}

// ---------- 给订单流水线直连复用的结构化方法（替代外部 HTTP typeform-client） ----------

const NAME_FIELD_PATTERNS = [/中文姓名/, /^姓名$/, /申请人姓名/, /姓名$/];

function findNameFieldId(fields: SurveyFieldEntity[]): string | null {
    for (const pat of NAME_FIELD_PATTERNS) {
        const hit = fields.find((f) => !f.disabled && pat.test(f.field_name));
        if (hit) return hit.id;
    }
    return null;
}

export async function createFormItem(
    formName: string,
    prefill?: { name?: string },
): Promise<{ item_id: string; code: string; field_id: string; fields: SurveyFieldEntity[] }> {
    const firstFieldId = await getFirstFieldId(formName);
    if (!firstFieldId) throw new Error(`表单「${formName}」不存在或没有字段`);
    const fields = await getFieldList(formName);
    const itemId = nanoid(6);
    const code = codeGenerate(itemId);

    // 写入一条初始记录（姓名或占位），确保 item_id 可被 /fill?t=<item_id>#code:<code> 识别
    const nameFieldId = findNameFieldId(fields);
    if (prefill?.name && nameFieldId) {
        await recordSubmit({ item_id: itemId, field_id: nameFieldId, field_value: prefill.name });
    } else {
        await recordSubmit({ item_id: itemId, field_id: firstFieldId, field_value: "" });
    }

    return { item_id: itemId, code, field_id: firstFieldId, fields };
}

export async function getStructuredData(
    itemId: string,
): Promise<Array<{ field_name: string; field_value: string; field_type: string }>> {
    const records = dropNoteRows(await getRecords(itemId));
    if (records.length === 0) return [];
    const formName = await getFormNameByField(records[0].field_id);
    if (!formName) return [];
    const fields = await getFieldList(formName);

    const radioMap = new Map<string, string>();
    for (const f of fields) {
        for (const r of f.radios || []) radioMap.set(r.id, r.radio_name);
    }

    const result: Array<{ field_name: string; field_value: string; field_type: string }> = [];
    for (const f of fields) {
        if (f.disabled) continue;
        const rec = records.find((r) => r.field_id === f.id);
        if (!rec) continue;
        let val = String(rec.field_value ?? "");
        if (f.field_type === "radio") {
            const sep = val.indexOf("::");
            if (sep >= 0) {
                const rid = val.slice(0, sep);
                const inline = val.slice(sep + 2);
                val = `${radioMap.get(rid) || rid}${inline ? `：${inline}` : ""}`;
            } else if (radioMap.has(val)) {
                val = radioMap.get(val) || val;
            }
        } else if (f.field_type === "mulselect" || f.field_type === "checkboxgroup") {
            val = val
                .split(",")
                .filter(Boolean)
                .map((id) => radioMap.get(id) || id)
                .join(", ");
        } else if ((f.field_type === "select" || f.field_type === "checkbox") && radioMap.has(val)) {
            val = radioMap.get(val) || val;
        }
        result.push({ field_name: f.field_name, field_value: val, field_type: f.field_type });
    }
    return result;
}

export async function searchByName(
    formName: string,
    name: string,
): Promise<Array<{ item_id: string; code: string; name: string; submit_time: number }>> {
    const target = String(name || "").trim();
    if (!target) return [];
    const fields = await getFieldList(formName);
    const nameFieldId = findNameFieldId(fields);
    if (!nameFieldId) return [];

    const since = Date.now() - 60 * 86400_000;
    const rows = await recordRepo.find({ field_id: nameFieldId }, { limit: 5000 });
    const found: Array<{ item_id: string; code: string; name: string; submit_time: number }> = [];
    for (const r of rows) {
        const nm = String(r.field_value ?? "").trim();
        if (!nm) continue;
        const t = r.update_time || r.create_time || 0;
        if (t < since) continue;
        if (!maybeSamePerson(target, nm)) continue;
        found.push({ item_id: r.item_id, code: codeGenerate(r.item_id), name: nm, submit_time: t });
    }
    const exact = found.filter((x) => x.name === target);
    return (exact.length > 0 ? exact : found).sort((a, b) => b.submit_time - a.submit_time);
}
