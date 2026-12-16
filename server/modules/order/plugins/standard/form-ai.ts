import { isLlmConfigured, llmChat, extractJson } from "../../../../lib/llm";
import { getConfigValue } from "../../../config/config.service";
import type { FormDataItem } from "../../../../lib/form-providers";

export const REQUIRED_FORM_FIELDS = [
    "name",
    "gender",
    "surname_pinyin",
    "givenname_pinyin",
    "passport_no",
    "birth_date",
    "passport_issue_date",
    "passport_expiry",
] as const;
export type RequiredFormField = (typeof REQUIRED_FORM_FIELDS)[number];

export const REQUIRED_FORM_FIELD_LABEL: Record<RequiredFormField, string> = {
    name: "姓名",
    gender: "性别",
    surname_pinyin: "姓拼音",
    givenname_pinyin: "名拼音",
    passport_no: "护照号",
    birth_date: "出生日期",
    passport_issue_date: "护照签发日期",
    passport_expiry: "护照有效期",
};

export interface FormExtraction {
    patch: Partial<Record<RequiredFormField, string>>;
    filled_count: number;
    min_items: number;
    used_llm: boolean;
    error: string | null;
}

export async function minFilledItems(): Promise<number> {
    const v = Number(await getConfigValue<number>("form_min_items"));
    return Number.isFinite(v) && v >= 0 ? v : 20;
}

export function countFilled(data: FormDataItem[]): number {
    return data.filter((d) => {
        if (d.field_type === "meta") return false;
        if (/^(序号|提交时间|提交编号)$/.test(String(d.field_name || "").trim())) return false;
        return String(d.field_value ?? "").trim() !== "";
    }).length;
}

function usefulData(data: FormDataItem[]): Array<{ name: string; value: string }> {
    const out: Array<{ name: string; value: string }> = [];
    for (const d of data) {
        if (d.field_type === "meta") continue;
        const v = String(d.field_value ?? "").trim();
        if (!v) continue;
        out.push({ name: d.field_name, value: v.slice(0, 300) });
        if (out.length >= 200) break;
    }
    return out;
}

export function normalizeDate(raw: string): string | null {
    const s = String(raw || "").trim();
    if (!s) return null;
    let m = s.match(/(\d{4})[年./-](\d{1,2})[月./-](\d{1,2})日?/);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    m = s.match(/(\d{4})[年./-](\d{1,2})月?/);
    if (m) return `${m[1]}-${m[2].padStart(2, "0")}-01`;
    return null;
}

function normalizeFieldValue(key: RequiredFormField, raw: unknown): string | null {
    if (raw == null) return null;
    let value = String(raw).trim();
    if (!value || value === "null") return null;
    if (key === "gender") {
        if (/^(男|m|male)$/i.test(value)) return "男";
        if (/^(女|f|female)$/i.test(value)) return "女";
        return null;
    }
    if (key === "surname_pinyin" || key === "givenname_pinyin") {
        value = value.replace(/[^A-Za-z\s-]/g, "").trim().toUpperCase();
        return value || null;
    }
    if (key === "passport_no") {
        value = value.replace(/\s+/g, "").toUpperCase();
        return /^[A-Z0-9]{5,20}$/.test(value) ? value : null;
    }
    if (key === "name") {
        return value;
    }
    return normalizeDate(value);
}

/** 规则优先提取：结构化简表/麦客表单的标准字段名 0ms 直接命中，不依赖 LLM 稳定性 */
function extractDeterministic(rows: Array<{ name: string; value: string }>): Partial<Record<RequiredFormField, string>> {
    const patch: Partial<Record<RequiredFormField, string>> = {};
    const pick = (patterns: RegExp[], exclude?: RegExp): string | null => {
        for (const pat of patterns) {
            const hit = rows.find((r) => {
                const n = r.name.trim();
                if (exclude && exclude.test(n)) return false;
                return pat.test(n);
            });
            if (hit && hit.value.trim()) return hit.value.trim();
        }
        return null;
    };

    const nameRaw = pick([/^中文姓名$/, /^姓名$/, /申请人姓名/, /姓名/], /曾用名|拼音|英文|父亲|母亲|配偶|紧急|联系人|同行|邀请|公司|单位/);
    const genderRaw = pick([/^性别$/, /性别/], /父亲|母亲|配偶|同行|子女/);
    const surnameRaw = pick([/^姓[\s(（]*拼音[)）]*$/, /姓.*拼音/, /护照.*姓/, /^surname$/i, /^last\s*name$/i], /曾用名|父亲|母亲|配偶/);
    const givenRaw = pick([/^名[\s(（]*拼音[)）]*$/, /名.*拼音/, /护照.*名/, /^given\s*name$/i, /^first\s*name$/i], /曾用名|父亲|母亲|配偶/);
    const passportRaw = pick([/^护照号[码]?$/, /护照号/, /passport.*no/i, /passport.*number/i], /旧护照|过期|原护照|父亲|母亲|配偶/);
    const birthRaw = pick([/^出生日期$/, /出生年月/, /出生日期/, /date\s*of\s*birth/i], /父亲|母亲|配偶|子女|同行/);
    const issueRaw = pick([/^护照签发日期$/, /护照.*签发日期/, /签发日期/, /issue\s*date/i], /身份证|旧护照|签证/);
    const expiryRaw = pick([/^护照有效期[至]?$/, /护照.*(有效期|失效日期|到期日期)/, /(有效期至|失效日期|到期日期)/, /expiry\s*date/i], /身份证|旧护照|签证/);

    const candidates: Array<[RequiredFormField, string | null]> = [
        ["name", nameRaw],
        ["gender", genderRaw],
        ["surname_pinyin", surnameRaw],
        ["givenname_pinyin", givenRaw],
        ["passport_no", passportRaw],
        ["birth_date", birthRaw],
        ["passport_issue_date", issueRaw],
        ["passport_expiry", expiryRaw],
    ];
    for (const [k, raw] of candidates) {
        const v = normalizeFieldValue(k, raw);
        if (v) patch[k] = v;
    }
    return patch;
}

export async function extractRequiredFields(data: FormDataItem[]): Promise<FormExtraction> {
    const rows = usefulData(data);
    const filled_count = countFilled(data);
    const min_items = await minFilledItems();
    const base = { filled_count, min_items, used_llm: false };
    if (rows.length === 0) {
        return { ...base, patch: {}, error: "表单没有填写内容" };
    }

    // 1. 先走确定性规则提取：8 个必备项全部命中时直接返回，无需调 LLM
    const patch: Partial<Record<RequiredFormField, string>> = extractDeterministic(rows);
    if (missingRequired(patch).length === 0) {
        return { ...base, patch, used_llm: false, error: null };
    }

    if (!isLlmConfigured()) {
        if (Object.keys(patch).length > 0) {
            return { ...base, patch, used_llm: false, error: null };
        }
        return { ...base, patch: {}, error: "LLM 未配置，无法识别表单字段" };
    }

    // 2. 仍有缺项时调 LLM 补齐，失败/JSON 解析失败自动重试 1 次
    const prompt = await getConfigValue<string>("form_transcribe_prompt");
    let parsed: any = null;
    let lastErr: string | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const raw = await llmChat(
                [
                    { role: "system", content: prompt },
                    { role: "user", content: `表单数据：\n${JSON.stringify(rows, null, 0).slice(0, 20000)}` },
                ],
                { temperature: 0, maxTokens: 2000 },
            );
            parsed = extractJson(raw);
            if (parsed && typeof parsed === "object") {
                lastErr = null;
                break;
            }
            lastErr = "LLM 未返回可解析的 JSON";
        } catch (e) {
            lastErr = `LLM 调用失败：${e instanceof Error ? e.message : String(e)}`;
        }
    }

    if (!parsed || typeof parsed !== "object") {
        // 如果规则已经提取到了部分字段，仍然保留；只有在完全没提取到时才报错
        if (Object.keys(patch).length > 0) {
            return { ...base, patch, used_llm: true, error: null };
        }
        return { ...base, patch: {}, error: lastErr || "LLM 未返回可解析的 JSON" };
    }

    for (const key of REQUIRED_FORM_FIELDS) {
        if (patch[key]) continue;
        const value = normalizeFieldValue(key, parsed[key]);
        if (value) patch[key] = value;
    }
    if (!patch.name) {
        const raw = rawName(rows);
        if (raw) patch.name = raw;
    }
    return { ...base, patch, used_llm: true, error: null };
}

/** 客户常把拼音填进「中文姓名」栏，模型会判定成无法确定而留空，这时直接取原文兜底 */
function rawName(rows: Array<{ name: string; value: string }>): string {
    const candidates = rows.filter((r) => /姓名/.test(r.name) && !/曾用名/.test(r.name));
    const hit = candidates.find((r) => r.name.trim() === "姓名") || candidates[0];
    return hit ? hit.value.trim() : "";
}

export function missingRequired(patch: Partial<Record<RequiredFormField, string>>): RequiredFormField[] {
    return REQUIRED_FORM_FIELDS.filter((k) => !String(patch[k] ?? "").trim());
}
