import { useEffect, useState } from "react";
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
    Clock,
    Workflow,
    Activity,
} from "lucide-react";
import {
    EVENT_TYPE_OPTIONS,
    PIPELINE_ACTION_OPTIONS,
    type AutomationEventEntity,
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

export function AutomationPage() {
    const [tab, setTab] = useState<"pipelines" | "events">("pipelines");
    const [pipelines, setPipelines] = useState<AutomationPipelineEntity[]>([]);
    const [events, setEvents] = useState<AutomationEventEntity[]>([]);
    const [loading, setLoading] = useState(false);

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

    const loadAll = async () => {
        setLoading(true);
        try {
            const [pRes, eRes] = await Promise.all([
                autoPost<{ list: AutomationPipelineEntity[] }>("/pipelines"),
                autoPost<{ list: AutomationEventEntity[] }>("/events", { limit: 60 }),
            ]);
            setPipelines(pRes.list || []);
            setEvents(eRes.list || []);
        } catch (e: any) {
            toast.error(`加载自动化数据失败: ${e?.message || ""}`);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadAll();
    }, []);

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
            setTimeout(() => void loadAll(), 800);
        } catch (e: any) {
            toast.error(e?.message || "重试失败");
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
            setTimeout(() => void loadAll(), 1200);
        } catch (e: any) {
            toast.error(e?.message || "触发失败");
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                    <h1 className="flex items-center gap-2 text-xl font-bold">
                        <Zap className="text-primary size-5" />
                        自动化引擎（事件总线 & 流水线）
                    </h1>
                    <p className="text-muted-foreground text-xs">
                        统一事件持久化队列 + 内置核心自动化流水线 + 自定义规则 / AI 智能决策流水线
                    </p>
                </div>
                <div className="flex items-center gap-2">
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

            <div className="flex items-center gap-2 border-b pb-2">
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
                <div className="grid gap-3 md:grid-cols-2">
                    {pipelines.map((pl) => (
                        <Card key={pl.id} className={!pl.enabled ? "opacity-60" : ""}>
                            <CardHeader className="pb-2">
                                <div className="flex items-start justify-between gap-2">
                                    <div className="space-y-1">
                                        <CardTitle className="flex items-center gap-2 text-sm">
                                            {pl.name}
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
                                        <CardDescription className="text-xs">{pl.description}</CardDescription>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => void togglePipeline(pl)}
                                        className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                            pl.enabled
                                                ? "bg-emerald-100 text-emerald-700"
                                                : "bg-zinc-100 text-zinc-500"
                                        }`}
                                    >
                                        {pl.enabled ? "已启用" : "已停用"}
                                    </button>
                                </div>
                            </CardHeader>
                            <CardContent className="space-y-2 text-xs">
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
                                <div className="flex justify-end gap-1.5 pt-1">
                                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => openEdit(pl)}>
                                        <Edit3 className="mr-1 size-3" /> 编辑
                                    </Button>
                                    {!pl.is_builtin && (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="text-destructive hover:text-destructive h-7 px-2 text-xs"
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
                <div className="space-y-2">
                    {events.length === 0 ? (
                        <Card>
                            <CardContent className="text-muted-foreground py-8 text-center text-sm">
                                暂无事件记录，可点击右上角「发送测试事件」体验事件总线执行过程。
                            </CardContent>
                        </Card>
                    ) : (
                        events.map((ev) => {
                            const st = STATUS_BADGE[ev.status] || STATUS_BADGE.pending;
                            return (
                                <Card key={ev.id}>
                                    <CardContent className="space-y-2 py-3 text-xs">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="flex items-center gap-2">
                                                <span className={`rounded-full px-2 py-0.5 font-medium ${st.cls}`}>
                                                    {st.label}
                                                </span>
                                                <code className="bg-muted rounded px-1.5 py-0.5 font-semibold">
                                                    {ev.type}
                                                </code>
                                                <span className="text-muted-foreground">来源：{ev.source}</span>
                                                {ev.order_id && (
                                                    <span className="text-primary font-medium">订单 #{ev.order_id}</span>
                                                )}
                                            </div>
                                            <div className="flex items-center gap-2">
                                                <span className="text-muted-foreground">
                                                    {new Date(ev.create_time).toLocaleString("zh-CN")}
                                                </span>
                                                {ev.status === "failed" && (
                                                    <Button
                                                        size="sm"
                                                        variant="outline"
                                                        className="h-6 px-2 text-xs"
                                                        onClick={() => void retryEvent(ev.id)}
                                                    >
                                                        <RotateCcw className="mr-1 size-3" /> 重试
                                                    </Button>
                                                )}
                                            </div>
                                        </div>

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
                                    </CardContent>
                                </Card>
                            );
                        })
                    )}
                </div>
            )}

            <Dialog open={editorOpen} onOpenChange={setEditorOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle>{editId ? "编辑流水线" : "新建自定义流水线"}</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3 text-sm">
                        <div className="space-y-1">
                            <label className="text-xs font-medium">流水线名称</label>
                            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：收到补件邮件自动通知群" />
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs font-medium">描述</label>
                            <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="简要说明触发场景与预期动作" />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                                <label className="text-xs font-medium">触发事件</label>
                                <select
                                    className="border-input bg-background h-9 w-full rounded-md border px-2 text-xs"
                                    value={triggerEvent}
                                    onChange={(e) => setTriggerEvent(e.target.value)}
                                >
                                    {EVENT_TYPE_OPTIONS.map((o) => (
                                        <option key={o.value} value={o.value}>{o.label}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="space-y-1">
                                <label className="text-xs font-medium">执行模式</label>
                                <select
                                    className="border-input bg-background h-9 w-full rounded-md border px-2 text-xs"
                                    value={mode}
                                    onChange={(e) => setMode(e.target.value as "rule" | "ai")}
                                >
                                    <option value="rule">规则快路径</option>
                                    <option value="ai">AI 智能决策</option>
                                </select>
                            </div>
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs font-medium">关键词过滤（可选）</label>
                            <Input
                                value={matchKeyword}
                                onChange={(e) => setMatchKeyword(e.target.value)}
                                placeholder="留空表示匹配全部事件，如：TLScontact 或 补件"
                            />
                        </div>
                        <div className="space-y-1">
                            <label className="text-xs font-medium">执行动作</label>
                            <select
                                className="border-input bg-background h-9 w-full rounded-md border px-2 text-xs"
                                value={selectedAction}
                                onChange={(e) => setSelectedAction(e.target.value as PipelineActionType)}
                            >
                                {PIPELINE_ACTION_OPTIONS.map((o) => (
                                    <option key={o.value} value={o.value}>{o.label}</option>
                                ))}
                            </select>
                        </div>
                        {(selectedAction === "add_order_remark" || selectedAction === "webhook") && (
                            <div className="space-y-1">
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
                            <div className="space-y-1">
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
