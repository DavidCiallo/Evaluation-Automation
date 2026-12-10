import { nanoid } from "nanoid";
import Repository from "../../lib/repository";
import type {
    ContractEntity,
    ContractEntryView,
    ContractListItem,
    ContractMemberEntity,
    ContractSheetStatus,
    ContractSignerEntity,
} from "../../../shared/modules/contract/contract.entity";
import type { ConfirmationEntity } from "../../../shared/modules/confirmation/confirmation.entity";

const contractRepo: Repository<ContractEntity> = Repository.instance("Contract");
const signerRepo: Repository<ContractSignerEntity> = Repository.instance("ContractSigner");
const memberRepo: Repository<ContractMemberEntity> = Repository.instance("ContractMember");
const confirmationRepo: Repository<ConfirmationEntity> = Repository.instance("Confirmation");

const PAGE_SIZE = 10;

export function buildSignUrl(id: string): string {
    const base = String(process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
    return `${base}/sign?id=${id}`;
}

async function latestInChain(start: ContractEntity): Promise<ContractEntity> {
    const seen = new Set<string>();
    let cur: ContractEntity = start;
    while (cur) {
        if (seen.has(cur.id)) return cur;
        seen.add(cur.id);
        const next = await contractRepo.findOne({ previous_id: cur.id });
        if (!next) return cur;
        cur = next;
    }
    return start;
}

export async function getSigners(contractId: string): Promise<ContractSignerEntity[]> {
    return signerRepo.find({ contract_id: contractId }, { limit: 100 });
}

export async function getContract(id: string): Promise<(ContractEntity & { signers: ContractSignerEntity[] }) | null> {
    const c = await contractRepo.findOne({ id });
    if (!c) return null;
    const signers = await getSigners(id);
    return { ...c, signers };
}

export async function createContract(input: {
    creator?: string;
    title: string;
    content: string;
    deadline: number;
    previous_id?: string;
    external_names: string[];
    internal_ids?: string[];
    external_min?: number;
    internal_min?: number;
}): Promise<{ id: string; url: string; title: string }> {
    const title = String(input.title || "").trim();
    const content = String(input.content || "").trim();
    if (!title || !content) throw "标题和正文不能为空";

    const deadline = Number(input.deadline || 0);
    if (!Number.isFinite(deadline) || deadline <= 0) throw "必须指定截止时间";

    let previousId = "";
    if (input.previous_id) {
        const prev = await contractRepo.findOne({ id: String(input.previous_id) });
        if (!prev) throw "前继确认单不存在";
        previousId = prev.id;
    }

    const signers: Array<{ name: string; signer_type: "internal" | "external" }> = [];
    const seen = new Set<string>();
    let internalCount = 0;
    let externalCount = 0;

    for (const mid of input.internal_ids || []) {
        const key = String(mid || "").trim();
        if (!key) continue;
        const member = (await memberRepo.findOne({ id: key })) || (await memberRepo.findOne({ name: key }));
        const name = member?.name || key;
        if (seen.has(name)) throw "签署人不能重复";
        seen.add(name);
        internalCount++;
        signers.push({ name, signer_type: "internal" });
    }

    for (const rawName of input.external_names || []) {
        const name = String(rawName || "").trim();
        if (!name) throw "外部签署人姓名不能为空";
        if (seen.has(name)) throw "签署人不能重复";
        seen.add(name);
        externalCount++;
        signers.push({ name, signer_type: "external" });
    }

    if (signers.length === 0) throw "至少需要一位签署人";

    const externalMin = input.external_min !== undefined ? Math.max(0, Number(input.external_min) || 0) : 1;
    const internalMin = input.internal_min !== undefined ? Math.max(0, Number(input.internal_min) || 0) : 0;
    if (internalMin > internalCount) throw "内部签署人最少人数不能超过内部签署人数量";
    if (externalMin > externalCount) throw "外部签署人最少人数不能超过外部签署人数量";

    const id = nanoid(8);
    const now = Date.now();
    await contractRepo.insert({
        id,
        title,
        content,
        status: "pending",
        creator: String(input.creator || ""),
        previous_id: previousId,
        deadline,
        external_min: externalMin,
        internal_min: internalMin,
        void_reason: "",
        create_time: now,
        update_time: now,
        delete_time: null,
    });

    for (const s of signers) {
        await signerRepo.insert({
            id: nanoid(8),
            contract_id: id,
            name: s.name,
            signer_type: s.signer_type,
            result: "",
            reason: "",
            signed_at: 0,
            create_time: now,
            update_time: now,
            delete_time: null,
        });
    }

    return { id, title, url: buildSignUrl(id) };
}

async function recomputeStatus(contract: ContractEntity): Promise<ContractSheetStatus> {
    if (contract.status !== "pending") return contract.status;
    const signers = await getSigners(contract.id);
    let externalOK = 0;
    let internalOK = 0;
    for (const s of signers) {
        if (s.result !== "ok") continue;
        if (s.signer_type === "internal") internalOK++;
        else externalOK++;
    }
    if (internalOK >= (contract.internal_min || 0) && externalOK >= (contract.external_min || 0)) {
        await contractRepo.update({ id: contract.id }, { status: "confirmed" });
        return "confirmed";
    }
    return "pending";
}

/** 客户签署后，立即联动更新绑定到本确认单的订单 Confirmation 记录，并触发自动化流转 */
async function syncLinkedConfirmationOnSign(contractId: string, signedAt: number): Promise<void> {
    const linked = await confirmationRepo.find({ token: contractId }, { limit: 20 });
    if (linked.length === 0) return;
    const { tryAutomationEvent } = await import("../job/event-bus");
    const triggeredOrders = new Set<string>();
    for (const c of linked) {
        if (c.status !== "pending") continue;
        await confirmationRepo.atomicPatch({ id: c.id }, (row) => {
            if (!row || row.status !== "pending") return null;
            return { status: "signed", signed_time: signedAt, version: (row.version || 1) + 1 };
        });
        if (c.order_id && !triggeredOrders.has(c.order_id)) {
            triggeredOrders.add(c.order_id);
            void tryAutomationEvent(c.order_id, "confirmation_received");
        }
    }
}

export async function signContract(input: {
    id: string;
    name: string;
    result: "ok" | "wrong";
    reason?: string;
    secret?: string;
}): Promise<{ status: ContractSheetStatus }> {
    const contract = await contractRepo.findOne({ id: input.id });
    if (!contract) throw "确认单不存在";
    if (contract.status !== "pending") throw "确认单已结束，无法签署";
    if (contract.deadline > 0 && Date.now() > contract.deadline) throw "确认单已过截止时间";

    const signers = await getSigners(input.id);
    const signer = signers.find((s) => s.name === input.name);
    if (!signer) throw "您不在此确认单的签署名单中";
    if (signer.result) throw "您已签署过，无法重复签署";

    if (signer.signer_type === "internal") {
        const member = await memberRepo.findOne({ name: input.name });
        if (!member || member.secret !== String(input.secret || "")) {
            throw "身份确认失败，密钥不正确";
        }
    }

    const now = Date.now();
    const reason = String(input.reason || "").trim();
    if (input.result === "wrong" && !reason) throw "提出异议时必须填写说明";

    await signerRepo.update({ id: signer.id }, { result: input.result, reason, signed_at: now });

    if (input.result === "wrong") {
        await contractRepo.update({ id: contract.id }, { status: "voided", void_reason: reason });
        return { status: "voided" };
    }

    const nextStatus = await recomputeStatus(contract);
    if (signer.signer_type === "external") {
        await syncLinkedConfirmationOnSign(contract.id, now);
    }
    return { status: nextStatus };
}

export async function getEntry(id: string): Promise<ContractEntryView> {
    const full = await getContract(id);
    if (!full) throw "确认单不存在";
    const latest = await latestInChain(full);
    const superseded = latest.id !== full.id;
    const expired = full.deadline > 0 && Date.now() > full.deadline;
    return {
        id: full.id,
        title: full.title,
        content: full.content,
        status: full.status,
        previous_id: full.previous_id || "",
        deadline: full.deadline,
        external_min: full.external_min,
        internal_min: full.internal_min,
        void_reason: full.void_reason || "",
        create_time: full.create_time,
        signers: full.signers,
        latest_id: latest.id,
        latest_title: latest.title,
        superseded,
        expired,
    };
}

export async function getDetail(id: string): Promise<ContractEntryView & { creator: string }> {
    const full = await getContract(id);
    if (!full) throw "确认单不存在";
    const entry = await getEntry(id);
    return { ...entry, creator: full.creator || "" };
}

export async function deleteContract(id: string, allowSigned = true): Promise<void> {
    const contract = await contractRepo.findOne({ id });
    if (!contract) throw "确认单不存在";
    const signers = await getSigners(id);
    if (!allowSigned) {
        if (signers.some((s) => s.signed_at > 0)) throw "已有签署记录的确认单不能删除";
        const succ = await contractRepo.findOne({ previous_id: id });
        if (succ) throw "存在后继确认单，不能删除";
    }
    await contractRepo.delete({ id });
    for (const s of signers) {
        await signerRepo.delete({ id: s.id });
    }
    const successors = await contractRepo.find({ previous_id: id });
    for (const next of successors) {
        await contractRepo.update({ id: next.id }, { previous_id: "" });
    }
}

export async function listContractsPage(opts: {
    page?: number;
    pageSize?: number;
    status?: string;
    search?: string;
}): Promise<{ list: ContractListItem[]; total: number }> {
    const page = Math.max(1, Number(opts.page || 1));
    const pageSize = Math.max(1, Math.min(100, Number(opts.pageSize || PAGE_SIZE)));
    const status = String(opts.status || "").trim();
    const needle = String(opts.search || "").trim().toLowerCase();

    const [allContracts, allSigners] = await Promise.all([
        contractRepo.find({}, { limit: 5000 }),
        signerRepo.find({}, { limit: 20000 }),
    ]);

    const signersByContract = new Map<string, ContractSignerEntity[]>();
    for (const s of allSigners) {
        const arr = signersByContract.get(s.contract_id) || [];
        arr.push(s);
        signersByContract.set(s.contract_id, arr);
    }

    const nextByPrev = new Map<string, ContractEntity>();
    for (const c of allContracts) {
        if (c.previous_id) nextByPrev.set(c.previous_id, c);
    }
    const resolveLatest = (c: ContractEntity): ContractEntity => {
        const seen = new Set<string>();
        let cur = c;
        while (nextByPrev.has(cur.id) && !seen.has(cur.id)) {
            seen.add(cur.id);
            cur = nextByPrev.get(cur.id)!;
        }
        return cur;
    };

    const filtered: ContractListItem[] = [];
    for (const c of allContracts) {
        const latest = resolveLatest(c);
        const superseded = latest.id !== c.id;
        if (status && status !== "all") {
            if (status === "expired") {
                if (!superseded) continue;
            } else if (superseded || c.status !== status) {
                continue;
            }
        }
        const signers = signersByContract.get(c.id) || [];
        if (needle) {
            const hay = [
                c.title,
                c.content,
                c.creator,
                latest.title,
                ...signers.map((s) => s.name),
            ]
                .join("\n")
                .toLowerCase();
            if (!hay.includes(needle)) continue;
        }
        let signed = 0;
        let wrong = 0;
        for (const s of signers) {
            if (s.result === "ok") signed++;
            else if (s.result === "wrong") wrong++;
        }
        filtered.push({
            id: c.id,
            title: c.title,
            status: c.status,
            superseded,
            latest_id: latest.id,
            latest_title: latest.title,
            signer_total: signers.length,
            signed,
            wrong,
            create_time: c.create_time,
            deadline: c.deadline,
        });
    }

    const total = filtered.length;
    const start = (page - 1) * pageSize;
    return { list: filtered.slice(start, start + pageSize), total };
}

export async function listAllContractTitles(): Promise<Set<string>> {
    const all = await contractRepo.find({}, { limit: 5000 });
    return new Set(all.map((c) => c.title).filter(Boolean));
}
