import { useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Badge } from "../../components/ui/badge";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog";
import { orderApi } from "@/client/api/instance";
import { getAuth } from "@/client/methods/auth";
import { toast } from "@/client/components/ui/sonner";
import {
    CheckCircle2,
    Clock,
    CircleDashed,
    FileText,
    Upload,
    Eye,
    Plus,
    Trash2,
    Sparkles,
    FolderCheck,
    FolderUp,
    AlertTriangle,
    Check,
    X,
} from "lucide-react";
import {
    STANDARD_PLUGIN_ID,
    MATERIAL_CATEGORIES,
    buildDefaultMaterialItems,
    type MaterialClassificationMethod,
    type MaterialReviewStatus,
    type OrderCustomerInfo,
    type OrderMaterialItem,
    type OrderMaterialStatus,
    type StandardPluginData,
} from "../../../shared/modules/order/plugins/standard.manifest";

const IGNORED_FILE_RE = /^(\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*|\._.*)$/i;

// 缓存本机刚上传文件的 Blob URL（按服务端 file_url 索引），本机预览 0ms 秒开，他人访问自动回退远程 URL
const localPreviewCache = new Map<string, string>();

function cacheLocalPreview(remoteUrl: string, file: File) {
    if (!remoteUrl || !file) return;
    const prev = localPreviewCache.get(remoteUrl);
    if (prev) URL.revokeObjectURL(prev);
    localPreviewCache.set(remoteUrl, URL.createObjectURL(file));
}

function resolvePreviewUrl(remoteUrl: string): string {
    return localPreviewCache.get(remoteUrl) || remoteUrl;
}

function isIgnoredFile(name: string): boolean {
    return !name || IGNORED_FILE_RE.test(name);
}

async function readEntryFiles(entry: any): Promise<File[]> {
    if (!entry) return [];
    if (entry.isFile) {
        return new Promise<File[]>((resolve) => {
            entry.file(
                (file: File) => resolve(isIgnoredFile(file.name) ? [] : [file]),
                () => resolve([]),
            );
        });
    }
    if (entry.isDirectory) {
        const reader = entry.createReader();
        const allEntries: any[] = [];
        await new Promise<void>((resolve) => {
            const readBatch = () => {
                reader.readEntries(
                    (batch: any[]) => {
                        if (!batch || batch.length === 0) {
                            resolve();
                        } else {
                            allEntries.push(...batch);
                            readBatch();
                        }
                    },
                    () => resolve(),
                );
            };
            readBatch();
        });
        const nested = await Promise.all(allEntries.map((child) => readEntryFiles(child)));
        return nested.flat();
    }
    return [];
}

async function extractFilesFromDataTransfer(dt: DataTransfer): Promise<File[]> {
    const items = dt.items ? Array.from(dt.items) : [];
    const entries = items
        .map((it) => (typeof (it as any).webkitGetAsEntry === "function" ? (it as any).webkitGetAsEntry() : null))
        .filter(Boolean);
    if (entries.length > 0) {
        const lists = await Promise.all(entries.map((entry) => readEntryFiles(entry)));
        return lists.flat();
    }
    return Array.from(dt.files || []).filter((f) => !isIgnoredFile(f.name));
}

const REVIEW_STATUS_META: Record<MaterialReviewStatus, { label: string; cls: string }> = {
    pending_review: { label: "待审", cls: "border-amber-200 bg-amber-50 text-amber-700" },
    approved: { label: "已审", cls: "border-emerald-200 bg-emerald-50 text-emerald-700" },
    rejected: { label: "驳回", cls: "border-red-200 bg-red-50 text-red-700" },
};

const CRITICAL_WARNING_RE =
    /非本人|姓名不符|护照号|身份证|签证中心|领区|目的地|国家不符|机票|行程|酒店|保险|已过期|过期|有效期不足|时间不符|日期不符/;

function formatReviewWarning(raw: string): { text: string; critical: boolean } {
    const cleaned = raw.trim().replace(/^非签证材料[（(](.+)[）)]$/, "$1");
    return { text: cleaned, critical: CRITICAL_WARNING_RE.test(cleaned) };
}

function formatDateTime(ts: number): string {
    const d = new Date(ts);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const CLASSIFIED_BY_META: Partial<Record<MaterialClassificationMethod, { label: string; cls: string }>> = {
    vision: { label: "AI 视觉", cls: "border-violet-200 bg-violet-50 text-violet-700" },
    pdf_llm: { label: "AI PDF", cls: "border-sky-200 bg-sky-50 text-sky-700" },
    pdf_rule: { label: "规则识别", cls: "border-zinc-200 bg-zinc-50 text-zinc-600" },
    filename: { label: "规则识别", cls: "border-zinc-200 bg-zinc-50 text-zinc-600" },
};

const STATUS_META: Record<
    OrderMaterialStatus,
    { label: string; next: OrderMaterialStatus; cls: string; Icon: typeof CircleDashed }
> = {
    pending: {
        label: "待收集",
        next: "preparing",
        cls: "bg-zinc-100 text-zinc-700 border-zinc-200 hover:bg-zinc-200",
        Icon: CircleDashed,
    },
    preparing: {
        label: "制作中",
        next: "ready",
        cls: "bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100",
        Icon: Clock,
    },
    ready: {
        label: "已就绪",
        next: "pending",
        cls: "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100",
        Icon: CheckCircle2,
    },
};

export function MaterialsCard({
    order,
    customers,
    reload,
}: {
    order: any;
    customers: OrderCustomerInfo[];
    reload: () => Promise<void> | void;
}) {
    const auth = getAuth();
    const std = ((order?.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData) || {};
    const matMap: Record<string, OrderMaterialItem[]> = std.materials_by_customer || {};

    const [saving, setSaving] = useState(false);
    const [packing, setPacking] = useState(false);
    const [auditProgress, setAuditProgress] = useState<{ cid: string; done: number; total: number } | null>(null);
    const [newItemText, setNewItemText] = useState<Record<string, string>>({});
    const [uploadingId, setUploadingId] = useState<string | null>(null);
    const [bulkProgress, setBulkProgress] = useState<{
        cid: string;
        uploaded: number;
        classified: number;
        total: number;
        activeFiles: Array<{ name: string; phase: "uploading" | "classifying" }>;
    } | null>(null);
    const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
    const [clearConfirm, setClearConfirm] = useState<{ cid: string; name: string; count: number } | null>(null);

    const saveMap = async (nextMap: Record<string, OrderMaterialItem[]>) => {
        setSaving(true);
        try {
            await orderApi.pluginAction({
                id: order.id,
                plugin_id: STANDARD_PLUGIN_ID,
                action: "save-materials",
                payload: { materials_by_customer: nextMap },
                auth,
            });
            await reload();
        } catch (e: any) {
            toast.error(`保存材料清单失败: ${e?.message || "未知错误"}`);
        } finally {
            setSaving(false);
        }
    };

    const initAll = async () => {
        const next = { ...matMap };
        for (const c of customers) {
            if (!next[c.id] || next[c.id].length === 0) {
                next[c.id] = buildDefaultMaterialItems(c.visa_type, c.destination || undefined);
            }
        }
        await saveMap(next);
        toast.success("已按签证类型初始化材料清单");
    };

    const cycleStatus = async (cid: string, itemId: string) => {
        const items = matMap[cid] || [];
        const now = Date.now();
        const nextItems = items.map((it) => {
            if (it.id !== itemId) return it;
            const nextStatus = STATUS_META[it.status].next;
            return {
                ...it,
                status: nextStatus,
                ...(nextStatus === "ready" && it.file_url
                    ? { review_status: "approved" as MaterialReviewStatus, reviewed_at: now }
                    : {}),
                updated_at: now,
            };
        });
        await saveMap({ ...matMap, [cid]: nextItems });
    };

    const addItem = async (cid: string) => {
        const name = String(newItemText[cid] || "").trim();
        if (!name) return;
        const items = matMap[cid] || [];
        const nextItems: OrderMaterialItem[] = [
            ...items,
            {
                id: `mat_${cid}_${Date.now().toString(36)}`,
                name,
                status: "pending",
                updated_at: Date.now(),
            },
        ];
        setNewItemText((prev) => ({ ...prev, [cid]: "" }));
        await saveMap({ ...matMap, [cid]: nextItems });
    };

    const removeItem = async (cid: string, itemId: string) => {
        const items = matMap[cid] || [];
        await saveMap({ ...matMap, [cid]: items.filter((it) => it.id !== itemId) });
    };

    const markAllReady = async (cid: string) => {
        const items = matMap[cid] || [];
        if (items.length === 0) return;
        if (items.some((item) => item.needs_replacement)) {
            toast.error("请先替换与当前递签国不符的材料");
            return;
        }
        if (items.some((item) => item.review_warning && item.review_status !== "approved")) {
            toast.error("存在质检异常项，请先逐份复审确认");
            return;
        }
        const now = Date.now();
        const nextItems = items.map((it) => ({
            ...it,
            status: "ready" as OrderMaterialStatus,
            ...(it.file_url && it.review_status !== "approved"
                ? { review_status: "approved" as MaterialReviewStatus, reviewed_at: now }
                : {}),
            updated_at: now,
        }));
        await saveMap({ ...matMap, [cid]: nextItems });
        toast.success("已将该客户全部材料标为就绪");
    };

    const recategorizeItem = async (cid: string, itemId: string, nextCategory: string) => {
        const items = matMap[cid] || [];
        const nextItems = items.map((it) =>
            it.id === itemId
                ? {
                      ...it,
                      name: nextCategory,
                      classified_by: "manual" as MaterialClassificationMethod,
                      updated_at: Date.now(),
                  }
                : it,
        );
        await saveMap({ ...matMap, [cid]: nextItems });
    };

    const reviewItem = async (cid: string, itemId: string, decision: "approved" | "rejected") => {
        const items = matMap[cid] || [];
        const now = Date.now();
        const nextItems = items.map((it) =>
            it.id === itemId
                ? {
                      ...it,
                      review_status: decision as MaterialReviewStatus,
                      reviewed_at: now,
                      status: (decision === "approved" ? "ready" : "preparing") as OrderMaterialStatus,
                      ...(decision === "approved" ? { review_warning: null } : {}),
                      updated_at: now,
                  }
                : it,
        );
        await saveMap({ ...matMap, [cid]: nextItems });
        toast.success(decision === "approved" ? "已通过" : "已驳回");
    };

    const approveAllSafe = async (cid: string) => {
        const items = matMap[cid] || [];
        const now = Date.now();
        let count = 0;
        const nextItems = items.map((it) => {
            if (it.file_url && it.review_status !== "approved" && !it.review_warning) {
                count += 1;
                return {
                    ...it,
                    review_status: "approved" as MaterialReviewStatus,
                    reviewed_at: now,
                    status: "ready" as OrderMaterialStatus,
                    updated_at: now,
                };
            }
            return it;
        });
        if (count === 0) {
            toast.info("无可一键通过项（异常项需逐份确认）");
            return;
        }
        await saveMap({ ...matMap, [cid]: nextItems });
        toast.success(`已通过 ${count} 份`);
    };

    const recheckCustomerMaterials = async (cid: string) => {
        const items = matMap[cid] || [];
        const withFiles = items.filter((it) => it.file_url);
        if (withFiles.length === 0) return;
        const total = withFiles.length;
        let doneCount = 0;
        let warnCount = 0;
        setAuditProgress({ cid, done: 0, total });

        const workingItems: OrderMaterialItem[] = [...items];
        let saveChain = Promise.resolve();
        const enqueueSave = () => {
            const snapshot = [...workingItems];
            saveChain = saveChain.then(async () => {
                try {
                    await orderApi.pluginAction({
                        id: order.id,
                        plugin_id: STANDARD_PLUGIN_ID,
                        action: "save-materials",
                        payload: { materials_by_customer: { ...matMap, [cid]: snapshot } },
                        auth,
                    });
                    await reload();
                } catch {
                    // final save below
                }
            });
            return saveChain;
        };

        try {
            let cursor = 0;
            const concurrency = Math.min(3, total);
            await Promise.all(
                Array.from({ length: concurrency }, async () => {
                    while (cursor < total) {
                        const target = withFiles[cursor++];
                        try {
                            const clsRes: any = await orderApi.pluginAction({
                                id: order.id,
                                plugin_id: STANDARD_PLUGIN_ID,
                                action: "classify-materials",
                                payload: {
                                    customer_id: cid,
                                    files: [{ filename: target.file_name || target.name, url: target.file_url }],
                                },
                                auth,
                            });
                            const r = clsRes?.data?.result?.items?.[0];
                            if (r) {
                                const w = r.review_warning || null;
                                if (w) warnCount += 1;
                                const idx = workingItems.findIndex((x) => x.id === target.id);
                                if (idx >= 0) {
                                    const cur = workingItems[idx];
                                    workingItems[idx] = {
                                        ...cur,
                                        ...(cur.classified_by !== "manual" && !cur.scope && r.category ? { name: r.category } : {}),
                                        ...(cur.classified_by !== "manual" && r.method ? { classified_by: r.method } : {}),
                                        review_warning: w,
                                        ...(w && cur.review_status === "approved"
                                            ? { review_status: "pending_review" as MaterialReviewStatus, status: "preparing" as OrderMaterialStatus }
                                            : {}),
                                        updated_at: Date.now(),
                                    };
                                }
                                void enqueueSave();
                            }
                        } catch {
                            // single file failure does not block others
                        } finally {
                            doneCount += 1;
                            setAuditProgress({ cid, done: doneCount, total });
                        }
                    }
                }),
            );
            await saveChain;
            await saveMap({ ...matMap, [cid]: workingItems });
            toast.success(warnCount > 0 ? `AI 核验完成，发现 ${warnCount} 份异常` : "AI 核验完成，未发现异常");
        } catch (e: any) {
            toast.error(`AI 核验失败: ${e?.message || "未知错误"}`);
        } finally {
            setAuditProgress(null);
        }
    };

    const clearUploadedMaterials = async (cid: string) => {
        const items = matMap[cid] || [];
        const uploadedCount = items.filter((it) => Boolean(it.file_url)).length;
        if (uploadedCount === 0) {
            setClearConfirm(null);
            return;
        }
        const now = Date.now();
        const nextItems: OrderMaterialItem[] = [];
        for (const it of items) {
            if (it.file_url) {
                const cached = localPreviewCache.get(it.file_url);
                if (cached) {
                    URL.revokeObjectURL(cached);
                    localPreviewCache.delete(it.file_url);
                }
            }
            // 由批量上传自动生成、非清单项（无 scope 且有 classified_by）：直接移除该行
            if (!it.scope && it.classified_by && it.file_url) {
                continue;
            }
            // 清单项（初始化清单或手动添加的条目）：保留条目本身，仅移除上传文件与复审状态
            if (it.file_url) {
                const { file_url: _u, file_name: _n, classified_by: _cb, review_status: _rs, review_warning: _rw, reviewed_at: _ra, ...rest } = it;
                nextItems.push({
                    ...rest,
                    status: "pending",
                    updated_at: now,
                });
            } else {
                nextItems.push(it);
            }
        }
        setClearConfirm(null);
        await saveMap({ ...matMap, [cid]: nextItems });
        toast.success(`已清空 ${uploadedCount} 份上传材料`);
    };

    const handleUpload = async (cid: string, itemId: string, file: File) => {
        setUploadingId(itemId);
        try {
            const base64 = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => {
                    const res = String(reader.result || "");
                    resolve(res.includes(",") ? res.split(",")[1] : res);
                };
                reader.onerror = () => reject(new Error("读取文件失败"));
                reader.readAsDataURL(file);
            });
            const resp = await fetch("/api/survey/upload", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ filename: file.name, data: base64 }),
            });
            const json = await resp.json();
            if (!json?.success || !json?.data?.url) {
                throw new Error(json?.message || "上传失败");
            }
            const uploaded = json.data as { url: string; filename: string };
            cacheLocalPreview(uploaded.url, file);
            // 同步触发 AI 内容质检
            let reviewWarning: string | null = null;
            try {
                const clsRes: any = await orderApi.pluginAction({
                    id: order.id,
                    plugin_id: STANDARD_PLUGIN_ID,
                    action: "classify-materials",
                    payload: { customer_id: cid, files: [{ filename: file.name, url: uploaded.url }] },
                    auth,
                });
                const first = clsRes?.data?.result?.items?.[0];
                if (first?.review_warning) reviewWarning = String(first.review_warning);
            } catch {
                // non-fatal
            }
            const items = matMap[cid] || [];
            const nextItems = items.map((it) =>
                it.id === itemId
                    ? {
                          ...it,
                          file_url: uploaded.url,
                          file_name: file.name,
                          status: "preparing" as OrderMaterialStatus,
                          review_status: "pending_review" as MaterialReviewStatus,
                          review_warning: reviewWarning,
                          updated_at: Date.now(),
                      }
                    : it,
            );
            await saveMap({ ...matMap, [cid]: nextItems });
            if (reviewWarning) {
                toast.warning(`已上传 ${file.name}，AI 质检发现异常：${reviewWarning}`);
            } else {
                toast.success(`已上传 ${file.name}（待人工复审）`);
            }
        } catch (e: any) {
            toast.error(`上传失败: ${e?.message || "未知错误"}`);
        } finally {
            setUploadingId(null);
        }
    };

    const handleBulkDrop = async (cid: string, fileList: FileList | File[]) => {
        const files = Array.from(fileList || []).filter((f) => !isIgnoredFile(f.name));
        if (files.length === 0) {
            toast.info("未检测到可上传的有效文件");
            return;
        }
        const total = files.length;
        let uploadedCount = 0;
        let classifiedCount = 0;
        let warningCount = 0;
        const extractedNotes: string[] = [];
        const activeMap = new Map<string, "uploading" | "classifying">();

        const syncProgress = () => {
            setBulkProgress({
                cid,
                uploaded: uploadedCount,
                classified: classifiedCount,
                total,
                activeFiles: [...activeMap.entries()].map(([name, phase]) => ({ name, phase })),
            });
        };
        syncProgress();

        // 维护本轮并发共享的工作副本 + 串行保存队列，确保每个文件识别完立刻落库并实时显示，不会互相覆盖
        const workingItems: OrderMaterialItem[] = [...(matMap[cid] || [])];
        let saveChain = Promise.resolve();
        const enqueueSave = () => {
            const snapshot = [...workingItems];
            saveChain = saveChain.then(async () => {
                try {
                    await orderApi.pluginAction({
                        id: order.id,
                        plugin_id: STANDARD_PLUGIN_ID,
                        action: "save-materials",
                        payload: { materials_by_customer: { ...matMap, [cid]: snapshot } },
                        auth,
                    });
                    await reload();
                } catch {
                    // 最终结束后还会统一兜底保存
                }
            });
            return saveChain;
        };

        const processOne = async (file: File) => {
            const key = `${file.name}_${Math.random().toString(36).slice(2, 5)}`;
            activeMap.set(file.name, "uploading");
            syncProgress();
            try {
                const base64 = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => {
                        const res = String(reader.result || "");
                        resolve(res.includes(",") ? res.split(",")[1] : res);
                    };
                    reader.onerror = () => reject(new Error("读取文件失败"));
                    reader.readAsDataURL(file);
                });
                const resp = await fetch("/api/survey/upload", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ filename: file.name, data: base64 }),
                });
                const json = await resp.json();
                if (!json?.success || !json?.data?.url) {
                    activeMap.delete(file.name);
                    syncProgress();
                    return;
                }
                const uploadedUrl = String(json.data.url);
                cacheLocalPreview(uploadedUrl, file);
                uploadedCount += 1;
                activeMap.set(file.name, "classifying");
                syncProgress();

                // 边上传边异步识别：单个文件传完立即触发识别与内容质检
                let item: {
                    filename: string;
                    url: string;
                    category: string;
                    method?: MaterialClassificationMethod;
                    review_warning?: string | null;
                    extracted?: any;
                } = { filename: file.name, url: uploadedUrl, category: "其他材料", method: "fallback" };

                try {
                    const clsRes: any = await orderApi.pluginAction({
                        id: order.id,
                        plugin_id: STANDARD_PLUGIN_ID,
                        action: "classify-materials",
                        payload: { customer_id: cid, files: [{ filename: file.name, url: uploadedUrl }] },
                        auth,
                    });
                    const first = clsRes?.data?.result?.items?.[0];
                    if (first) item = first;
                } catch {
                    // fallback to 其他材料
                }

                if (item.review_warning) warningCount += 1;
                if (item.extracted?.kind === "appointment") {
                    const summary = item.extracted.actual_place || item.extracted.city;
                    if (summary) extractedNotes.push(`已识别预约单：${summary}`);
                } else if (item.extracted?.kind === "passport" && item.extracted.passport_no) {
                    extractedNotes.push(`已识别护照号：${item.extracted.passport_no}`);
                }

                const hitIdx = workingItems.findIndex(
                    (it) =>
                        (it.name === item.category || it.name.includes(item.category) || item.category.includes(it.name)) &&
                        (!it.file_url || it.needs_replacement),
                );
                const nextStatus: OrderMaterialStatus = "preparing";
                if (hitIdx >= 0) {
                    workingItems[hitIdx] = {
                        ...workingItems[hitIdx],
                        file_url: item.url,
                        file_name: item.filename,
                        status: nextStatus,
                        review_status: "pending_review",
                        review_warning: item.review_warning || null,
                        ...(item.method ? { classified_by: item.method } : {}),
                        updated_at: Date.now(),
                    };
                } else {
                    workingItems.push({
                        id: `mat_${cid}_${Date.now().toString(36)}_${key.slice(-3)}`,
                        name: item.category,
                        status: nextStatus,
                        file_url: item.url,
                        file_name: item.filename,
                        review_status: "pending_review",
                        review_warning: item.review_warning || null,
                        ...(item.method ? { classified_by: item.method } : {}),
                        updated_at: Date.now(),
                    });
                }

                classifiedCount += 1;
                activeMap.delete(file.name);
                syncProgress();
                // 识别完一个立刻落库并刷新界面，实现「边上传边逐个出结果」
                void enqueueSave();
            } catch {
                activeMap.delete(file.name);
                syncProgress();
            }
        };

        try {
            let cursor = 0;
            const CONCURRENCY = Math.min(3, total);
            await Promise.all(
                Array.from({ length: CONCURRENCY }, async () => {
                    while (true) {
                        const idx = cursor++;
                        if (idx >= total) break;
                        await processOne(files[idx]);
                    }
                }),
            );
            await saveChain;
            if (classifiedCount === 0) {
                toast.error("没有文件上传成功");
                return;
            }
            if (warningCount > 0) {
                toast.warning(`已归档 ${classifiedCount} 份，${warningCount} 份异常`);
            } else {
                toast.success(
                    extractedNotes.length > 0
                        ? `已归档 ${classifiedCount} 份（${extractedNotes.join("；")}）`
                        : `已归档 ${classifiedCount} 份`,
                );
            }
        } catch (e: any) {
            toast.error(`批量识别失败: ${e?.message || "未知错误"}`);
        } finally {
            setBulkProgress(null);
        }
    };

    let totalItems = 0;
    let readyItems = 0;
    let pendingReviewItems = 0;
    let warningItems = 0;
    for (const c of customers) {
        const list = matMap[c.id] || [];
        totalItems += list.length;
        readyItems += list.filter(
            (it) =>
                it.status === "ready" &&
                !it.needs_replacement &&
                (!it.file_url || (it.review_status !== "pending_review" && it.review_status !== "rejected")),
        ).length;
        pendingReviewItems += list.filter((it) => it.file_url && it.review_status === "pending_review").length;
        warningItems += list.filter((it) => Boolean(it.review_warning)).length;
    }
    const packMaterials = async () => {
        setPacking(true);
        try {
            const res: any = await orderApi.pluginAction({
                id: order.id,
                plugin_id: STANDARD_PLUGIN_ID,
                action: "pack-materials",
                payload: {},
                auth,
            });
            if (res?.success === false) throw new Error(res.message || "打包失败");
            const info = res?.data?.result;
            await reload();
            if (info?.delivery_status === "pending") {
                toast.info("材料包已生成，等待 VisaGo 接收，系统将自动重试");
                return;
            }
            toast.success(
                info?.pushed_to_visago
                    ? `已打包 ${info.file_count} 份材料并自动推送至 VisaGo`
                    : `已打包 ${info?.file_count || 0} 份材料为 ZIP`,
            );
        } catch (e: any) {
            toast.error(`打包失败: ${e?.message || "未知错误"}`);
        } finally {
            setPacking(false);
        }
    };

    const delivery = std.materials_visago_delivery;
    useEffect(() => {
        if (delivery?.status !== "pending") return;
        let checking = false;
        const timer = setInterval(async () => {
            if (checking) return;
            checking = true;
            try { await reload(); } finally { checking = false; }
        }, 15_000);
        return () => clearInterval(timer);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [order.id, delivery?.status]);

    const retryDelivery = async () => {
        setPacking(true);
        try {
            const res: any = await orderApi.pluginAction({
                id: order.id,
                plugin_id: STANDARD_PLUGIN_ID,
                action: "retry-material-delivery",
                payload: {},
                auth,
            });
            if (res?.success === false) throw new Error(res.message || "重试推送失败");
            await reload();
            if (res?.data?.result?.delivery_status === "sent") toast.success("VisaGo 已确认收到材料包");
            else if (res?.data?.result?.delivery_status === "pending") toast.info("仍在等待 VisaGo 接收");
            else toast.info("当前没有可推送的材料包");
        } catch (error: any) {
            toast.error(error?.message || "重试推送失败");
        } finally {
            setPacking(false);
        }
    };

    const anyUninitialized = customers.some((c) => !(matMap[c.id]?.length > 0));
    const hasUploadedFiles = customers.some((c) => (matMap[c.id] || []).some((it) => !!it.file_url));

    return (
        <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-2 pb-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <FolderCheck className="text-primary size-4" />
                    <CardTitle className="text-base">材料准备</CardTitle>
                    {totalItems > 0 && (
                        <Badge variant="secondary" className="font-normal">
                            已就绪 {readyItems}/{totalItems}
                        </Badge>
                    )}
                    {warningItems > 0 && (
                        <Badge
                            variant="outline"
                            className="border-amber-300 bg-amber-50 font-normal text-amber-800"
                        >
                            <AlertTriangle className="mr-1 size-3 text-amber-500" />
                            异常 {warningItems}
                        </Badge>
                    )}
                    {pendingReviewItems > 0 && (
                        <Badge
                            variant="outline"
                            className="border-sky-200 bg-sky-50 font-normal text-sky-700"
                        >
                            待审 {pendingReviewItems}
                        </Badge>
                    )}
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {std.materials_zip_url && (
                        <a
                            href={std.materials_zip_url}
                            download={std.materials_zip_name || "材料包.zip"}
                            className="text-primary text-xs underline underline-offset-2"
                        >
                            下载材料包
                        </a>
                    )}
                    {hasUploadedFiles && (
                        <Button size="sm" variant="default" onClick={packMaterials} disabled={packing || saving}>
                            {packing ? "打包中..." : "打包并推送"}
                        </Button>
                    )}
                    {customers.length > 0 && anyUninitialized && (
                        <Button size="sm" variant="outline" onClick={initAll} disabled={saving}>
                            <Sparkles className="mr-1.5 size-3.5" />
                            初始化默认清单
                        </Button>
                    )}
                </div>
            </CardHeader>
            {((std.materials_ready_at && totalItems > 0 && readyItems === totalItems) || std.materials_zip_url) && (
                <div className="mx-4 mb-3 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-xs sm:mx-6">
                    {std.materials_ready_at && totalItems > 0 && readyItems === totalItems && (
                        <span className="text-muted-foreground">
                            材料齐备于 {formatDateTime(std.materials_ready_at)}
                        </span>
                    )}
                    {delivery?.status === "pending" ? (
                        <>
                            <span className="text-amber-700">{delivery.error || "等待 VisaGo 接收"} · 将自动重试</span>
                            <Button size="sm" variant="outline" disabled={packing || saving} onClick={retryDelivery}>重试推送</Button>
                        </>
                    ) : std.materials_visago_pushed_at ? (
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                            <CheckCircle2 className="size-3" />
                            已推送 VisaGo · {formatDateTime(std.materials_visago_pushed_at)}
                        </span>
                    ) : std.materials_zip_url && order.source === "visago" ? (
                        <>
                            <span className="text-muted-foreground">未推送 VisaGo</span>
                            <Button size="sm" variant="outline" disabled={packing || saving} onClick={retryDelivery}>推送现有材料包</Button>
                        </>
                    ) : null}
                </div>
            )}
            <CardContent className="space-y-4">
                {customers.length === 0 ? (
                    <p className="text-muted-foreground text-sm">尚无客户名单，请先确认订单信息。</p>
                ) : (
                    customers.map((c) => {
                        const items = matMap[c.id] || [];
                        const cReady = items.filter(
                            (it) =>
                                it.status === "ready" &&
                                !it.needs_replacement &&
                                (!it.file_url || (it.review_status !== "pending_review" && it.review_status !== "rejected")),
                        ).length;
                        return (
                            <div key={c.id} className="rounded-lg border p-3">
                                <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                                        <span className="text-sm font-semibold">{c.name || "未命名客户"}</span>
                                        {c.visa_type && (
                                            <Badge variant="outline" className="text-xs font-normal">
                                                {c.visa_type}
                                            </Badge>
                                        )}
                                        {c.destination && (
                                            <span className="text-muted-foreground text-xs">{c.destination}</span>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-2">
                                        {items.some((it) => Boolean(it.file_url)) && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 px-2 text-[11px]"
                                                onClick={() => recheckCustomerMaterials(c.id)}
                                                disabled={saving || auditProgress?.cid === c.id}
                                            >
                                                <Sparkles className="mr-1 size-3" />
                                                {auditProgress?.cid === c.id
                                                    ? `核验 ${auditProgress.done}/${auditProgress.total}`
                                                    : "AI 核验"}
                                            </Button>
                                        )}
                                        {items.some((it) => it.file_url && it.review_status !== "approved" && !it.review_warning) && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 border-emerald-200 bg-emerald-50/70 px-2 text-[11px] text-emerald-700 hover:bg-emerald-100"
                                                onClick={() => approveAllSafe(c.id)}
                                                disabled={saving}
                                            >
                                                <Check className="mr-1 size-3" />
                                                一键复审通过
                                            </Button>
                                        )}
                                        {items.some((it) => Boolean(it.file_url)) && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 border-red-200 bg-red-50/60 px-2 text-[11px] text-red-600 hover:bg-red-100"
                                                onClick={() =>
                                                    setClearConfirm({
                                                        cid: c.id,
                                                        name: c.name || "未命名客户",
                                                        count: items.filter((it) => Boolean(it.file_url)).length,
                                                    })
                                                }
                                                disabled={saving || bulkProgress?.cid === c.id}
                                            >
                                                <Trash2 className="mr-1 size-3" />
                                                清空上传材料
                                            </Button>
                                        )}
                                        {items.length > 0 && cReady < items.length && (
                                            <Button
                                                size="sm"
                                                variant="outline"
                                                className="h-6 px-2 text-[11px]"
                                                onClick={() => markAllReady(c.id)}
                                                disabled={saving}
                                            >
                                                全部标为就绪
                                            </Button>
                                        )}
                                        <span className="text-muted-foreground text-xs">
                                            {items.length > 0 ? `${cReady}/${items.length} 就绪` : "未初始化"}
                                        </span>
                                    </div>
                                </div>

                                {items.length > 0 && (
                                    <div className="divide-y rounded-md border">
                                        {items.map((it) => {
                                            const meta = STATUS_META[it.status] || STATUS_META.pending;
                                            const Icon = meta.Icon;
                                            const clsBadge = it.classified_by ? CLASSIFIED_BY_META[it.classified_by] : undefined;
                                            const showCategorySelect = it.name === "其他材料" || Boolean(it.file_url);
                                            const categoryOptions: string[] = MATERIAL_CATEGORIES.includes(it.name as any)
                                                ? [...MATERIAL_CATEGORIES]
                                                : [it.name, ...MATERIAL_CATEGORIES];
                                            return (
                                                <div
                                                    key={it.id}
                                                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
                                                >
                                                    <div className="flex w-full min-w-0 flex-col gap-0.5 sm:w-auto sm:flex-1">
                                                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                                            <FileText className="text-muted-foreground size-3.5 shrink-0" />
                                                            {showCategorySelect ? (
                                                                <select
                                                                    value={it.name}
                                                                    disabled={saving}
                                                                    title="点击快速调整材料类别"
                                                                    onChange={(e) => {
                                                                        const nextVal = e.target.value;
                                                                        if (nextVal && nextVal !== it.name) {
                                                                            recategorizeItem(c.id, it.id, nextVal);
                                                                        }
                                                                    }}
                                                                    className={`h-7 min-w-0 max-w-[calc(100%-1.25rem)] cursor-pointer rounded border bg-background px-1.5 text-xs font-medium outline-none transition-colors sm:h-6 sm:w-[136px] sm:shrink-0 ${
                                                                        it.name === "其他材料"
                                                                            ? "border-amber-300 text-amber-800 hover:border-amber-400"
                                                                            : "border-transparent hover:border-input"
                                                                    }`}
                                                                >
                                                                    {categoryOptions.map((cat) => (
                                                                        <option key={cat} value={cat}>
                                                                            {cat}
                                                                        </option>
                                                                    ))}
                                                                </select>
                                                            ) : (
                                                                <span className="min-w-0 break-words font-medium sm:truncate">{it.name}</span>
                                                            )}
                                                            {clsBadge && (
                                                                <span
                                                                    className={`inline-flex w-14 shrink-0 items-center justify-center rounded-full border py-0.5 text-center text-[10px] leading-none font-medium ${clsBadge.cls}`}
                                                                >
                                                                    {clsBadge.label}
                                                                </span>
                                                            )}
                                                            {it.file_url && it.review_status && REVIEW_STATUS_META[it.review_status] && (
                                                                <span
                                                                    className={`inline-flex w-10 shrink-0 items-center justify-center rounded-full border py-0.5 text-center text-[10px] leading-none font-medium ${REVIEW_STATUS_META[it.review_status].cls}`}
                                                                >
                                                                    {REVIEW_STATUS_META[it.review_status].label}
                                                                </span>
                                                            )}
                                                            {it.scope === "country" && (
                                                                <span className="inline-flex shrink-0 items-center rounded-full border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] leading-none font-medium text-amber-700">
                                                                    国家专属{it.country ? ` · ${it.country}` : ""}
                                                                </span>
                                                            )}
                                                            {it.scope === "common" && (
                                                                <span className="inline-flex shrink-0 items-center rounded-full border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] leading-none font-medium text-zinc-500">
                                                                    通用
                                                                </span>
                                                            )}
                                                            {it.file_name && (
                                                                <div className="w-[180px] shrink-0 truncate">
                                                                    {it.file_url ? (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() =>
                                                                                setPreview({
                                                                                    url: resolvePreviewUrl(it.file_url!),
                                                                                    name: it.file_name || it.name,
                                                                                })
                                                                            }
                                                                            title={`${it.file_name}（点击预览）`}
                                                                            className="text-muted-foreground hover:text-primary block w-full cursor-pointer truncate text-left text-xs underline-offset-2 hover:underline"
                                                                        >
                                                                            ({it.file_name})
                                                                        </button>
                                                                    ) : (
                                                                        <span
                                                                            title={it.file_name}
                                                                            className="text-muted-foreground block w-full truncate text-xs"
                                                                        >
                                                                            ({it.file_name})
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            )}
                                                            {it.review_warning &&
                                                                (() => {
                                                                    const w = formatReviewWarning(it.review_warning);
                                                                    return (
                                                                        <span
                                                                            title={w.text}
                                                                            className={`inline-flex min-w-0 items-center gap-1 text-xs ${
                                                                                w.critical ? "text-red-600" : "text-amber-700"
                                                                            }`}
                                                                        >
                                                                            <AlertTriangle
                                                                                className={`size-3.5 shrink-0 ${
                                                                                    w.critical ? "text-red-500" : "text-amber-500"
                                                                                }`}
                                                                            />
                                                                            <span className="truncate">{w.text}</span>
                                                                        </span>
                                                                    );
                                                                })()}
                                                        </div>
                                                        {it.note && (
                                                            <p className="text-muted-foreground pl-5 text-xs leading-snug">
                                                                {it.note}
                                                            </p>
                                                        )}
                                                    </div>
                                                    <div className="flex max-w-full flex-wrap items-center gap-1.5">
                                                        {it.file_url && (
                                                            <div className="inline-flex items-center gap-1">
                                                                {it.review_status !== "approved" && (
                                                                    <Button
                                                                        size="sm"
                                                                        variant="outline"
                                                                        className="h-6 border-emerald-200 bg-emerald-50/70 px-2 text-[11px] text-emerald-700 hover:bg-emerald-100"
                                                                        title="人工复审通过"
                                                                        disabled={saving}
                                                                        onClick={() => reviewItem(c.id, it.id, "approved")}
                                                                    >
                                                                        <Check className="mr-0.5 size-3" />
                                                                        通过
                                                                    </Button>
                                                                )}
                                                                {it.review_status !== "rejected" && (
                                                                    <Button
                                                                        size="sm"
                                                                        variant="outline"
                                                                        className="h-6 border-red-200 bg-red-50/60 px-2 text-[11px] text-red-700 hover:bg-red-100"
                                                                        title="人工复审驳回（需重传）"
                                                                        disabled={saving}
                                                                        onClick={() => reviewItem(c.id, it.id, "rejected")}
                                                                    >
                                                                        <X className="mr-0.5 size-3" />
                                                                        驳回
                                                                    </Button>
                                                                )}
                                                            </div>
                                                        )}
                                                        {(() => {
                                                            const statusLabel =
                                                                it.file_url && it.status === "preparing"
                                                                    ? it.review_status === "rejected"
                                                                        ? "已驳回"
                                                                        : "待复审"
                                                                    : meta.label;
                                                            const statusCls =
                                                                it.file_url && it.status === "preparing"
                                                                    ? it.review_status === "rejected"
                                                                        ? "bg-red-50 text-red-700 border-red-200 hover:bg-red-100"
                                                                        : "bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100"
                                                                    : meta.cls;
                                                            return (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => cycleStatus(c.id, it.id)}
                                                                    disabled={saving}
                                                                    title="点击切换状态"
                                                                    className={`inline-flex cursor-pointer items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors ${statusCls}`}
                                                                >
                                                                    <Icon className="size-3" />
                                                                    {statusLabel}
                                                                </button>
                                                            );
                                                        })()}

                                                        {it.file_url && (
                                                            <Button
                                                                size="icon"
                                                                variant="ghost"
                                                                className="size-7"
                                                                title="预览附件"
                                                                onClick={() =>
                                                                    setPreview({
                                                                        url: resolvePreviewUrl(it.file_url!),
                                                                        name: it.file_name || it.name,
                                                                    })
                                                                }
                                                            >
                                                                <Eye className="size-3.5" />
                                                            </Button>
                                                        )}

                                                        <label
                                                            title="上传附件"
                                                            className="hover:bg-accent inline-flex size-7 cursor-pointer items-center justify-center rounded-md"
                                                        >
                                                            <Upload className="size-3.5" />
                                                            <input
                                                                type="file"
                                                                className="hidden"
                                                                disabled={uploadingId === it.id}
                                                                onChange={(e) => {
                                                                    const f = e.target.files?.[0];
                                                                    if (f) handleUpload(c.id, it.id, f);
                                                                    e.currentTarget.value = "";
                                                                }}
                                                            />
                                                        </label>

                                                        <Button
                                                            size="icon"
                                                            variant="ghost"
                                                            className="text-muted-foreground hover:text-destructive size-7"
                                                            title="删除条目"
                                                            onClick={() => removeItem(c.id, it.id)}
                                                            disabled={saving}
                                                        >
                                                            <Trash2 className="size-3.5" />
                                                        </Button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}

                                <div className="mt-2 flex items-center gap-2">
                                    <Input
                                        className="h-8 text-xs"
                                        placeholder="添加自定义材料项，如：父母同意书公证..."
                                        value={newItemText[c.id] || ""}
                                        onChange={(e) =>
                                            setNewItemText((prev) => ({ ...prev, [c.id]: e.target.value }))
                                        }
                                        onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                                e.preventDefault();
                                                addItem(c.id);
                                            }
                                        }}
                                    />
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className="h-8 shrink-0 px-2.5 text-xs"
                                        onClick={() => addItem(c.id)}
                                        disabled={saving}
                                    >
                                        <Plus className="mr-1 size-3.5" />
                                        添加
                                    </Button>
                                </div>

                                <div
                                    onDragOver={(e) => e.preventDefault()}
                                    onDrop={async (e) => {
                                        e.preventDefault();
                                        const dropped = await extractFilesFromDataTransfer(e.dataTransfer);
                                        if (dropped.length > 0) {
                                            handleBulkDrop(c.id, dropped);
                                        } else {
                                            toast.info("文件夹内未找到可上传的有效文件");
                                        }
                                    }}
                                    className="text-muted-foreground hover:border-primary/50 hover:bg-primary/5 mt-3 flex min-h-[120px] flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-4 py-5 text-xs transition-colors"
                                >
                                    <Upload className="text-primary/70 size-5" />
                                    {bulkProgress?.cid === c.id ? (
                                        <div className="flex w-full max-w-md flex-col items-center gap-1.5">
                                            <span className="text-foreground font-medium">
                                                上传 {bulkProgress.uploaded}/{bulkProgress.total} · 识别{" "}
                                                {bulkProgress.classified}/{bulkProgress.total}
                                            </span>
                                            <div className="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                                                <div
                                                    className="bg-primary h-full transition-all duration-200"
                                                    style={{
                                                        width: `${Math.round(
                                                            ((bulkProgress.uploaded * 0.4 + bulkProgress.classified * 0.6) /
                                                                Math.max(1, bulkProgress.total)) *
                                                                100,
                                                        )}%`,
                                                    }}
                                                />
                                            </div>
                                            {bulkProgress.activeFiles.length > 0 && (
                                                <div className="mt-1 flex flex-wrap items-center justify-center gap-1">
                                                    {bulkProgress.activeFiles.map((af) => (
                                                        <span
                                                            key={af.name}
                                                            className="bg-background max-w-[180px] truncate rounded border px-1.5 py-0.5 text-[10px]"
                                                        >
                                                            {af.phase === "uploading" ? "上传" : "识别"}: {af.name}
                                                        </span>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    ) : (
                                        <>
                                            <span className="text-foreground font-medium">
                                                拖拽文件或文件夹到此处
                                            </span>
                                            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                                                <label className="hover:bg-accent inline-flex cursor-pointer items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors">
                                                    <Upload className="size-3.5" />
                                                    选择文件
                                                    <input
                                                        type="file"
                                                        multiple
                                                        className="hidden"
                                                        disabled={bulkProgress?.cid === c.id}
                                                        onChange={(e) => {
                                                            if (e.target.files?.length) {
                                                                handleBulkDrop(c.id, e.target.files);
                                                            }
                                                            e.currentTarget.value = "";
                                                        }}
                                                    />
                                                </label>
                                                <label className="hover:bg-accent inline-flex cursor-pointer items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors">
                                                    <FolderUp className="size-3.5" />
                                                    选择文件夹
                                                    <input
                                                        type="file"
                                                        multiple
                                                        {...({ webkitdirectory: "", directory: "" } as any)}
                                                        className="hidden"
                                                        disabled={bulkProgress?.cid === c.id}
                                                        onChange={(e) => {
                                                            if (e.target.files?.length) {
                                                                handleBulkDrop(c.id, e.target.files);
                                                            }
                                                            e.currentTarget.value = "";
                                                        }}
                                                    />
                                                </label>
                                            </div>
                                        </>
                                    )}
                                </div>
                            </div>
                        );
                    })
                )}
            </CardContent>

            <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
                <DialogContent className="flex h-[85vh] max-h-[85vh] w-[90vw] max-w-[90vw] flex-col sm:max-w-4xl">
                    <DialogHeader>
                        <DialogTitle className="truncate">{preview?.name}</DialogTitle>
                    </DialogHeader>
                    <div className="min-h-0 flex-1 overflow-auto rounded-md border bg-zinc-50">
                        {preview && /\.(png|jpe?g|gif|webp)$/i.test(preview.name || preview.url) ? (
                            <img
                                src={preview.url}
                                alt={preview.name}
                                className="mx-auto max-h-full object-contain p-2"
                            />
                        ) : preview ? (
                            <iframe src={preview.url} title={preview.name} className="h-full w-full" />
                        ) : null}
                    </div>
                </DialogContent>
            </Dialog>
            <Dialog open={!!clearConfirm} onOpenChange={(o) => !o && setClearConfirm(null)}>
                <DialogContent className="sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>清空上传材料</DialogTitle>
                    </DialogHeader>
                    <p className="text-muted-foreground text-sm">
                        确认清空「{clearConfirm?.name}」已上传的 {clearConfirm?.count || 0} 份材料？已初始化的清单项会保留，仅删除上传的文件。
                    </p>
                    <div className="mt-2 flex justify-end gap-2">
                        <Button size="sm" variant="outline" onClick={() => setClearConfirm(null)} disabled={saving}>
                            取消
                        </Button>
                        <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => clearConfirm && clearUploadedMaterials(clearConfirm.cid)}
                            disabled={saving}
                        >
                            确认清空
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>
        </Card>
    );
}
