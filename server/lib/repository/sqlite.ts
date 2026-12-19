import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { nanoid } from "nanoid";
import { Database } from "bun:sqlite";
import type { RepositoryDriver } from "./driver";

const _filename = fileURLToPath(import.meta.url);
const SERVER_DIR = path.resolve(path.dirname(_filename), "../..");
const DATA_DIR = path.join(path.resolve(SERVER_DIR, ".."), "data");
const DB_PATH = process.env.SQLITE_DB_PATH || path.join(DATA_DIR, "app.db");

let db: Database | null = null;
const ensuredTables = new Set<string>();

/** 常用业务字段的 JSON 表达式索引（只读增强，绝不改写原表结构与已有数据） */
const COLLECTION_INDEXES: Record<string, string[]> = {
    c_order: ["chat_id", "external_id", "customer_id", "case_id"],
    c_accountpool: ["order_id", "email"],
    c_confirmation: ["order_id", "customer_id", "status", "token"],
    c_conversation: ["chat_id", "msgid"],
    c_chat: ["chat_id"],
    c_chatmember: ["chat_id", "wechat_id"],
    c_robottask: ["order_id", "account_id", "status"],
    c_emaillink: ["email_id", "customer_id"],
    c_job: ["order_id", "status", "task_id"],
    c_customer: ["email", "phone", "passport_no", "name"],
    c_account: ["email", "wechat_id"],
    c_config: ["key"],
    c_material: ["order_id", "customer_id"],
    c_submission: ["form_key", "key"],
    c_contract: ["previous_id", "status"],
    c_contractsigner: ["contract_id", "name"],
    c_contractmember: ["name"],
    c_surveyfield: ["form_name"],
    c_surveyradio: ["field_id"],
    c_surveyrecord: ["item_id", "field_id"],
    c_surveysetting: ["key"],
};

export function getSqliteDb(): Database {
    return getDb();
}

export function ensureSqliteTable(collection: string): string {
    const t = tableName(collection);
    ensureTable(t);
    return t;
}

function getDb(): Database {
    if (db) return db;
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    db = new Database(DB_PATH);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    // 同步、麦客、邮件、指标几个定时任务共用这一条连接，写入撞车时等一会儿而不是直接抛 SQLITE_BUSY
    db.exec("PRAGMA busy_timeout = 10000;");
    return db;
}

function tableName(collection: string): string {
    const safe = collection.toLowerCase().replace(/[^a-z0-9_]/g, "_");
    if (!safe) throw new Error(`invalid collection name: ${collection}`);
    return `c_${safe}`;
}

function ensureTable(name: string): void {
    if (ensuredTables.has(name)) return;
    const conn = getDb();
    conn.exec(
        `CREATE TABLE IF NOT EXISTS "${name}" (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            create_time INTEGER,
            update_time INTEGER,
            delete_time INTEGER
        )`,
    );
    try {
        conn.exec(`CREATE INDEX IF NOT EXISTS "idx_${name}_delete_time" ON "${name}" (delete_time)`);
        for (const field of COLLECTION_INDEXES[name] || []) {
            conn.exec(
                `CREATE INDEX IF NOT EXISTS "idx_${name}_j_${field}" ON "${name}" (json_extract(data, '$.${field}'))`,
            );
        }
    } catch (e) {
        console.warn(`[sqlite] ensure indexes skipped for ${name}:`, e);
    }
    ensuredTables.add(name);
}

interface Row {
    id: string;
    data: string;
    create_time: number | null;
    update_time: number | null;
    delete_time: number | null;
    rowid: number;
}

function parseRow(r: Row): Record<string, any> {
    try {
        return { ...JSON.parse(r.data), id: r.id };
    } catch {
        return { id: r.id };
    }
}

function matches(row: Record<string, any>, where: Record<string, any>): boolean {
    for (const [key, val] of Object.entries(where)) {
        if (val === undefined || val === "") continue;
        if (val === null) {
            if (row[key] !== null) return false;
            continue;
        }
        if (typeof val === "object" && !Array.isArray(val)) {
            for (const [op, opVal] of Object.entries(val as Record<string, any>)) {
                const rowVal = row[key];
                if (op === "$eq") { if (rowVal !== opVal) return false; }
                if (op === "$ne") { if (rowVal === opVal) return false; }
                if (op === "$gt") { if (!(rowVal > opVal)) return false; }
                if (op === "$gte") { if (!(rowVal >= opVal)) return false; }
                if (op === "$lt") { if (!(rowVal < opVal)) return false; }
                if (op === "$lte") { if (!(rowVal <= opVal)) return false; }
                if (op === "$in") { if (!Array.isArray(opVal) || !opVal.includes(rowVal)) return false; }
            }
        } else {
            if (row[key] !== val) return false;
        }
    }
    return true;
}

function equalsWhere(row: Record<string, any>, where: Record<string, any>): boolean {
    for (const [key, val] of Object.entries(where)) {
        if (row[key] !== val) return false;
    }
    return true;
}

function isIdOnlyWhere(where: Record<string, any>): where is { id: string } {
    return typeof where.id === "string" && Object.keys(where).length === 1;
}

function scan(name: string, reverse: boolean): Row[] {
    ensureTable(name);
    const sql = `SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}" ORDER BY rowid ${reverse ? "DESC" : "ASC"}`;
    return getDb().prepare(sql).all() as Row[];
}

const SAFE_JSON_KEY = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

function buildSqlFilter(
    where: Record<string, any> | undefined,
    opts: { includeDeleted?: boolean; since?: number },
): { clause: string; params: any[]; fullyPushed: boolean } {
    const conds: string[] = [];
    const params: any[] = [];
    let fullyPushed = true;

    if (!opts.includeDeleted) conds.push("delete_time IS NULL");
    if (opts.since !== undefined) {
        conds.push("create_time >= ?");
        params.push(opts.since);
    }

    for (const [key, val] of Object.entries(where || {})) {
        if (val === undefined || val === "") continue;
        if (key === "id" && (typeof val === "string" || typeof val === "number")) {
            conds.push("id = ?");
            params.push(val);
        } else if (SAFE_JSON_KEY.test(key) && (typeof val === "string" || typeof val === "number")) {
            conds.push(`json_extract(data, '$.${key}') = ?`);
            params.push(val);
        } else {
            fullyPushed = false;
        }
    }

    return {
        clause: conds.length > 0 ? ` WHERE ${conds.join(" AND ")}` : "",
        params,
        fullyPushed,
    };
}

export const SqliteDriver: RepositoryDriver = {
    async find(collection, where = {}, config) {
        const name = tableName(collection);
        ensureTable(name);
        const since = config?.since;
        const limit = config?.limit;
        const offset = config?.offset || 0;

        const { clause, params, fullyPushed } = buildSqlFilter(where, { includeDeleted: false, since });
        let sql = `SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}"${clause} ORDER BY rowid ${config?.oldestFirst ? "ASC" : "DESC"}`;

        if (fullyPushed && limit !== undefined) {
            sql += ` LIMIT ? OFFSET ?`;
            const rows = getDb().prepare(sql).all(...params, limit, offset) as Row[];
            return rows.map(parseRow);
        }

        const rows = getDb().prepare(sql).all(...params) as Row[];
        const results: Record<string, any>[] = [];
        for (const r of rows) {
            const row = parseRow(r);
            if (!fullyPushed && !matches(row, where)) continue;
            results.push(row);
            if (limit !== undefined && results.length >= offset + limit) break;
        }
        if (offset > 0 || limit !== undefined) {
            return results.slice(offset, limit !== undefined ? offset + limit : undefined);
        }
        return results;
    },

    async findEach(collection, where, callback, config) {
        const rows = scan(tableName(collection), false);
        let count = 0;
        const since = config?.since;
        const limit = config?.limit;
        for (const r of rows) {
            if (r.delete_time) continue;
            if (since !== undefined && (r.create_time ?? 0) < since) continue;
            const row = parseRow(r);
            if (!matches(row, where)) continue;
            callback(row);
            count++;
            if (limit && count >= limit) break;
        }
        return count;
    },

    async sum(collection, field, where = {}, since) {
        const rows = scan(tableName(collection), false);
        let total = 0;
        for (const r of rows) {
            if (r.delete_time) continue;
            if (since !== undefined && (r.create_time ?? 0) < since) continue;
            const row = parseRow(r);
            if (where && !matches(row, where)) continue;
            total += row[field] || 0;
        }
        return total;
    },

    async findOne(collection, where, reverse = false) {
        const name = tableName(collection);
        ensureTable(name);
        const { clause, params, fullyPushed } = buildSqlFilter(where, { includeDeleted: false });
        const order = reverse ? "DESC" : "ASC";
        if (fullyPushed) {
            const r = getDb()
                .prepare(`SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}"${clause} ORDER BY rowid ${order} LIMIT 1`)
                .get(...params) as Row | null;
            return r ? parseRow(r) : null;
        }
        const rows = getDb()
            .prepare(`SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}"${clause} ORDER BY rowid ${order}`)
            .all(...params) as Row[];
        for (const r of rows) {
            const row = parseRow(r);
            if (matches(row, where)) return row;
        }
        return null;
    },

    async findIgnoreDelete(collection, where) {
        const name = tableName(collection);
        ensureTable(name);
        const { clause, params, fullyPushed } = buildSqlFilter(where, { includeDeleted: true });
        if (fullyPushed) {
            const r = getDb()
                .prepare(`SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}"${clause} ORDER BY rowid ASC LIMIT 1`)
                .get(...params) as Row | null;
            return r ? parseRow(r) : null;
        }
        const rows = getDb()
            .prepare(`SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}"${clause} ORDER BY rowid ASC`)
            .all(...params) as Row[];
        for (const r of rows) {
            const row = parseRow(r);
            if (matches(row, where)) return row;
        }
        return null;
    },

    async findAllIgnoreDelete(collection) {
        const rows = scan(tableName(collection), false);
        return rows.map(parseRow);
    },

    async findByIds(collection, ids) {
        if (ids.length === 0) return [];
        const name = tableName(collection);
        ensureTable(name);
        const idSet = new Set(ids);
        const all: Record<string, any>[] = [];
        const list = [...idSet];
        const CHUNK = 500;
        for (let i = 0; i < list.length; i += CHUNK) {
            const chunk = list.slice(i, i + CHUNK);
            const placeholders = chunk.map(() => "?").join(",");
            const rows = getDb()
                .prepare(`SELECT id, data, create_time, update_time, delete_time, rowid FROM "${name}" WHERE id IN (${placeholders}) AND delete_time IS NULL ORDER BY rowid ASC`)
                .all(...chunk) as Row[];
            for (const r of rows) all.push(parseRow(r));
        }
        return all;
    },

    async *findAllIgnoreDeleteBatch(collection, batchSize = 1000) {
        const rows = scan(tableName(collection), false);
        for (let i = 0; i < rows.length; i += batchSize) {
            yield rows.slice(i, i + batchSize).map(parseRow);
        }
    },

    async insert(collection, entity) {
        const name = tableName(collection);
        ensureTable(name);
        const now = Date.now();
        const id = entity.id || nanoid(6);
        const row = {
            ...entity,
            id,
            create_time: entity.create_time || now,
            update_time: entity.update_time || now,
            delete_time: null,
        };
        getDb()
            .prepare(`INSERT OR REPLACE INTO "${name}" (id, data, create_time, update_time, delete_time) VALUES (?, ?, ?, ?, ?)`)
            .run(id, JSON.stringify(row), row.create_time, row.update_time, null);
        return row;
    },

    async update(collection, where, updateData, includeDeleted = false) {
        const name = tableName(collection);
        ensureTable(name);
        const now = Date.now();
        const stmt = getDb().prepare(`UPDATE "${name}" SET data = ?, update_time = ?, delete_time = ? WHERE id = ?`);
        const writeBack = (id: string, row: Record<string, any>): void => {
            stmt.run(JSON.stringify(row), row.update_time ?? now, row.delete_time ?? null, id);
        };

        if (isIdOnlyWhere(where)) {
            const r = getDb().prepare(`SELECT data FROM "${name}" WHERE id = ?`).get(where.id) as { data: string } | null;
            if (!r) return false;
            const row = JSON.parse(r.data);
            if (!includeDeleted && row.delete_time) return false;
            Object.assign(row, updateData, { update_time: now });
            writeBack(where.id, row);
            return true;
        }

        const rows = scan(name, false);
        let updated = false;
        for (const r of rows) {
            const row = parseRow(r);
            if (!includeDeleted && row.delete_time) continue;
            if (!equalsWhere(row, where)) continue;
            Object.assign(row, updateData, { update_time: now });
            writeBack(r.id, row);
            updated = true;
        }
        return updated;
    },

    async delete(collection, where) {
        const now = Date.now();
        return this.update(collection, where, { delete_time: now });
    },

    async truncate(collection) {
        const name = tableName(collection);
        ensureTable(name);
        getDb().exec(`DELETE FROM "${name}"`);
    },

    async hardDelete(collection, where) {
        const name = tableName(collection);
        ensureTable(name);
        const del = getDb().prepare(`DELETE FROM "${name}" WHERE id = ?`);
        if (isIdOnlyWhere(where)) {
            const r = getDb().prepare(`SELECT id FROM "${name}" WHERE id = ?`).get(where.id);
            if (!r) return false;
            del.run(where.id);
            return true;
        }
        const rows = scan(name, false);
        let deleted = false;
        for (const r of rows) {
            const row = parseRow(r);
            if (!equalsWhere(row, where)) continue;
            del.run(r.id);
            deleted = true;
        }
        return deleted;
    },

    async atomicPatch(collection, where, patch, includeDeleted = false) {
        const name = tableName(collection);
        ensureTable(name);
        const now = Date.now();
        const stmt = getDb().prepare(`UPDATE "${name}" SET data = ?, update_time = ?, delete_time = ? WHERE id = ?`);

        if (isIdOnlyWhere(where)) {
            const r = getDb().prepare(`SELECT data FROM "${name}" WHERE id = ?`).get(where.id) as { data: string } | null;
            if (!r) return false;
            const row = JSON.parse(r.data);
            if (!includeDeleted && row.delete_time) return false;
            const patchData = patch(row);
            if (!patchData) return false;
            Object.assign(row, patchData, { update_time: now });
            stmt.run(JSON.stringify(row), row.update_time ?? now, row.delete_time ?? null, where.id);
            return true;
        }

        const rows = scan(name, false);
        let updated = false;
        for (const r of rows) {
            const row = parseRow(r);
            if (!includeDeleted && row.delete_time) continue;
            if (!equalsWhere(row, where)) continue;
            const patchData = patch(row);
            if (!patchData) continue;
            Object.assign(row, patchData, { update_time: now });
            stmt.run(JSON.stringify(row), row.update_time ?? now, row.delete_time ?? null, r.id);
            updated = true;
        }
        return updated;
    },

    async batchInsert(collection, entities) {
        if (entities.length === 0) return 0;
        const name = tableName(collection);
        ensureTable(name);
        const now = Date.now();
        const insert = getDb().prepare(
            `INSERT OR REPLACE INTO "${name}" (id, data, create_time, update_time, delete_time) VALUES (?, ?, ?, ?, ?)`,
        );
        const tx = getDb().transaction((rows: Record<string, any>[]) => {
            for (const e of rows) {
                const id = e.id || nanoid(6);
                const row = {
                    ...e,
                    id,
                    create_time: e.create_time || now,
                    update_time: e.update_time || now,
                    delete_time: null,
                };
                insert.run(id, JSON.stringify(row), row.create_time, row.update_time, null);
            }
        });
        tx(entities);
        return entities.length;
    },

    async count(collection, where = {}, since) {
        const rows = scan(tableName(collection), false);
        let count = 0;
        for (const r of rows) {
            if (r.delete_time) continue;
            if (since !== undefined && (r.create_time ?? 0) < since) continue;
            if (where && !matches(parseRow(r), where)) continue;
            count++;
        }
        return count;
    },
};
