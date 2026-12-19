import Repository from "../../lib/repository";
import { nanoid } from "nanoid";
import type {
    RobotTaskEntity,
    RobotApplicationResult,
} from "../../../shared/modules/robot-task/robot-task.entity";
import { ROBOT_TASK_FINAL } from "../../../shared/modules/robot-task/robot-task.entity";
import * as accountService from "../account-pool/account-pool.service";

const repo: Repository<RobotTaskEntity> = Repository.instance("RobotTask");

const ROBOT_TIMEOUT_ERROR = "等待机器人回调超时，请确认机器人当前状态后重试";

async function expireStaleTasks(filter: { order_id?: string; account_id?: string }): Promise<void> {
    const rows = await repo.find({ ...filter, status: { $in: ["pending", "dispatched", "running"] } });
    const now = Date.now();
    for (const task of rows) {
        const wait = task.status === "running" ? 60 * 60_000 : 15 * 60_000;
        const lastUpdate = task.update_time || task.dispatched_time || task.create_time;
        if (now - lastUpdate < wait) continue;
        await repo.update(
            { id: task.id, status: task.status, version: task.version, update_time: task.update_time },
            { status: "failed", error: ROBOT_TIMEOUT_ERROR, finished_time: now, version: (task.version || 1) + 1 },
        );
    }
}

export async function findTasks(filter: {
    order_id?: string;
    account_id?: string;
    status?: string;
}): Promise<RobotTaskEntity[]> {
    const where: any = {};
    if (filter.order_id) where.order_id = filter.order_id;
    if (filter.account_id) where.account_id = filter.account_id;
    if (filter.status && filter.status !== "all") where.status = filter.status;
    await expireStaleTasks({ order_id: filter.order_id, account_id: filter.account_id });
    const rows = await repo.find(where, { limit: 500 });
    return rows.sort((a, b) => b.create_time - a.create_time);
}

export async function findOne(id: string): Promise<RobotTaskEntity | null> {
    return (await repo.findOne({ id })) as RobotTaskEntity | null;
}

export async function dispatch(orderId: string, accountId: string): Promise<RobotTaskEntity> {
    return dispatchAttempt(orderId, accountId);
}

const dispatchingAccounts = new Set<string>();

async function dispatchAttempt(orderId: string, accountId: string, retryId?: string): Promise<RobotTaskEntity> {
    if (dispatchingAccounts.has(accountId)) throw new Error("正在派发该账号的机器人任务");
    dispatchingAccounts.add(accountId);
    try {
        return await createAttempt(orderId, accountId, retryId);
    } finally {
        dispatchingAccounts.delete(accountId);
    }
}

async function createAttempt(orderId: string, accountId: string, retryId?: string): Promise<RobotTaskEntity> {
    await accountService.assertAllocatable(orderId);
    const account = await accountService.findOne(accountId);
    if (!account) throw new Error("账号不存在");
    if (account.order_id !== orderId) throw new Error("账号不属于该订单");
    if (account.archived || account.delete_time) throw new Error("账号已归档或删除");
    if (!account.email) throw new Error("账号尚未填写邮箱，无法派发注册任务");
    if (!account.password) throw new Error("账号尚未填写密码，无法派发注册任务");
    if (!account.customer_ids?.length) throw new Error("账号下没有客户，无需注册填表");

    await expireStaleTasks({ account_id: accountId });
    const existing = await repo.find({ account_id: accountId }, { limit: 50 });
    const latest = existing[0];
    if (retryId && latest?.id !== retryId) throw new Error("该账号已有更新的机器人任务");
    if (!retryId && latest?.error === ROBOT_TIMEOUT_ERROR) throw new Error(ROBOT_TIMEOUT_ERROR);
    const active = existing.find((t) => !ROBOT_TASK_FINAL.includes(t.status));
    if (active) throw new Error(`该账号已有进行中的任务（${active.status}），请等待完成或先重试`);

    const payload = await accountService.buildFillPlan(account);
    const names = payload.applicants.map((a) => a.name).filter(Boolean);
    await accountService.grantMailbox(account, names.join("、") || account.label);
    const now = Date.now();
    const row: RobotTaskEntity = {
        id: nanoid(10),
        create_time: now,
        update_time: null,
        delete_time: null,
        order_id: orderId,
        account_id: accountId,
        kind: "register_and_fill",
        status: "pending",
        payload,
        external_task_id: null,
        results: [],
        error: null,
        attempts: retryId ? (latest?.attempts || 0) : 0,
        dispatched_time: null,
        finished_time: null,
        version: 1,
    };
    await repo.insert(row);
    await accountService.markAccountResult(accountId, { error: null, task_id: row.id });

    await repo.update({ id: row.id }, { status: "dispatched", dispatched_time: Date.now(), attempts: row.attempts + 1 });
    return (await findOne(row.id))!;
}

export async function applyCallback(input: {
    id: string;
    status: RobotTaskEntity["status"];
    external_task_id?: string | null;
    results?: RobotApplicationResult[];
    error?: string | null;
    account?: {
        email?: string;
        password?: string;
        fv_numbers?: Record<string, string>;
        tls_links?: string[];
    };
}): Promise<{ task: RobotTaskEntity; applied: boolean }> {
    const task = await findOne(input.id);
    if (!task) throw new Error("任务不存在");

    if (ROBOT_TASK_FINAL.includes(task.status)) {
        return { task, applied: false };
    }

    const patch: any = { version: (task.version || 1) + 1 };
    if (input.external_task_id !== undefined && input.external_task_id !== null) {
        patch.external_task_id = input.external_task_id;
    }
    if (input.error !== undefined) patch.error = input.error;

    if (input.status === "running" || input.status === "dispatched" || input.status === "pending") {
        patch.status = input.status;
        await repo.update({ id: task.id }, patch);
        return { task: (await findOne(task.id))!, applied: true };
    }

    const succeeded = input.status === "succeeded";
    patch.status = input.status;
    patch.finished_time = Date.now();
    patch.results = input.results || [];

    if (succeeded) {
        const acctPatch: Parameters<typeof accountService.markAccountResult>[1] = {
            error: null,
            registered_time: Date.now(),
        };
        if (input.account?.email) acctPatch.email = input.account.email;
        if (input.account?.password) acctPatch.password = input.account.password;

        const fvNumbers: Record<string, string> = { ...(input.account?.fv_numbers || {}) };
        const tlsLinks: string[] = [...(input.account?.tls_links || [])];
        for (const r of input.results || []) {
            if (!r?.success) continue;
            const fv = String(r.fv_number || "").trim();
            if (fv && r.customer_id) fvNumbers[r.customer_id] = fv;
            const tls = String(r.tls_link || "").trim();
            if (tls) tlsLinks.push(tls);
            const ref = String(r.external_ref || "").trim();
            if (ref) {
                if (/^https?:\/\//i.test(ref)) tlsLinks.push(ref);
                else if (r.customer_id && !fvNumbers[r.customer_id]) fvNumbers[r.customer_id] = ref;
            }
        }
        if (Object.keys(fvNumbers).length > 0) acctPatch.fv_numbers = fvNumbers;
        if (tlsLinks.length > 0) acctPatch.tls_links = tlsLinks;

        await accountService.markAccountResult(task.account_id, acctPatch);
    } else {
        await accountService.markAccountResult(task.account_id, {
            error: input.error || "注册或填表失败",
        });
    }


    await repo.update({ id: task.id }, patch);
    return { task: (await findOne(task.id))!, applied: true };
}

export async function retry(id: string): Promise<RobotTaskEntity> {
    const original = await findOne(id);
    if (!original) throw new Error("任务不存在");
    await expireStaleTasks({ account_id: original.account_id });
    const task = await findOne(id);
    if (task?.status !== "failed") throw new Error("只有失败或超时的任务可以重试");
    return dispatchAttempt(task.order_id, task.account_id, task.id);
}

export async function hasUnfinished(orderId: string): Promise<boolean> {
    await expireStaleTasks({ order_id: orderId });
    const rows = await repo.find({ order_id: orderId, status: { $in: ["pending", "dispatched", "running"] } }, { limit: 1 });
    return rows.length > 0;
}

export async function allSucceeded(orderId: string): Promise<{ ok: boolean; failed: number; total: number }> {
    const rows = await repo.find({ order_id: orderId }, { limit: 500 });
    const failed = rows.filter((t) => t.status === "failed").length;
    const ok = rows.length > 0 && failed === 0 && rows.every((t) => t.status === "succeeded");
    return { ok, failed, total: rows.length };
}
