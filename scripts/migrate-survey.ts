/**
 * 无损把独立简表服务（typesurvey.db + data/uploads/）的历史数据导入本系统：
 * - fields   -> c_surveyfield
 * - radios   -> c_surveyradio
 * - records  -> c_surveyrecord
 * - settings -> c_surveysetting
 * - uploads/ -> data/uploads/（跳过同名已有文件，绝不覆盖）
 *
 * 幂等、绝不覆盖已有记录（INSERT OR IGNORE），保留原始 id 与时间戳。
 *
 * 用法：
 *   bun run scripts/migrate-survey.ts --src=C:\items\nw_third\typesurvey\data\typesurvey.db
 */
import path from "path";
import fs from "fs";
import { Database } from "bun:sqlite";

function arg(name: string, fallback: string): string {
    const prefix = `--${name}=`;
    const hit = process.argv.find((a) => a.startsWith(prefix));
    return hit ? hit.slice(prefix.length) : fallback;
}

const SRC = arg("src", "C:/items/nw_third/typesurvey/data/typesurvey.db");
const DST = arg("dst", process.env.SQLITE_DB_PATH || path.resolve(process.cwd(), "data/app.db"));
const SRC_UPLOADS = arg("uploads", path.join(path.dirname(SRC), "uploads"));
const DST_UPLOADS = arg("dst-uploads", path.resolve(process.cwd(), "data/uploads"));

if (!fs.existsSync(SRC)) {
    console.error(`[migrate-survey] 源库不存在: ${SRC}`);
    process.exit(1);
}

const srcDb = new Database(SRC, { readonly: true });
const dstDb = new Database(DST);
dstDb.exec("PRAGMA journal_mode = WAL;");
dstDb.exec("PRAGMA busy_timeout = 10000;");

function ensureTable(name: string, idxFields: string[]) {
    dstDb.exec(`
        CREATE TABLE IF NOT EXISTS "${name}" (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            create_time INTEGER,
            update_time INTEGER,
            delete_time INTEGER
        )
    `);
    dstDb.exec(`CREATE INDEX IF NOT EXISTS "idx_${name}_delete_time" ON "${name}" (delete_time)`);
    for (const f of idxFields) {
        dstDb.exec(`CREATE INDEX IF NOT EXISTS "idx_${name}_j_${f}" ON "${name}" (json_extract(data, '$.${f}'))`);
    }
}

function migrateTable(srcTable: string, dstTable: string, idxFields: string[]) {
    ensureTable(dstTable, idxFields);
    const exists = srcDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
        .get(srcTable);
    if (!exists) {
        console.log(`[migrate-survey] 源表 ${srcTable} 不存在，跳过`);
        return { total: 0, inserted: 0 };
    }
    const rows = srcDb.prepare(`SELECT id, body, create_time, delete_time FROM "${srcTable}"`).all() as Array<{
        id: string;
        body: string;
        create_time: number | null;
        delete_time: number | null;
    }>;
    const stmt = dstDb.prepare(
        `INSERT OR IGNORE INTO "${dstTable}" (id, data, create_time, update_time, delete_time) VALUES (?, ?, ?, ?, ?)`,
    );
    let inserted = 0;
    const tx = dstDb.transaction(() => {
        for (const r of rows) {
            let parsed: Record<string, any> = {};
            try {
                parsed = JSON.parse(r.body);
            } catch {
                parsed = { id: r.id };
            }
            parsed.id = r.id;
            const ct = Number(r.create_time ?? parsed.create_time ?? Date.now());
            const ut = Number(parsed.update_time ?? ct);
            const dt = r.delete_time ?? parsed.delete_time ?? null;
            parsed.create_time = ct;
            parsed.update_time = ut;
            parsed.delete_time = dt;
            const res = stmt.run(r.id, JSON.stringify(parsed), ct, ut, dt);
            if (res.changes > 0) inserted++;
        }
    });
    tx();
    console.log(`[migrate-survey] ${srcTable} -> ${dstTable}: 源 ${rows.length} 条，新导入 ${inserted} 条`);
    return { total: rows.length, inserted };
}

migrateTable("fields", "c_surveyfield", ["form_name"]);
migrateTable("radios", "c_surveyradio", ["field_id"]);
migrateTable("records", "c_surveyrecord", ["item_id", "field_id"]);
migrateTable("settings", "c_surveysetting", ["key"]);

srcDb.close();
dstDb.close();

if (fs.existsSync(SRC_UPLOADS)) {
    if (!fs.existsSync(DST_UPLOADS)) fs.mkdirSync(DST_UPLOADS, { recursive: true });
    let copied = 0;
    for (const entry of fs.readdirSync(SRC_UPLOADS)) {
        const srcFile = path.join(SRC_UPLOADS, entry);
        const dstFile = path.join(DST_UPLOADS, entry);
        if (fs.statSync(srcFile).isFile() && !fs.existsSync(dstFile)) {
            fs.copyFileSync(srcFile, dstFile);
            copied++;
        }
    }
    console.log(`[migrate-survey] uploads: 复制 ${copied} 个新文件 -> ${DST_UPLOADS}`);
}

console.log(`[migrate-survey] 完成 -> ${DST}`);
