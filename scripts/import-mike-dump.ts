/**
 * 将 mike2api 的 store_*.json（如 C:\items\nw_third\mike2api\data\store_2026-12-10.json）
 * 幂等、去重、无损导入到 Evaluation-Automation 的简表系统（POST /api/survey/mike-sync）。
 *
 * 特性：
 * - 按规范化表单名归并麦客多修订版 formId 到真实主 form_id（取自 raw 中的 handleGetListFormSummary）
 * - 优先保留 maike|<submit_id> 记录，并对 Excel 导入的旧键（formId|name|submitTime）自动去重
 * - 保留原始提交时间（submitTime -> ms），从 raw 中提取字段顺序，保证字段在简表中有序展示
 * - 分批调用 /api/survey/mike-sync（每批 80 条），可重复执行、绝不重复建表或重复插入
 *
 * 用法：
 *   bun run scripts/import-mike-dump.ts --src=C:\items\nw_third\mike2api\data\store_2026-12-10.json --studio=http://192.168.1.14:2900
 */
import fs from "fs";
import crypto from "crypto";

function arg(name: string, fallback: string): string {
    const prefix = `--${name}=`;
    const hit = process.argv.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : fallback;
}

const SRC = arg("src", "C:/items/nw_third/mike2api/data/store_2026-12-10.json");
const STUDIO = arg("studio", process.env.STUDIO_URL || "http://192.168.1.14:2900").replace(/\/+$/, "");
const EMAIL = arg("email", process.env.STUDIO_EMAIL || "admin@gmail.com");
const PASSWORD = arg("password", process.env.STUDIO_PASSWORD || "demo123@");
const BATCH_SIZE = Number(arg("batch", "80"));

const SKIP_META_FIELDS = new Set(["序号", "提交时间", "提交ID", "提交id"]);

function parseTimeMs(str: string | undefined): number {
    if (!str) return Date.now();
    const s = String(str).trim().replace(" ", "T");
    const d = new Date(s.length === 16 ? s + ":00+08:00" : s + "+08:00");
    return isNaN(d.getTime()) ? Date.now() : d.getTime();
}

function canonName(s: string): string {
    return String(s || "")
        .toLowerCase()
        .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function stableHash(s: string): string {
    return crypto.createHash("sha1").update(s).digest("hex").slice(0, 12);
}

function valueToString(v: unknown): string {
    if (v == null) return "";
    if (typeof v === "string") return v.trim();
    if (typeof v === "number" || typeof v === "boolean") return String(v);
    if (Array.isArray(v)) return v.map(valueToString).filter(Boolean).join(" | ");
    if (typeof v === "object") {
        const obj = v as Record<string, any>;
        if (typeof obj.n === "string" && typeof obj.u === "string" && typeof obj.e === "string") {
            return `${obj.n}.${obj.e}`;
        }
        if (typeof obj.n === "string") return obj.n.trim();
        return JSON.stringify(v);
    }
    return String(v);
}

async function studioLogin(): Promise<string> {
    const res = await fetch(`${STUDIO}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identify: { email: EMAIL, password: PASSWORD } }),
    });
    const j = (await res.json()) as any;
    if (!j?.success || !j?.data?.token) {
        throw new Error(`Studio login failed: ${JSON.stringify(j)}`);
    }
    return j.data.token;
}

async function studioPost(token: string, path: string, body: Record<string, any>) {
    const res = await fetch(`${STUDIO}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", token, Authorization: token },
        body: JSON.stringify({ ...body, auth: token }),
    });
    const j = (await res.json()) as any;
    if (!j?.success) {
        throw new Error(`Studio ${path} failed: ${j?.message || JSON.stringify(j)}`);
    }
    return j.data;
}

async function main() {
    console.log(`[import-mike-dump] 读取 ${SRC} …`);
    const rawText = fs.readFileSync(SRC, "utf8");
    const store = JSON.parse(rawText) as {
        forms?: Record<string, any>;
        submissions?: Record<string, any>;
        raw?: Array<{ ts?: string; url?: string; data?: any }>;
    };

    // 1. 从 raw 中解析麦客真实主 form_id、总数、最后提交时间，以及各表单的有序字段列表
    const canonicalByName = new Map<
        string,
        { form_id: string; form_name: string; count: number; last_submit_at: string }
    >();
    const orderedFieldsByFormName = new Map<string, Array<{ field_name: string; position: number }>>();

    for (const r of store.raw || []) {
        const url = String(r.url || "");
        if (url.includes("handleGetListFormSummary.php") && r.data?.list?.d) {
            const mpLa = r.data.list.mp_frLA || {};
            for (const row of r.data.list.d) {
                if (!Array.isArray(row) || row.length < 9) continue;
                const fid = String(row[0]);
                const fname = String(row[7] || "").trim();
                const cnt = Number(row[8] || 0);
                if (!fname) continue;
                canonicalByName.set(canonName(fname), {
                    form_id: fid,
                    form_name: fname,
                    count: cnt,
                    last_submit_at: String(mpLa[fid] || ""),
                });
            }
        }
        if (url.includes("handleGetListFormSubmitSummary.php") && Array.isArray(r.data?.cp)) {
            const frName = Array.isArray(r.data?.fr) ? String(r.data.fr[0] || "").trim() : "";
            if (frName) {
                const flds: Array<{ field_name: string; position: number }> = [];
                let pos = 0;
                for (const item of r.data.cp) {
                    if (!Array.isArray(item) || item.length < 3) continue;
                    const typeCode = Number(item[1] || 0);
                    if (typeCode === 17 || typeCode === 19) continue;
                    const title = String(item[2]?.t || "").trim();
                    if (!title || SKIP_META_FIELDS.has(title)) continue;
                    pos += 1;
                    flds.push({ field_name: title, position: pos });
                }
                if (flds.length > 0) orderedFieldsByFormName.set(canonName(frName), flds);
            }
        }
    }

    // 2. 按表单聚合 submissions，优先 maike| 键并按 (formName, name, submitTime) 去重
    const allEntries = Object.entries(store.submissions || {});
    // maike| 记录排前面，确保去重时优先保留真实 submit_id
    allEntries.sort(([ka], [kb]) => {
        const aM = ka.startsWith("maike|") ? 0 : 1;
        const bM = kb.startsWith("maike|") ? 0 : 1;
        return aM - bM;
    });

    interface GroupedForm {
        mikeFormId: string;
        formName: string;
        mikeTotalCount?: number;
        mikeLastSubmitAt?: string;
        seenSig: Set<string>;
        submissions: Array<{
            submit_id: string;
            submit_time: number;
            fields: Array<{ field_name: string; field_value: string }>;
            note_count?: number;
        }>;
    }

    const byForm = new Map<string, GroupedForm>();
    let skippedDup = 0;

    for (const [key, sub] of allEntries) {
        const rawFormName = String(sub.formName || "").trim();
        if (!rawFormName) continue;
        const ck = canonName(rawFormName);
        const canon = canonicalByName.get(ck);
        const formName = canon?.form_name || rawFormName;
        const mikeFormId = canon?.form_id || String(sub.formId || `dump_${stableHash(ck)}`);

        let grp = byForm.get(ck);
        if (!grp) {
            grp = {
                mikeFormId,
                formName,
                mikeTotalCount: canon?.count,
                mikeLastSubmitAt: canon?.last_submit_at,
                seenSig: new Set(),
                submissions: [],
            };
            byForm.set(ck, grp);
        }

        const submitTimeStr = String(sub.submitTime || "").trim();
        const nameStr = String(sub.name || "").trim();
        const sig = `${nameStr}|${submitTimeStr.slice(0, 16)}`;
        if (nameStr && submitTimeStr && grp.seenSig.has(sig)) {
            skippedDup++;
            continue;
        }
        if (nameStr && submitTimeStr) grp.seenSig.add(sig);

        const isMaike = key.startsWith("maike|");
        const submitId = isMaike ? key.slice("maike|".length) : `ex_${stableHash(`${mikeFormId}|${key}`)}`;
        const submitTime = parseTimeMs(submitTimeStr);

        const cells: Array<{ field_name: string; field_value: string }> = [];
        const seenFieldNames = new Set<string>();
        const rawFields = Array.isArray(sub.fields) ? sub.fields : [];
        for (const f of rawFields) {
            const fname = String(f?.name || f?.fieldId || "").trim();
            if (!fname || SKIP_META_FIELDS.has(fname)) continue;
            const val = valueToString(f?.value);
            if (!val) continue;
            if (seenFieldNames.has(fname)) continue;
            seenFieldNames.add(fname);
            cells.push({ field_name: fname, field_value: val });
        }
        if (cells.length === 0) continue;

        const noteCount = Array.isArray(sub.raw) && sub.raw.length >= 12 ? Number(sub.raw[11] || 0) : undefined;
        grp.submissions.push({
            submit_id: submitId,
            submit_time: submitTime,
            fields: cells,
            note_count: noteCount,
        });
    }

    console.log(
        `[import-mike-dump] 解析完成：共 ${byForm.size} 张表单，待导入 ${Array.from(byForm.values()).reduce((s, g) => s + g.submissions.length, 0)} 条提交（去重跳过 ${skippedDup} 条）`,
    );

    // 3. 登录 Studio 并分批调用 /api/survey/mike-sync
    const token = await studioLogin();
    let grandNew = 0;
    let grandTotal = 0;
    let grandCells = 0;

    for (const [ck, grp] of byForm.entries()) {
        // 按提交时间倒序，最新先入
        grp.submissions.sort((a, b) => b.submit_time - a.submit_time);
        const orderedFields = orderedFieldsByFormName.get(ck) || [];
        let formNew = 0;
        let formCells = 0;

        for (let i = 0; i < grp.submissions.length; i += BATCH_SIZE) {
            const chunk = grp.submissions.slice(i, i + BATCH_SIZE);
            const isLast = i + BATCH_SIZE >= grp.submissions.length;
            const res = await studioPost(token, "/api/survey/mike-sync", {
                mike_form_id: grp.mikeFormId,
                form_name: grp.formName,
                mike_total_count: grp.mikeTotalCount,
                mike_last_submit_at: grp.mikeLastSubmitAt,
                fields: i === 0 ? orderedFields : [],
                submissions: chunk,
                // 注意：这里不把 mike_total_count 写成满水位，如果实际导入条数 < 麦客总数则记录实际已导入条数，
                // 避免后续巡检误以为已经全量同步完！
                update_watermark: isLast,
            });
            formNew += res.submissions_new || 0;
            formCells += res.cells_upserted || 0;
        }
        grandNew += formNew;
        grandTotal += grp.submissions.length;
        grandCells += formCells;
        console.log(
            `  ✓ [${grp.mikeFormId}] ${grp.formName}: 提交 ${grp.submissions.length} 条（新增 ${formNew}，单元格 ${formCells}）`,
        );
    }

    console.log(
        `\n[import-mike-dump] 全部导入完成！共 ${byForm.size} 张表单 / ${grandTotal} 条提交（新增 ${grandNew} 条，${grandCells} 个字段值）-> ${STUDIO}`,
    );
}

main().catch((err) => {
    console.error("[import-mike-dump] FATAL:", err);
    process.exit(1);
});
