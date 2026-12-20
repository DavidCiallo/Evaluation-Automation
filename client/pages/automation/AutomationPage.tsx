import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/client/components/ui/card";
import { Button } from "@/client/components/ui/button";
import { Input } from "@/client/components/ui/input";
import { Badge } from "@/client/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/client/components/ui/dialog";
import { toast } from "@/client/components/ui/sonner";
import { getAuth } from "@/client/methods/auth";
import {
    Zap,
    Plus,
    RefreshCw,
    Play,
    Trash2,
    Edit3,
    RotateCcw,
    Sparkles,
    CheckCircle2,
    AlertCircle,
    AlertTriangle,
    Clock,
    Workflow,
    Activity,
    Radar,
    Loader2,
    ExternalLink,
} from "lucide-react";
import {
    EVENT_TYPE_OPTIONS,
    PIPELINE_ACTION_OPTIONS,
    type AutomationEventEntity,
    type AutomationEventStatus,
    type AutomationPipelineEntity,
    type PipelineActionType,
} from "../../../shared/modules/automation/automation.entity";

async function autoPost<T = any>(path: string, body: Record<string, any> = {}): Promise<T> {
    const auth = getAuth();
    const res = await fetch(`/api/automation${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", token: auth, Authorization: auth },
        body: JSON.stringify({ ...body, auth }),
    });
    const json = await res.json();
    if (!json?.success) throw new Error(json?.message || "请求失败");
    return json.data as T;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
    pending: { label: "待处理", cls: "bg-zinc-100 text-zinc-700" },
    processing: { label: "执行中", cls: "bg-blue-100 text-blue-700" },
    done: { label: "已完成", cls: "bg-emerald-100 text-emerald-700" },
    failed: { label: "失败", cls: "bg-red-100 text-red-700" },
};

const STATUS_FILTERS: Array<{ value: "" | AutomationEventStatus; label: string }> = [
    { value: "", label: "全部" },
    { value: "failed", label: "失败" },
    { value: "processing", label: "执行中" },
    { value: "done", label: "已完成" },
];

export function AutomationPage() {
    const [tab, setTab] = useState<"pipelines" | "events">("pipelines");
    const [pipelines, setPipelines] = useState<AutomationPipelineEntity[]>([]);
    const [events, setEvents] = useState<AutomationEventEntity[]>([]);
    const [loading, setLoading] = useState(false);

    // Event filters & action loading states
    const [statusFilter, setStatusFilter] = useState<"" | AutomationEventStatus>("");
    const [typeFilter, setTypeFilter] = useState<string>("");
    const [scanningSla, setScanningSla] = useState(false);
    const [batchRetrying, setBatchRetrying] = useState(false);
    const [testingPipelineId, setTestingPipelineId] = useState<string | null>(null);

    // Editor dialog state
    const [editorOpen, setEditorOpen] = useState(false);
    const [editId, setEditId] = useState<string | undefined>(undefined);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [triggerEvent, setTriggerEvent] = useState("email.received");
    const [matchKeyword, setMatchKeyword] = useState("");
    const [mode, setMode] = useState<"rule" | "ai">("rule");
    const [aiPrompt, setAiPrompt] = useState("");
    const [selectedAction, setSelectedAction] = useState<PipelineActionType>("ai_email_order_update");
    const [actionParam, setActionParam] = useState("");

    const eventRequest = useRef(0);
    const eventFilters = useRef({ statusFilter, typeFilter });
    eventFilters.current = { statusFilter, typeFilter };

    const loadEvents = async (silent = false) => {
        const request = ++eventRequest.current;
        const filters = eventFilters.current;
        try {
            const eRes = await autoPost<{ list: AutomationEventEntity[] }>("/events", {
                limit: 80,
                status: filters.statusFilter || undefined,
                type: filters.typeFilter || undefined,
            });
            if (request === eventRequest.current) setEvents(eRes.list || []);
        } catch {
            if (!silent && request === eventRequest.current) toast.error("加载事件流失败");
        }
    };

    const loadAll = async () => {
        setLoading(true);
        try {
            const [result] = await Promise.all([
                autoPost<{ list: AutomationPipelineEntity[] }>("/pipelines"),
                loadEvents(),
            ]);
            setPipelines(result.list || []);
        } catch {
            toast.error("加载自动化规则失败");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadAll();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(() => {
        void loadEvents();
        const timer = tab === "events" ? setInterval(() => void loadEvents(true), 5000) : null;
        return () => {
            eventRequest.current++;
            if (timer) clearInterval(timer);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tab, statusFilter, typeFilter]);

    const openNew = () => {
        setEditId(undefined);
        setName("");
        setDescription("");
        setTriggerEvent("email.received");
        setMatchKeyword("");
        setMode("ai");
        setAiPrompt("");
        setSelectedAction("ai_email_order_update");
        setActionParam("");
        setEditorOpen(true);
    };

    const openEdit = (pl: AutomationPipelineEntity) => {
        setEditId(pl.id);
        setName(pl.name);
        setDescription(pl.description || "");
        setTriggerEvent(pl.trigger_event);
        setMatchKeyword(pl.match_keyword || "");
        setMode(pl.mode);
        setAiPrompt(pl.ai_prompt || "");
        const first = pl.actions?.[0];
        setSelectedAction(first?.type || "add_order_remark");
        setActionParam(first?.params?.template || first?.params?.url || "");
        setEditorOpen(true);
    };

    const savePipeline = async () => {
        if (!name.trim()) {
            toast.error("请输入流水线名称");
            return;
        }
        try {
            const params: Record<string, any> = {};
            if (selectedAction === "add_order_remark" && actionParam.trim()) params.template = actionParam.trim();
            if (selectedAction === "webhook" && actionParam.trim()) params.url = actionParam.trim();
            await autoPost("/pipeline-save", {
                id: editId,
                name: name.trim(),
                description: description.trim(),
                trigger_event: triggerEvent,
                match_keyword: matchKeyword.trim(),
                mode,
                ai_prompt: aiPrompt.trim(),
                actions: [{ type: selectedAction, params }],
            });
            toast.success(editId ? "已更新流水线" : "已创建自定义流水线");
            setEditorOpen(false);
            await loadAll();
        } catch (e: any) {
            toast.error(`保存失败: ${e?.message || ""}`);
        }
    };

    const togglePipeline = async (pl: AutomationPipelineEntity) => {
        try {
            await autoPost("/pipeline-toggle", { id: pl.id, enabled: !pl.enabled });
            await loadAll();
        } catch (e: any) {
            toast.error(`切换失败: ${e?.message || ""}`);
        }
    };

    const removePipeline = async (pl: AutomationPipelineEntity) => {
        if (!window.confirm(`确定删除流水线「${pl.name}」？`)) return;
        try {
            await autoPost("/pipeline-delete", { id: pl.id });
            toast.success("已删除");
            await loadAll();
        } catch (e: any) {
            toast.error(e?.message || "删除失败");
        }
    };

    const retryEvent = async (id: string) => {
        try {
            await autoPost("/retry", { id });
            toast.success("已重新入队执行");
            await loadEvents();
        } catch (e: any) {
            toast.error(e?.message || "重试失败");
        }
    };

    const failedEvents = events.filter((ev) => ev.status === "failed");

    const batchRetryFailed = async () => {
        if (batchRetrying || !failedEvents.length) return;
        setBatchRetrying(true);
        try {
            let ok = 0;
            for (const event of failedEvents) {
                try {
                    const result = await autoPost<{ ok: boolean }>("/retry", { id: event.id });
                    if (result?.ok) ok++;
                } catch {
                    // Keep retrying the other selected events.
                }
            }
            if (ok === failedEvents.length) toast.success("已重试 " + ok + " 条失败事件");
            else toast.error("已重试 " + ok + " / " + failedEvents.length + " 条失败事件");
            await loadEvents();
        } finally {
            setBatchRetrying(false);
        }
    };

    const triggerSlaRadarScan = async () => {
        if (scanningSla) return;
        setScanningSla(true);
        try {
            const now = Date.now();
            await autoPost("/emit", {
                type: "sla.scan_requested",
                source: "manual-ui",
                payload: { ts: now },
                dedupe_key: `manual_sla_${now}`,
            });
            toast.success("已触发 SLA 雷达扫描，正在刷新事件流…");
            setStatusFilter("");
            setTypeFilter("sla.scan_requested");
            setTab("events");
        } catch (e: any) {
            toast.error(`SLA 雷达扫描触发失败: ${e?.message || ""}`);
        } finally {
            setScanningSla(false);
        }
    };

    const testTriggerPipeline = async (pl: AutomationPipelineEntity) => {
        if (testingPipelineId) return;
        setTestingPipelineId(pl.id);
        try {
            const now = Date.now();
            await autoPost("/emit", {
                type: "automation.pipeline_test",
                source: "manual-test",
                payload: { pipeline_id: pl.id, ts: now },
                dedupe_key: `pipeline_test:${pl.id}:${now}`,
            });
            toast.success("已请求「" + pl.name + "」动作预览");
            setStatusFilter("");
            setTypeFilter("automation.pipeline_test");
            setTab("events");
        } catch (e: any) {
            toast.error(`预览动作失败: ${e?.message || ""}`);
        } finally {
            setTestingPipelineId(null);
        }
    };

    const emitTestEvent = async () => {
        try {
            await autoPost("/emit", {
                type: "system.error",
                source: "manual-test",
                payload: { message: "手动测试事件：验证事件总线、持久化队列与 AI 诊断流水线是否正常工作" },
            });
            toast.success("已发送测试事件，请切换到「事件流日志」查看执行结果");
            setTab("events");
            await loadEvents();
        } catch (e: any) {
            toast.error(e?.message || "触发失败");
        }
    };

    return (
        <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex items-start gap-2 text-lg font-bold sm:items-center sm:text-xl">
                        <Zap className="text-primary size-5 shrink-0" />
                        自动化引擎（事件总线 & 流水线）
                    </h1>
                    <p className="text-muted-foreground text-xs">
                        统一事件持久化队列 + 内置核心自动化流水线 + 自定义规则 / AI 智能决策流水线
                    </p>
                </div>
                <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center max-sm:[&>button]:h-10 max-sm:[&>button]:min-w-0 max-sm:[&>button]:gap-1 max-sm:[&>button]:px-1">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void triggerSlaRadarScan()}
                        disabled={scanningSla}
                    >
                        {scanningSla ? (
                            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
                        ) : (
                            <Radar className="mr-1.5 size-3.5 text-amber-600" />
                        )}
                        SLA 雷达扫描
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void emitTestEvent()}>
                        <Play className="mr-1.5 size-3.5" />
                        发送测试事件
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => void loadAll()} disabled={loading}>
                        <RefreshCw className={`mr-1.5 size-3.5 ${loading ? "animate-spin" : ""}`} />
                        刷新
                    </Button>
                    <Button size="sm" onClick={openNew}>
                        <Plus className="mr-1.5 size-3.5" />
                        新建自定义流水线
                    </Button>
                </div>
            </div>

            <div className="grid grid-cols-2 gap-2 border-b pb-2 sm:flex sm:flex-wrap sm:items-center max-sm:[&>button]:h-10 max-sm:[&>button]:min-w-0 max-sm:[&>button]:gap-1 max-sm:[&>button]:px-1">
                <Button
                    size="sm"
                    variant={tab === "pipelines" ? "default" : "ghost"}
                    onClick={() => setTab("pipelines")}
                >
                    <Workflow className="mr-1.5 size-3.5" />
                    流水线配置 ({pipelines.length})
                </Button>
                <Button
                    size="sm"
                    variant={tab === "events" ? "default" : "ghost"}
                    onClick={() => setTab("events")}
                >
                    <Activity className="mr-1.5 size-3.5" />
                    事件流日志 ({events.length})
                </Button>
            </div>

            {tab === "pipelines" ? (
                <div className="grid min-w-0 gap-3 xl:grid-cols-2">
                    {pipelines.map((pl) => (
                        <Card key={pl.id} className={pl.enabled ? "min-w-0" : "min-w-0 opacity-60"}>
                            <CardHeader className="px-4 pb-2 sm:px-6">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="min-w-0 space-y-1">
                                        <CardTitle className="flex flex-wrap items-center gap-1.5 text-sm leading-snug">
                                            <span className="min-w-0 [overflow-wrap:anywhere]">{pl.name}</span>
                                            {pl.is_builtin && (
                                                <Badge variant="secondary" className="text-[10px]">
                                                    内置
                                                </Badge>
                                            )}
                                            <Badge variant="outline" className="text-[10px]">
                                                {pl.mode === "ai" ? (
                                                    <span className="inline-flex items-center gap-0.5 text-purple-600">
                                                        <Sparkles className="size-2.5" /> AI 驱动
                                                    </span>
                                                ) : (
                                                    "规则"
                                                )}
                                            </Badge>
                                        </CardTitle>
                                        <CardDescription className="text-xs [overflow-wrap:anywhere]">{pl.description}</CardDescription>
                                    </div>
                                    <button
                                        type="button"
                                        aria-pressed={pl.enabled}
                                        onClick={() => void togglePipeline(pl)}
                                        className={`min-h-9 shrink-0 rounded-full px-2.5 py-1 text-xs font-medium sm:min-h-0 sm:py-0.5 ${
                                            pl.enabled
                                                ? "bg-emerald-100 text-emerald-700"
                                                : "bg-zinc-100 text-zinc-500"
                                        }`}
                                    >
                                        {pl.enabled ? "已启用" : "已停用"}
                                    </button>
                                </div>
                            </CardHeader>
                            <CardContent className="space-y-2 px-4 text-xs [overflow-wrap:anywhere] sm:px-6">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-muted-foreground">触发事件：</span>
                                    <code className="bg-muted rounded px-1.5 py-0.5">{pl.trigger_event}</code>
                                    {pl.match_keyword && (
                                        <span className="text-muted-foreground">关键词：{pl.match_keyword}</span>
                                    )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-muted-foreground">执行动作：</span>
                                    {(pl.actions || []).map((a, idx) => (
                                        <Badge key={idx} variant="secondary" className="font-normal">
                                            {PIPELINE_ACTION_OPTIONS.find((o) => o.value === a.type)?.label || a.type}
                                        </Badge>
                                    ))}
                                </div>
                                {pl.ai_prompt && (
                                    <p className="text-muted-foreground bg-muted/50 line-clamp-2 rounded p-2">
                                        AI 指令：{pl.ai_prompt}
                                    </p>
                                )}
                                <div className="flex flex-wrap justify-end gap-1.5 pt-1">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-10 px-2 text-xs sm:h-7"
                                        disabled={!pl.enabled || Boolean(testingPipelineId)}
                                        onClick={() => void testTriggerPipeline(pl)}
                                    >
                                        {testingPipelineId === pl.id ? (
                                            <Loader2 className="mr-1 size-3 animate-spin" />
                                        ) : (
                                            <Play className="mr-1 size-3" />
                                        )}
                                        预览动作
                                    </Button>
                                    <Button size="sm" variant="ghost" className="h-10 px-2 text-xs sm:h-7" onClick={() => openEdit(pl)}>
                                        <Edit3 className="mr-1 size-3" /> 编辑
                                    </Button>
                                    {!pl.is_builtin && (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="text-destructive hover:text-destructive h-10 px-2 text-xs sm:h-7"
                                            onClick={() => void removePipeline(pl)}
                                        >
                                            <Trash2 className="mr-1 size-3" /> 删除
                                        </Button>
                                    )}
                                </div>
                            </CardContent>
                        </Card>
                    ))}
                </div>
            ) : (
                <div className="space-y-3">
                    {/* 事件流筛选控制栏 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                            <div className="flex flex-wrap items-center gap-1">
                                {STATUS_FILTERS.map((sf) => {
                                    const active = statusFilter === sf.value;
                                    return (
                                        <Button
                                            key={sf.value || "all"}
                                            size="sm"
                                            variant={active ? "default" : "outline"}
                                            className="h-9 px-2.5 text-xs sm:h-7"
                                            onClick={() => setStatusFilter(sf.value)}
                                        >
                                            {sf.label}
                                        </Button>
                                    );
                                })}
                            </div>
                            <select
                                className="border-input bg-background h-9 max-w-full rounded-md border px-2 text-xs sm:h-7"
                                value={typeFilter}
                                onChange={(e) => setTypeFilter(e.target.value)}
                            >
                                <option value="">全部事件类型</option>
                                {EVENT_TYPE_OPTIONS.map((o) => (
                                    <option key={o.value} value={o.value}>
                                        {o.label}
                                    </option>
                                ))}
                            </select>
                        </div>
                        {(failedEvents.length > 0 || statusFilter === "failed") && (
                            <Button
                                size="sm"
                                variant="destructive"
                                className="h-9 gap-1 px-2.5 text-xs sm:h-7"
                                disabled={batchRetrying}
                                onClick={() => void batchRetryFailed()}
                            >
                                {batchRetrying ? (
                                    <Loader2 className="size-3 animate-spin" />
                                ) : (
                                    <RotateCcw className="size-3" />
                                )}
                                批量重试失败{failedEvents.length > 0 ? ` (${failedEvents.length})` : ""}
                            </Button>
                        )}
                    </div>

                    {events.length === 0 ? (
                        <Card>
                            <CardContent className="text-muted-foreground py-8 text-center text-sm">
                                暂无符合条件的事件记录，可调整筛选条件或点击右上角「SLA 雷达扫描」/「发送测试事件」。
                            </CardContent>
                        </Card>
                    ) : (
                        events.map((ev) => {
                            const hasSuccessfulAction = ev.actions_taken?.some((action) => action.status === "ok");
                            const statusLabel = ev.status === "pending" && ev.error ? "等待重试"
                                : ev.status === "done" && ev.type === "automation.pipeline_test" ? "预览完成"
                                : ev.status === "done" && !hasSuccessfulAction ? (ev.actions_taken?.length ? "已跳过" : "未匹配规则")
                                : STATUS_BADGE[ev.status]?.label || "待处理";
                            const st = STATUS_BADGE[ev.status] || STATUS_BADGE.pending;
                            const isSlaAlert = ev.type === "order.sla_alert";
                            const daysLeft = ev.payload?.days_left;
                            const hasDaysLeft = daysLeft !== undefined && daysLeft !== null && daysLeft !== "";
                            const isUrgentSla = hasDaysLeft && Number(daysLeft) <= 2;

                            return (
                                <Card key={ev.id} className="min-w-0">
                                    <CardContent className="space-y-2 px-4 py-3 text-xs [overflow-wrap:anywhere] sm:px-6">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className={`rounded-full px-2 py-0.5 font-medium ${st.cls}`}>
                                                    {statusLabel}
                                                </span>
                                                <code className="bg-muted rounded px-1.5 py-0.5 font-semibold">
                                                    {ev.type}
                                                </code>
                                                <span className="text-muted-foreground">来源：{ev.source}</span>
                                                {ev.order_id && (
                                                    <Link
                                                        to={`/orders/${ev.order_id}`}
                                                        className="text-primary inline-flex items-center gap-0.5 font-medium hover:underline"
                                                    >
                                                        订单 #{ev.order_id}
                                                        <ExternalLink className="size-3" />
                                                    </Link>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="text-muted-foreground">
                                                    {new Date(ev.create_time).toLocaleString("zh-CN")}
                                                    {ev.attempts > 0 && <span className="ml-2">尝试 {ev.attempts}/{ev.max_attempts || 3}</span>}
                                                </span>
                                                {ev.status === "failed" && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        className="h-9 px-2 text-xs sm:h-6"
                                                        onClick={() => void retryEvent(ev.id)}
                                                    >
                                                        <RotateCcw className="mr-1 size-3" /> 重试
                                                    </Button>
                                                )}
                                            </div>
                                        </div>

                                        {isSlaAlert && (
                                            <div
                                                className={`flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-2 ${
                                                    isUrgentSla
                                                        ? "border-red-200 bg-red-50 text-red-900"
                                                        : "border-amber-200 bg-amber-50 text-amber-900"
                                                }`}
                                            >
                                                <AlertTriangle
                                                    className={`size-3.5 shrink-0 ${
                                                        isUrgentSla ? "text-red-600" : "text-amber-600"
                                                    }`}
                                                />
                                                {ev.payload?.order_name && (
                                                    <span className="font-semibold">{ev.payload.order_name}</span>
                                                )}
                                                {hasDaysLeft && (
                                                    <Badge
                                                        variant="outline"
                                                        className={`px-1.5 py-0 text-[10px] font-semibold ${
                                                            isUrgentSla
                                                                ? "border-red-300 bg-red-100 text-red-800"
                                                                : "border-amber-300 bg-amber-100 text-amber-800"
                                                        }`}
                                                    >
                                                        {Number(daysLeft) < 0
                                                            ? `已逾期 ${Math.abs(Number(daysLeft))} 天`
                                                            : `剩余 ${daysLeft} 天`}
                                                    </Badge>
                                                )}
                                                {ev.payload?.reason && (
                                                    <span className="text-xs opacity-90">{ev.payload.reason}</span>
                                                )}
                                            </div>
                                        )}

                                        {ev.error && (
                                            <div className="flex items-start gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-2 text-red-700">
                                                <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" />
                                                <span className="break-all font-mono text-[11px]">{ev.error}</span>
                                            </div>
                                        )}

                                        {ev.actions_taken?.length > 0 && (
                                            <div className="space-y-1 border-t pt-2">
                                                {ev.actions_taken.map((lg, idx) => (
                                                    <div key={idx} className="flex items-start gap-1.5">
                                                        {lg.status === "ok" ? (
                                                            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-600" />
                                                        ) : lg.status === "error" ? (
                                                            <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-red-600" />
                                                        ) : (
                                                            <Clock className="text-muted-foreground mt-0.5 size-3.5 shrink-0" />
                                                        )}
                                                        <span className="font-medium">{lg.pipeline_name}：</span>
                                                        <span className="text-muted-foreground">{lg.detail}</span>
                                                    </div>
                                                ))}
                                            </div>
                                        )}

                                        <details className="border-t pt-1.5">
                                            <summary className="text-muted-foreground hover:text-foreground cursor-pointer select-none text-[11px]">
                                                查看 Payload
                                            </summary>
                                            <pre className="bg-muted/50 mt-1.5 max-h-60 min-w-0 overflow-auto rounded-md border p-2 font-mono text-[11px] leading-relaxed">
                                                {JSON.stringify(ev.payload ?? {}, null, 2)}
                                            </pre>
                                        </details>
                                    </CardContent>
                                </Card>
                            );
                        })
                    )}
                </div>
            )}

            <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
                <DialogContent className="max-h-[calc(100dvh-2rem)] min-w-0 overflow-y-auto px-4 sm:max-w-lg sm:px-6">
                    <DialogHeader>
                        <DialogTitle>{editId ? "编辑流水线" : "新建自定义流水线"}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3 text-sm">
                        <div className="min-w-0 space-y-1">
                            <label className="text-xs font-medium">流水线名称</label>
                            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：收到补件邮件自动通知群" />
                        </div>
                        <div className="min-w-0 space-y-1">
                            <label className="text-xs font-medium">描述</label>
                            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="简要说明触发场景与预期动作" />
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="min-w-0 space-y-1">
                                <label className="text-xs font-medium">触发事件</label>
                                <select
                                    className="border-input bg-background h-9 w-full min-w-0 rounded-md border px-2 text-base sm:text-xs"
                                    value={triggerEvent}
                                    onChange={(e) => setTriggerEvent(e.target.value)}
                                >
                                    {EVENT_TYPE_OPTIONS.map((o) => (
                                        <option key={o.value} value={o.value}>{o.label}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="min-w-0 space-y-1">
                                <label className="text-xs font-medium">执行模式</label>
                                <select
                                    className="border-input bg-background h-9 w-full min-w-0 rounded-md border px-2 text-base sm:text-xs"
                                    value={mode}
                                    onChange={(e) => setMode(e.target.value as "rule" | "ai")}
                                >
                                    <option value="rule">规则快路径</option>
                                    <option value="ai">AI 智能决策</option>
                                </select>
                            </div>
                        </div>
                        <div className="min-w-0 space-y-1">
                            <label className="text-xs font-medium">关键词过滤（可选）</label>
                            <Input
                                value={matchKeyword}
                                onChange={(e) => setMatchKeyword(e.target.value)}
                                placeholder="留空表示匹配全部事件，如：TLScontact 或 补件"
                            />
                        </div>
                        <div className="min-w-0 space-y-1">
                            <label className="text-xs font-medium">执行动作</label>
                            <select
                                className="border-input bg-background h-9 w-full min-w-0 rounded-md border px-2 text-base sm:text-xs"
                                value={selectedAction}
                                onChange={(e) => setSelectedAction(e.target.value as PipelineActionType)}
                            >
                                {PIPELINE_ACTION_OPTIONS.map((o) => (
                                    <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                            </select>
                        </div>
                        {(selectedAction === "add_order_remark" || selectedAction === "webhook") && (
                            <div className="min-w-0 space-y-1">
                                <label className="text-xs font-medium">
                                    {selectedAction === "webhook" ? "Webhook URL" : "备注模板（支持 {变量名}）"}
                                </label>
                                <Input
                                    value={actionParam}
                                    onChange={(e) => setActionParam(e.target.value)}
                                    placeholder={selectedAction === "webhook" ? "https://..." : "收到事件：{type}"}
                                />
                            </div>
                        )}
                        {mode === "ai" && (
                            <div className="min-w-0 space-y-1">
                                <label className="text-xs font-medium">AI 决策提示词</label>
                                <textarea
                                    className="border-input bg-background min-h-[80px] w-full rounded-md border p-2 text-xs"
                                    value={aiPrompt}
                                    onChange={(e) => setAiPrompt(e.target.value)}
                                    placeholder="告诉 AI 收到该事件后应如何分析并更新订单..."
                                />
                            </div>
                        )}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setEditorOpen(false)}>取消</Button>
                        <Button onClick={() => void savePipeline()}>保存流水线</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
