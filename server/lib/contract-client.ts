import { getIntegration } from "./integration-settings";
import * as contractSvc from "../modules/contract/contract.service";

export interface ContractSheet {
    id: string;
    title: string;
    url: string;
}

interface QuickPayload {
    title: string;
    content: string;
    /** 截止时间（毫秒时间戳） */
    deadline: number;
    external_names: string[];
    internal_ids: string[];
    external_min: number;
    internal_min: number;
}

export function internalSigners(): string[] {
    const p = getIntegration("contract");
    return p.signers
        ? p.signers
              .split(/[,，\s]+/)
              .map((s) => s.trim())
              .filter(Boolean)
        : [];
}

/** 确认单模块已内置于本系统，无需外部 API Key 即始终就绪 */
export function isContractConfigured(): boolean {
    return true;
}

export async function listContractTitles(): Promise<Set<string>> {
    return contractSvc.listAllContractTitles();
}

export async function createContractSheet(payload: QuickPayload): Promise<ContractSheet> {
    const created = await contractSvc.createContract({
        title: payload.title,
        content: payload.content,
        deadline: payload.deadline,
        external_names: payload.external_names,
        internal_ids: payload.internal_ids,
        external_min: payload.external_min,
        internal_min: payload.internal_min,
    });
    return { id: created.id, title: created.title, url: created.url };
}

export interface ContractStatus {
    status: string;
    signed: number;
    signer_total: number;
}

export async function fetchContractStatus(id: string): Promise<ContractStatus | null> {
    if (!id) return null;
    const full = await contractSvc.getContract(id);
    if (!full) return null;
    const signed = full.signers.filter((s) => s.result === "ok").length;
    return {
        status: full.status || "pending",
        signed,
        signer_total: full.signers.length,
    };
}

export interface ContractSigner {
    name: string;
    signer_type: "internal" | "external";
    result: string;
    reason: string;
    signed_at: number;
}

export async function deleteContractSheet(id: string): Promise<void> {
    if (!id) return;
    await contractSvc.deleteContract(id, true);
}

export async function fetchContractSigners(id: string): Promise<ContractSigner[]> {
    if (!id) return [];
    const list = await contractSvc.getSigners(id);
    return list.map((s) => ({
        name: s.name,
        signer_type: s.signer_type,
        result: s.result,
        reason: s.reason,
        signed_at: s.signed_at,
    }));
}

export async function isCustomerSigned(id: string): Promise<{ signed: boolean; signedAt: number }> {
    const signers = await fetchContractSigners(id);
    const me = signers.find((s) => s.signer_type === "external" && s.result === "ok");
    return { signed: !!me, signedAt: me?.signed_at || 0 };
}
