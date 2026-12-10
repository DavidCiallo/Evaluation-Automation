import { contractRoutes } from "../../../shared/modules/contract/contract.router";
import { getIdentifyByVerify } from "../auth/auth.service";
import * as svc from "./contract.service";

async function list(req: any) {
    return svc.listContractsPage({
        page: Number(req?.page || 1),
        status: req?.status,
        search: req?.search,
    });
}

async function query(req: any) {
    return svc.listContractsPage({
        page: Number(req?.page || 1),
        status: req?.status,
        search: req?.search,
    });
}

async function detail(req: any) {
    if (!req?.id) throw "id is required";
    return svc.getDetail(String(req.id));
}

async function create(req: any) {
    const creator = req?.auth ? getIdentifyByVerify(req.auth) || "" : "";
    return svc.createContract({
        creator,
        title: String(req?.title || ""),
        content: String(req?.content || ""),
        deadline: Number(req?.deadline || 0),
        previous_id: req?.previous_id ? String(req.previous_id) : "",
        external_names: Array.isArray(req?.external_names) ? req.external_names.map(String) : [],
        internal_ids: Array.isArray(req?.internal_ids) ? req.internal_ids.map(String) : [],
        external_min: req?.external_min !== undefined ? Number(req.external_min) : 1,
        internal_min: req?.internal_min !== undefined ? Number(req.internal_min) : 0,
    });
}

async function quick(req: any) {
    return create(req);
}

async function del(req: any) {
    if (!req?.id) throw "id is required";
    await svc.deleteContract(String(req.id), true);
    return {};
}

async function signers(req: any) {
    if (!req?.id) throw "id is required";
    const full = await svc.getContract(String(req.id));
    if (!full) throw "确认单不存在";
    return { list: full.signers };
}

async function entry(req: any) {
    if (!req?.id) throw "参数错误";
    return svc.getEntry(String(req.id));
}

async function sign(req: any) {
    if (!req?.id || !req?.name) throw "参数错误";
    const result = String(req?.result || "");
    if (result !== "ok" && result !== "wrong") throw "参数错误";
    return svc.signContract({
        id: String(req.id),
        name: String(req.name),
        result,
        reason: req?.reason ? String(req.reason) : "",
        secret: req?.secret ? String(req.secret) : "",
    });
}

export const contractMount = {
    routes: contractRoutes,
    handlers: { list, query, detail, create, quick, del, signers, entry, sign },
};
