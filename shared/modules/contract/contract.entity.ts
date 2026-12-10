export type ContractSheetStatus = "pending" | "confirmed" | "voided";
export type ContractSignerType = "internal" | "external";
export type ContractSignerResult = "" | "ok" | "wrong";

export interface ContractEntity {
    id: string;
    title: string;
    content: string;
    status: ContractSheetStatus;
    creator: string;
    previous_id: string;
    deadline: number;
    external_min: number;
    internal_min: number;
    void_reason: string;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface ContractSignerEntity {
    id: string;
    contract_id: string;
    name: string;
    signer_type: ContractSignerType;
    result: ContractSignerResult;
    reason: string;
    signed_at: number;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface ContractMemberEntity {
    id: string;
    name: string;
    secret: string;
    create_time: number;
    update_time: number | null;
    delete_time: number | null;
}

export interface ContractListItem {
    id: string;
    title: string;
    status: ContractSheetStatus;
    superseded: boolean;
    latest_id: string;
    latest_title: string;
    signer_total: number;
    signed: number;
    wrong: number;
    create_time: number;
    deadline: number;
}

export interface ContractEntryView {
    id: string;
    title: string;
    content: string;
    status: ContractSheetStatus;
    previous_id: string;
    deadline: number;
    external_min: number;
    internal_min: number;
    void_reason: string;
    create_time: number;
    signers: ContractSignerEntity[];
    latest_id: string;
    latest_title: string;
    superseded: boolean;
    expired: boolean;
}
