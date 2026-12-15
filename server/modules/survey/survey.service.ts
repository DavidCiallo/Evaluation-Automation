import fs from "fs";
import path from "path";
import { nanoid } from "nanoid";
import Repository from "../../lib/repository";
import { ensureSqliteTable, getSqliteDb } from "../../lib/repository/sqlite";
import { codeGenerate } from "../../methods/crypto";
import { maybeSamePerson } from "../../lib/name-match";
import type {
    MikeSchemaSyncInput,
    MikeSchemaSyncResult,
    MikeSyncBatchInput,
    MikeSyncBatchResult,
    MikeWatermarkEntry,
    PendingMikeNoteItem,
    SurveyFieldEntity,
    SurveyFieldType,
    SurveyFormBrief,
    SurveyGroupedRecord,
    SurveyHistoryResult,
    SurveyNoteEntry,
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

const DEFAULT_NOWORRY_THEME: SurveyTheme = {
    style: "classic",
    body_bg: "#EAE6E3",
    card_bg: "#FEFEFE",
    bg_image_url: "/themes/noworry/bg.jpg",
    banner_url: "/themes/noworry/banner.jpg",
    logo_url: "/themes/noworry/logo.png",
    headline_color: "#3E3D32",
    subtitle_color: "#3E3D32",
    theme_color: "#C69C57",
    title_color: "#C0392B",
    desc_color: "#666666",
    submit_bg: "#C16071",
    submit_color: "#FFFFFF",
    submit_text: "Submit",
    show_numbers: true,
};

export async function getFormTheme(formName: string): Promise<SurveyTheme> {
    if (!formName) return DEFAULT_NOWORRY_THEME;
    const row = await settingRepo.findOne({ key: `form_theme:${formName}` });
    if (!row) return DEFAULT_NOWORRY_THEME;
    if (row.value && typeof row.value === "object") {
        return { ...DEFAULT_NOWORRY_THEME, ...(row.value as SurveyTheme) };
    }
    if (typeof row.value === "string" && row.value.trim()) {
        try {
            return { ...DEFAULT_NOWORRY_THEME, ...(JSON.parse(row.value) as SurveyTheme) };
        } catch {
            return DEFAULT_NOWORRY_THEME;
        }
    }
    return DEFAULT_NOWORRY_THEME;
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
    ensureSqliteTable("SurveyField");
    ensureSqliteTable("SurveyRecord");
    const db = getSqliteDb();

    const allFields = await fieldRepo.find({}, { limit: 10000 });
    const formMap = new Map<
        string,
        { fields: SurveyFieldEntity[]; recordsNum: number; notedNum: number; lastSubmit: number }
    >();

    for (const f of allFields) {
        const name = String(f.form_name || "").trim();
        if (!name) continue;
        let entry = formMap.get(name);
        if (!entry) {
            entry = { fields: [], recordsNum: 0, notedNum: 0, lastSubmit: 0 };
            formMap.set(name, entry);
        }
        entry.fields.push(f);
    }

    const stats = db
        .query(
            `SELECT json_extract(f.data, '$.form_name') AS form_name,
                    COUNT(DISTINCT json_extract(r.data, '$.item_id')) AS records_num,
                    MAX(COALESCE(r.update_time, r.create_time, 0)) AS last_submit
             FROM c_surveyrecord r
             JOIN c_surveyfield f ON f.id = json_extract(r.data, '$.field_id')
             WHERE r.delete_time IS NULL
               AND f.delete_time IS NULL
               AND json_extract(r.data, '$.field_id') != ?
             GROUP BY json_extract(f.data, '$.form_name')`,
        )
        .all(RECORD_NOTE_FIELD_ID) as Array<{ form_name: string | null; records_num: number; last_submit: number }>;

    for (const s of stats) {
        const name = String(s.form_name || "").trim();
        const entry = formMap.get(name);
        if (entry) {
            entry.recordsNum = Number(s.records_num || 0);
            entry.lastSubmit = Number(s.last_submit || 0);
        }
    }

    const noteStats = db
        .query(
            `SELECT json_extract(f.data, '$.form_name') AS form_name,
                    COUNT(DISTINCT json_extract(n.data, '$.item_id')) AS noted_num
             FROM c_surveyrecord n
             JOIN c_surveyrecord r ON json_extract(r.data, '$.item_id') = json_extract(n.data, '$.item_id')
             JOIN c_surveyfield f ON f.id = json_extract(r.data, '$.field_id')
             WHERE n.delete_time IS NULL
               AND r.delete_time IS NULL
               AND f.delete_time IS NULL
               AND json_extract(n.data, '$.field_id') = ?
               AND (
                   json_array_length(COALESCE(json_extract(n.data, '$.notes'), '[]')) > 0
                   OR TRIM(COALESCE(CAST(json_extract(n.data, '$.field_value') AS TEXT), '')) != ''
               )
             GROUP BY json_extract(f.data, '$.form_name')`,
        )
        .all(RECORD_NOTE_FIELD_ID) as Array<{ form_name: string | null; noted_num: number }>;

    for (const ns of noteStats) {
        const name = String(ns.form_name || "").trim();
        const entry = formMap.get(name);
        if (entry) entry.notedNum = Number(ns.noted_num || 0);
    }

    const out: SurveyFormBrief[] = [];
    for (const [form_name, entry] of formMap.entries()) {
        entry.fields.sort((a, b) => (a.position || 0) - (b.position || 0));
        out.push({
            form_name,
            records_num: entry.recordsNum,
            noted_num: entry.notedNum,
            last_submit: entry.lastSubmit,
            first_field_id: entry.fields[0]?.id || null,
            field_count: entry.fields.length,
        });
    }
    out.sort((a, b) => (b.last_submit || 0) - (a.last_submit || 0));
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

/** 客户在填表页提交或麦客增量同步后，自动刷新关联订单的表单进度，并在表单有效时自动签发 3 天有效期的确认单 */
async function syncLinkedOrdersOnComplete(itemId: string): Promise<void> {
    const orders = await orderRepo.find({}, { limit: 1000 });
    const now = Date.now();
    const { refreshFormExtractions } = await import("../form/form-check");
    const { tryAutomationEvent } = await import("../job/event-bus");
    const { issueForOrder } = await import("../confirmation/confirmation.service");

    for (const order of orders) {
        if (order.cancelled_at || order.delete_time) continue;
        const std = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {};
        const forms = std.forms || [];
        const hit = forms.some((f) => f.item_id === itemId);
        if (!hit) continue;

        const nextForms = forms.map((f) =>
            f.item_id === itemId
                ? { ...f, status: "completed" as const, completed_time: now, extraction: undefined }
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

        // 表单校验全部通过的客户，自动签发有效期 3 天的确认单（已有有效确认单会自动跳过）
        const readyCustomerIds = checked
            .filter(
                (f) =>
                    f.item_id === itemId &&
                    f.status === "completed" &&
                    f.extraction &&
                    !f.extraction.error &&
                    (f.extraction.missing || []).length === 0,
            )
            .map((f) => f.customer_id);
        if (readyCustomerIds.length > 0) {
            try {
                await issueForOrder(order.id, readyCustomerIds);
            } catch (e) {
                console.warn(`[survey] auto-issue confirmation skipped for order ${order.id}:`, e);
            }
        }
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
    const { emitEvent } = await import("../automation/automation.service");
    void emitEvent({ type: "survey.submitted", source: "survey", payload: { item_id: itemId } }).catch(() => {});
    return { submitted: true };
}

function extractNoteEntries(row?: SurveyRecordEntity | null): SurveyNoteEntry[] {
    if (!row) return [];
    if (Array.isArray(row.notes) && row.notes.length > 0) {
        return [...row.notes].sort((a, b) => (b.create_time || 0) - (a.create_time || 0));
    }
    const legacy = String(row.note || row.field_value || "").trim();
    if (legacy) {
        return [
            {
                id: "legacy",
                content: legacy,
                author: "",
                create_time: row.update_time || row.create_time || 0,
            },
        ];
    }
    return [];
}

export async function addRecordNote(input: {
    item_id: string;
    content: string;
    author?: string;
    author_email?: string;
}): Promise<SurveyNoteEntry[]> {
    const item_id = String(input.item_id || "").trim();
    const content = String(input.content || "").trim();
    if (!item_id || !content) throw "item_id 与备注内容不能为空";

    const existing = await recordRepo.findOne({ item_id, field_id: RECORD_NOTE_FIELD_ID });
    const now = Date.now();
    const isMikeRecord = item_id.startsWith("mk_");
    const entry: SurveyNoteEntry = {
        id: nanoid(8),
        content,
        author: input.author || "管理员",
        author_email: input.author_email || "",
        create_time: now,
        mike_sync_status: isMikeRecord && input.author !== "麦客备注" ? "pending" : "local",
    };

    if (existing) {
        const list = [entry, ...extractNoteEntries(existing)];
        await recordRepo.update(
            { id: existing.id },
            { field_value: content, note: content, notes: list },
        );
        return list;
    }

    await recordRepo.insert({
        id: nanoid(8),
        item_id,
        field_id: RECORD_NOTE_FIELD_ID,
        field_value: content,
        note: content,
        notes: [entry],
        create_time: now,
        update_time: now,
        delete_time: null,
    });
    return [entry];
}

export async function deleteRecordNote(input: {
    item_id: string;
    note_id: string;
}): Promise<SurveyNoteEntry[]> {
    const item_id = String(input.item_id || "").trim();
    const note_id = String(input.note_id || "").trim();
    if (!item_id || !note_id) throw "参数错误";

    const existing = await recordRepo.findOne({ item_id, field_id: RECORD_NOTE_FIELD_ID });
    if (!existing) return [];
    const kept = extractNoteEntries(existing).filter((n) => n.id !== note_id);
    const latest = kept[0]?.content || "";
    await recordRepo.update(
        { id: existing.id },
        { field_value: latest, note: latest, notes: kept },
    );
    return kept;
}

/** 跨表单搜索：只回每个表单命中多少条，用于「当前表单没搜到、别的表单里有没有」 */
export async function searchAcrossForms(q: string): Promise<Array<{ form_name: string; total: number }>> {
    const needle = String(q || "").trim().toLowerCase();
    if (!needle) return [];
    ensureSqliteTable("SurveyField");
    ensureSqliteTable("SurveyRecord");
    const db = getSqliteDb();
    const like = `%${needle}%`;
    const rows = db
        .query(
            `SELECT json_extract(f.data, '$.form_name') AS form_name,
                    COUNT(DISTINCT json_extract(r.data, '$.item_id')) AS total
             FROM c_surveyrecord r
             JOIN c_surveyfield f ON f.id = json_extract(r.data, '$.field_id')
             WHERE r.delete_time IS NULL
               AND f.delete_time IS NULL
               AND json_extract(r.data, '$.field_id') != ?
               AND (
                   LOWER(CAST(json_extract(r.data, '$.field_value') AS TEXT)) LIKE ?
                   OR LOWER(COALESCE(CAST(json_extract(r.data, '$.notes') AS TEXT), '')) LIKE ?
                   OR LOWER(json_extract(r.data, '$.item_id')) LIKE ?
               )
             GROUP BY json_extract(f.data, '$.form_name')`,
        )
        .all(RECORD_NOTE_FIELD_ID, like, like, like) as Array<{ form_name: string | null; total: number }>;
    return rows
        .filter((r) => String(r.form_name || "").trim())
        .map((r) => ({ form_name: String(r.form_name).trim(), total: Number(r.total || 0) }))
        .sort((a, b) => b.total - a.total);
}

export async function getAllRecords(input: {
    form_name: string;
    page?: number;
    page_size?: number;
    search?: string;
    only_noted?: boolean;
}): Promise<{ records: SurveyGroupedRecord[]; fields: SurveyFieldEntity[]; total: number }> {
    ensureSqliteTable("SurveyField");
    ensureSqliteTable("SurveyRecord");
    const db = getSqliteDb();

    const fields = await getFieldList(input.form_name);
    const fieldIds = fields.map((f) => f.id);
    if (fieldIds.length === 0) return { records: [], fields: [], total: 0 };

    const ph = fieldIds.map(() => "?").join(",");
    const page = Math.max(1, Number(input.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(input.page_size || 10)));
    const offset = (page - 1) * pageSize;
    const needle = String(input.search || "").trim().toLowerCase();
    const onlyNoted = input.only_noted === true;

    let notedFilterClause = "";
    let notedFilterArgs: any[] = [];
    if (onlyNoted) {
        const notedItems = db
            .query(
                `SELECT DISTINCT json_extract(data, '$.item_id') AS item_id
                 FROM c_surveyrecord
                 WHERE delete_time IS NULL
                   AND json_extract(data, '$.field_id') = ?
                   AND (
                       json_array_length(COALESCE(json_extract(data, '$.notes'), '[]')) > 0
                       OR TRIM(COALESCE(CAST(json_extract(data, '$.field_value') AS TEXT), '')) != ''
                   )`,
            )
            .all(RECORD_NOTE_FIELD_ID) as Array<{ item_id: string }>;
        const nids = notedItems.map((x) => x.item_id).filter(Boolean);
        if (nids.length === 0) return { records: [], fields, total: 0 };
        notedFilterClause = ` AND json_extract(data, '$.item_id') IN (${nids.map(() => "?").join(",")})`;
        notedFilterArgs = nids;
    }

    let total = 0;
    let pageItems: Array<{ item_id: string; submit_time: number }> = [];

    if (!needle) {
        const cntRow = db
            .query(
                `SELECT COUNT(DISTINCT json_extract(data, '$.item_id')) AS total
                 FROM c_surveyrecord
                 WHERE delete_time IS NULL AND json_extract(data, '$.field_id') IN (${ph})${notedFilterClause}`,
            )
            .get(...fieldIds, ...notedFilterArgs) as { total: number } | null;
        total = Number(cntRow?.total || 0);
        if (total === 0) return { records: [], fields, total: 0 };

        pageItems = db
            .query(
                `SELECT json_extract(data, '$.item_id') AS item_id,
                        MAX(COALESCE(update_time, create_time, 0)) AS submit_time
                 FROM c_surveyrecord
                 WHERE delete_time IS NULL AND json_extract(data, '$.field_id') IN (${ph})${notedFilterClause}
                 GROUP BY json_extract(data, '$.item_id')
                 ORDER BY submit_time DESC
                 LIMIT ? OFFSET ?`,
            )
            .all(...fieldIds, ...notedFilterArgs, pageSize, offset) as Array<{ item_id: string; submit_time: number }>;
    } else {
        // 找出匹配 radio 名称对应的 radio_id，支持按选项中文搜索
        const matchedRadioIds: string[] = [];
        for (const f of fields) {
            for (const r of f.radios || []) {
                if (r.radio_name.toLowerCase().includes(needle)) matchedRadioIds.push(r.id);
            }
        }
        const likePat = `%${needle}%`;
        const radioConds = matchedRadioIds.map(() => `LOWER(CAST(json_extract(data, '$.field_value') AS TEXT)) LIKE ?`);
        const radioArgs = matchedRadioIds.map((id) => `%${id.toLowerCase()}%`);

        const matchedRows = db
            .query(
                `SELECT DISTINCT json_extract(data, '$.item_id') AS item_id
                 FROM c_surveyrecord
                 WHERE delete_time IS NULL
                   AND json_extract(data, '$.field_id') IN (${ph}, ?)
                   AND (
                       LOWER(json_extract(data, '$.item_id')) LIKE ?
                       OR LOWER(CAST(json_extract(data, '$.field_value') AS TEXT)) LIKE ?
                       OR LOWER(COALESCE(CAST(json_extract(data, '$.notes') AS TEXT), '')) LIKE ?
                       ${radioConds.length > 0 ? "OR " + radioConds.join(" OR ") : ""}
                   )`,
            )
            .all(...fieldIds, RECORD_NOTE_FIELD_ID, likePat, likePat, likePat, ...radioArgs) as Array<{ item_id: string }>;

        let matchedSet = matchedRows.map((r) => r.item_id).filter(Boolean);
        if (onlyNoted) {
            const allow = new Set(notedFilterArgs);
            matchedSet = matchedSet.filter((id) => allow.has(id));
        }
        if (matchedSet.length === 0) return { records: [], fields, total: 0 };

        // 限制只返回属于当前表单的 item_id（避免仅命中 __record_note__ 却属于其他表单）
        const itemPh = matchedSet.map(() => "?").join(",");
        const allMatched = db
            .query(
                `SELECT json_extract(data, '$.item_id') AS item_id,
                        MAX(COALESCE(update_time, create_time, 0)) AS submit_time
                 FROM c_surveyrecord
                 WHERE delete_time IS NULL
                   AND json_extract(data, '$.field_id') IN (${ph})
                   AND json_extract(data, '$.item_id') IN (${itemPh})
                 GROUP BY json_extract(data, '$.item_id')
                 ORDER BY submit_time DESC`,
            )
            .all(...fieldIds, ...matchedSet) as Array<{ item_id: string; submit_time: number }>;

        total = allMatched.length;
        pageItems = allMatched.slice(offset, offset + pageSize);
    }

    if (pageItems.length === 0) return { records: [], fields, total };

    const ids = pageItems.map((x) => x.item_id);
    const idPh = ids.map(() => "?").join(",");
    const rawRows = db
        .query(
            `SELECT id, data, create_time, update_time, delete_time
             FROM c_surveyrecord
             WHERE delete_time IS NULL
               AND json_extract(data, '$.item_id') IN (${idPh})`,
        )
        .all(...ids) as Array<{
            id: string;
            data: string;
            create_time: number | null;
            update_time: number | null;
            delete_time: number | null;
        }>;

    const fieldIdSet = new Set(fieldIds);
    const byItem = new Map<string, { cells: SurveyRecordEntity[]; noteRow: SurveyRecordEntity | null }>();
    for (const r of rawRows) {
        let parsed: SurveyRecordEntity;
        try {
            parsed = { ...JSON.parse(r.data), id: r.id };
        } catch {
            continue;
        }
        let bucket = byItem.get(parsed.item_id);
        if (!bucket) {
            bucket = { cells: [], noteRow: null };
            byItem.set(parsed.item_id, bucket);
        }
        if (parsed.field_id === RECORD_NOTE_FIELD_ID) {
            bucket.noteRow = parsed;
        } else if (fieldIdSet.has(parsed.field_id)) {
            bucket.cells.push(parsed);
        }
    }

    const records: SurveyGroupedRecord[] = pageItems.map(({ item_id, submit_time }) => {
        const bucket = byItem.get(item_id);
        const notes = extractNoteEntries(bucket?.noteRow);
        return {
            item_id,
            code: codeGenerate(item_id),
            submit_time: Number(submit_time || 0),
            note: notes[0]?.content || "",
            notes,
            data: bucket?.cells || [],
        };
    });

    return { records, fields, total };
}

// ---------- 麦客原生同步：水位线查询 + 幂等批量入库（含备注） ----------

const MIKE_WATERMARKS_KEY = "mike_watermarks";

export async function getMikeWatermarks(): Promise<{ forms: Record<string, MikeWatermarkEntry> }> {
    const row = await settingRepo.findOne({ key: MIKE_WATERMARKS_KEY });
    if (row?.value && typeof row.value === "object") {
        return { forms: (row.value as Record<string, MikeWatermarkEntry>) || {} };
    }
    return { forms: {} };
}

export async function syncMikeBatch(input: MikeSyncBatchInput): Promise<MikeSyncBatchResult> {
    const formName = String(input.form_name || "").trim();
    const mikeFormId = String(input.mike_form_id || "").trim();
    if (!formName || !mikeFormId) throw "form_name 和 mike_form_id 不能为空";

    ensureSqliteTable("SurveyField");
    ensureSqliteTable("SurveyRecord");
    ensureSqliteTable("SurveySetting");
    const db = getSqliteDb();

    // 1. 加载现有字段映射
    const existingFields = await fieldRepo.find({ form_name: formName }, { limit: 2000 });
    const fieldByName = new Map<string, SurveyFieldEntity>();
    let maxPos = 0;
    for (const f of existingFields) {
        const key = String(f.field_name || "").trim();
        if (key && !fieldByName.has(key)) fieldByName.set(key, f);
        if ((f.position || 0) > maxPos) maxPos = f.position || 0;
    }

    const now = Date.now();
    let fieldsCreated = 0;
    let submissionsNew = 0;
    let cellsUpserted = 0;
    let notesAdded = 0;

    const insertFieldStmt = db.prepare(
        `INSERT INTO c_surveyfield (id, data, create_time, update_time, delete_time) VALUES (?, ?, ?, ?, NULL)`,
    );
    const upsertRecordStmt = db.prepare(
        `INSERT INTO c_surveyrecord (id, data, create_time, update_time, delete_time)
         VALUES (?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, update_time = excluded.update_time, delete_time = NULL`,
    );
    const hasItemStmt = db.prepare(
        `SELECT 1 FROM c_surveyrecord WHERE delete_time IS NULL AND json_extract(data, '$.item_id') = ? LIMIT 1`,
    );
    const getNoteRowStmt = db.prepare(
        `SELECT id, data FROM c_surveyrecord WHERE delete_time IS NULL AND json_extract(data, '$.item_id') = ? AND json_extract(data, '$.field_id') = ? LIMIT 1`,
    );

    const ensureField = (nameRaw: string, meta?: { field_type?: SurveyFieldType; required?: boolean; comment?: string; position?: number }): SurveyFieldEntity => {
        const fname = String(nameRaw || "").trim() || "未命名字段";
        const hit = fieldByName.get(fname);
        if (hit) return hit;
        maxPos += 1;
        const f: SurveyFieldEntity = {
            id: nanoid(6),
            form_name: formName,
            field_name: fname,
            field_type: meta?.field_type || "text",
            required: !!meta?.required,
            disabled: false,
            comment: meta?.comment || "",
            placeholder: "",
            position: meta?.position || maxPos,
            create_time: now,
            update_time: now,
            delete_time: null,
        };
        insertFieldStmt.run(f.id, JSON.stringify(f), now, now);
        fieldByName.set(fname, f);
        fieldsCreated++;
        return f;
    };

    const existingWm = (await getMikeWatermarks()).forms;
    const prevWm: MikeWatermarkEntry = existingWm[mikeFormId] || {
        form_id: mikeFormId,
        form_name: formName,
        count: 0,
        last_submit_at: "",
        latest_submit_id: "",
        synced_at: 0,
        note_counts: {},
    };
    const noteCounts: Record<string, number> = { ...(prevWm.note_counts || {}) };
    let latestSubmitId = prevWm.latest_submit_id || "";

    const tx = db.transaction(() => {
        // 先按声明顺序确保所有字段存在
        for (const fd of input.fields || []) {
            if (!fd?.field_name) continue;
            ensureField(fd.field_name, fd);
        }

        for (const sub of input.submissions || []) {
            const submitId = String(sub.submit_id || "").trim();
            if (!submitId) continue;
            const itemId = `mk_${submitId}`;
            const ts = Number(sub.submit_time || now);
            const existed = !!hasItemStmt.get(itemId);
            if (!existed) submissionsNew++;

            if (!latestSubmitId || Number(submitId) > Number(latestSubmitId)) {
                latestSubmitId = submitId;
            }

            for (const cell of sub.fields || []) {
                const val = String(cell.field_value ?? "").trim();
                if (!val) continue;
                const field = ensureField(cell.field_name);
                const rowId = `mk_${submitId}_${field.id}`;
                const doc: SurveyRecordEntity = {
                    id: rowId,
                    item_id: itemId,
                    field_id: field.id,
                    field_value: val,
                    create_time: ts,
                    update_time: ts,
                    delete_time: null,
                };
                upsertRecordStmt.run(rowId, JSON.stringify(doc), ts, ts);
                cellsUpserted++;
            }

            if (Array.isArray(sub.notes) && sub.notes.length > 0) {
                const curRow = getNoteRowStmt.get(itemId, RECORD_NOTE_FIELD_ID) as { id: string; data: string } | null;
                let existingNotes: SurveyNoteEntry[] = [];
                let noteRowId = `mk_note_${submitId}`;
                if (curRow) {
                    noteRowId = curRow.id;
                    try {
                        existingNotes = extractNoteEntries(JSON.parse(curRow.data));
                    } catch {
                        existingNotes = [];
                    }
                }
                const byNoteId = new Map<string, SurveyNoteEntry>();
                for (const en of existingNotes) byNoteId.set(en.id, en);

                let changed = false;
                for (const mn of sub.notes) {
                    const content = String(mn.content || "").trim();
                    if (!content) continue;
                    const nid = `mk_note_${mn.note_id}`;
                    const prev = byNoteId.get(nid);
                    if (!prev || prev.content !== content) {
                        byNoteId.set(nid, {
                            id: nid,
                            content,
                            author: mn.author || "麦客备注",
                            create_time: Number(mn.create_time || ts),
                        });
                        if (!prev) notesAdded++;
                        changed = true;
                    }
                }

                if (changed) {
                    const merged = Array.from(byNoteId.values()).sort(
                        (a, b) => (b.create_time || 0) - (a.create_time || 0),
                    );
                    const latestText = merged[0]?.content || "";
                    const noteDoc: SurveyRecordEntity = {
                        id: noteRowId,
                        item_id: itemId,
                        field_id: RECORD_NOTE_FIELD_ID,
                        field_value: latestText,
                        note: latestText,
                        notes: merged,
                        create_time: merged[merged.length - 1]?.create_time || ts,
                        update_time: now,
                        delete_time: null,
                    };
                    upsertRecordStmt.run(noteRowId, JSON.stringify(noteDoc), noteDoc.create_time, now);
                }
                noteCounts[submitId] = Math.max(Number(sub.note_count || 0), sub.notes.length);
            } else if (sub.note_count != null && Number(sub.note_count) === 0 && !(submitId in noteCounts)) {
                // 仅当明确为 0 时无需膨胀 map；若之前记录过则保留
            }
        }
    });
    tx();

    if (input.update_watermark !== false) {
        const nextForms: Record<string, MikeWatermarkEntry> = {
            ...existingWm,
            [mikeFormId]: {
                form_id: mikeFormId,
                form_name: formName,
                count: input.mike_total_count ?? prevWm.count,
                last_submit_at: input.mike_last_submit_at ?? prevWm.last_submit_at,
                latest_submit_id: latestSubmitId,
                synced_at: now,
                note_counts: noteCounts,
            },
        };
        const settingRow = await settingRepo.findOne({ key: MIKE_WATERMARKS_KEY });
        if (settingRow) {
            await settingRepo.update({ id: settingRow.id }, { value: nextForms });
        } else {
            await settingRepo.insert({
                id: nanoid(8),
                key: MIKE_WATERMARKS_KEY,
                value: nextForms,
                create_time: now,
                update_time: now,
                delete_time: null,
            });
        }
    }

    // 麦客增量同步后，异步刷新关联订单的表单进度并按需自动签发 3 天确认单
    const syncedItemIds = (input.submissions || [])
        .map((s) => String(s.submit_id || "").trim())
        .filter(Boolean)
        .map((sid) => `mk_${sid}`);
    if (syncedItemIds.length > 0 && syncedItemIds.length <= 20) {
        void Promise.all(
            syncedItemIds.map((iid) =>
                syncLinkedOrdersOnComplete(iid).catch((e) =>
                    console.warn(`[mike-sync] syncLinkedOrdersOnComplete(${iid}) failed:`, e),
                ),
            ),
        );
    }

    return {
        form_name: formName,
        fields_created: fieldsCreated,
        submissions_total: (input.submissions || []).length,
        submissions_new: submissionsNew,
        cells_upserted: cellsUpserted,
        notes_added: notesAdded,
    };
}

function normSchemaFieldName(s: string): string {
    return String(s || "")
        .replace(/\s+/g, "")
        .replace(/：/g, ":")
        .replace(/（/g, "(")
        .replace(/）/g, ")")
        .replace(/？/g, "?")
        .replace(/，/g, ",")
        .toLowerCase();
}

export async function syncMikeSchema(input: MikeSchemaSyncInput): Promise<MikeSchemaSyncResult> {
    const formName = String(input.form_name || "").trim();
    if (!formName) throw "form_name 不能为空";

    ensureSqliteTable("SurveyField");
    ensureSqliteTable("SurveyRadio");
    const db = getSqliteDb();
    const now = Date.now();

    const existingFields = await getFieldList(formName);
    const byExact = new Map<string, SurveyFieldEntity>();
    const byNorm = new Map<string, SurveyFieldEntity>();
    for (const f of existingFields) {
        byExact.set(f.field_name, f);
        byNorm.set(normSchemaFieldName(f.field_name), f);
    }

    let fieldsUpdated = 0;
    let fieldsCreated = 0;
    let radiosCreated = 0;

    const updateFieldStmt = db.prepare(
        `UPDATE c_surveyfield SET data = ?, update_time = ? WHERE id = ?`,
    );
    const insertFieldStmt = db.prepare(
        `INSERT INTO c_surveyfield (id, data, create_time, update_time, delete_time) VALUES (?, ?, ?, ?, NULL)`,
    );
    const insertRadioStmt = db.prepare(
        `INSERT INTO c_surveyradio (id, data, create_time, update_time, delete_time) VALUES (?, ?, ?, ?, NULL)`,
    );

    const tx = db.transaction(() => {
        for (let idx = 0; idx < (input.fields || []).length; idx++) {
            const spec = input.fields[idx];
            if (!spec?.field_name) continue;
            const fname = String(spec.field_name).trim();
            const pos = spec.position != null ? Number(spec.position) : idx + 1;
            const hit = byExact.get(fname) || byNorm.get(normSchemaFieldName(fname));

            let fieldId: string;
            let existingRadios: SurveyRadioEntity[] = [];

            if (hit) {
                fieldId = hit.id;
                existingRadios = hit.radios || [];
                const updated: SurveyFieldEntity = {
                    ...hit,
                    field_type: spec.field_type || hit.field_type,
                    required: spec.required != null ? !!spec.required : hit.required,
                    comment: spec.comment != null ? String(spec.comment) : hit.comment,
                    placeholder: spec.placeholder != null ? String(spec.placeholder) : hit.placeholder,
                    position: pos,
                    update_time: now,
                };
                delete updated.radios;
                updateFieldStmt.run(JSON.stringify(updated), now, hit.id);
                fieldsUpdated++;
            } else {
                fieldId = nanoid(6);
                const created: SurveyFieldEntity = {
                    id: fieldId,
                    form_name: formName,
                    field_name: fname,
                    field_type: spec.field_type || "text",
                    required: !!spec.required,
                    disabled: false,
                    comment: spec.comment ? String(spec.comment) : "",
                    placeholder: spec.placeholder ? String(spec.placeholder) : "",
                    position: pos,
                    create_time: now,
                    update_time: now,
                    delete_time: null,
                };
                insertFieldStmt.run(fieldId, JSON.stringify(created), now, now);
                byExact.set(fname, created);
                byNorm.set(normSchemaFieldName(fname), created);
                fieldsCreated++;
            }

            if (Array.isArray(spec.options) && spec.options.length > 0) {
                const existingNames = new Set(existingRadios.map((r) => String(r.radio_name || "").trim()));
                for (const optRaw of spec.options) {
                    const opt = String(optRaw || "").trim();
                    if (!opt || existingNames.has(opt)) continue;
                    const rid = nanoid(6);
                    const rdoc: SurveyRadioEntity = {
                        id: rid,
                        field_id: fieldId,
                        radio_name: opt,
                        useful: true,
                        create_time: now,
                        update_time: now,
                        delete_time: null,
                    };
                    insertRadioStmt.run(rid, JSON.stringify(rdoc), now, now);
                    existingNames.add(opt);
                    radiosCreated++;
                }
            }
        }
    });
    tx();

    if (input.subtitle) {
        const currentTheme = await getFormTheme(formName);
        const nextTheme: SurveyTheme = { ...currentTheme, subtitle: input.subtitle };
        const themeKey = `form_theme:${formName}`;
        const existingTheme = await settingRepo.findOne({ key: themeKey });
        if (existingTheme) {
            await settingRepo.update({ id: existingTheme.id }, { value: nextTheme });
        } else {
            await settingRepo.insert({
                id: nanoid(8),
                key: themeKey,
                value: nextTheme,
                create_time: now,
                update_time: now,
                delete_time: null,
            });
        }
    }

    return {
        form_name: formName,
        fields_updated: fieldsUpdated,
        fields_created: fieldsCreated,
        radios_created: radiosCreated,
    };
}

export async function getPendingMikeNotes(): Promise<PendingMikeNoteItem[]> {
    ensureSqliteTable("SurveyRecord");
    ensureSqliteTable("SurveyField");
    const db = getSqliteDb();

    const rows = db
        .query(
            `SELECT id, data FROM c_surveyrecord
             WHERE delete_time IS NULL
               AND json_extract(data, '$.field_id') = ?
               AND json_extract(data, '$.item_id') LIKE 'mk_%'`,
        )
        .all(RECORD_NOTE_FIELD_ID) as Array<{ id: string; data: string }>;

    if (rows.length === 0) return [];

    const wm = (await getMikeWatermarks()).forms;
    const formIdByName = new Map<string, string>();
    for (const [fid, entry] of Object.entries(wm)) {
        if (entry?.form_name) formIdByName.set(entry.form_name, fid);
    }

    const fieldFormStmt = db.prepare(
        `SELECT json_extract(f.data, '$.form_name') AS form_name
         FROM c_surveyrecord r
         JOIN c_surveyfield f ON f.id = json_extract(r.data, '$.field_id')
         WHERE r.delete_time IS NULL
           AND json_extract(r.data, '$.item_id') = ?
           AND json_extract(r.data, '$.field_id') != ?
         LIMIT 1`,
    );

    const out: PendingMikeNoteItem[] = [];
    for (const row of rows) {
        let doc: SurveyRecordEntity;
        try {
            doc = JSON.parse(row.data);
        } catch {
            continue;
        }
        const notes = extractNoteEntries(doc);
        const pending = notes.filter((n) => n.mike_sync_status === "pending");
        if (pending.length === 0) continue;

        const itemId = String(doc.item_id || "");
        const submitId = itemId.replace(/^mk_/, "");
        const hit = fieldFormStmt.get(itemId, RECORD_NOTE_FIELD_ID) as { form_name?: string } | null;
        const formName = String(hit?.form_name || "");
        const formId = formIdByName.get(formName) || "";

        for (const n of pending) {
            out.push({
                item_id: itemId,
                submit_id: submitId,
                form_id: formId,
                form_name: formName,
                note_id: n.id,
                content: n.content,
                author: n.author || "管理员",
                create_time: n.create_time || 0,
            });
        }
    }
    return out;
}

export async function markMikeNoteSynced(input: {
    item_id: string;
    note_id: string;
    mike_note_id?: string;
}): Promise<{ ok: boolean }> {
    const item_id = String(input.item_id || "").trim();
    const note_id = String(input.note_id || "").trim();
    if (!item_id || !note_id) throw "item_id 与 note_id 不能为空";

    const existing = await recordRepo.findOne({ item_id, field_id: RECORD_NOTE_FIELD_ID });
    if (!existing) return { ok: false };

    const notes = extractNoteEntries(existing).map((n) => {
        if (n.id !== note_id) return n;
        const nextId = input.mike_note_id ? `mk_note_${input.mike_note_id}` : n.id;
        return {
            ...n,
            id: nextId,
            mike_sync_status: "synced" as const,
            mike_note_id: input.mike_note_id || n.mike_note_id,
        };
    });

    await recordRepo.update({ id: existing.id }, { notes });
    return { ok: true };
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
