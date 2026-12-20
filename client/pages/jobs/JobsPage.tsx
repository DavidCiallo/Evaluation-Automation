import { useEffect, useMemo, useRef, useState } from "react"
import { Link } from "react-router-dom"
import { Pencil, Play, Plus, RefreshCw, Trash2 } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"

import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Card, CardContent, CardHeader } from "@/client/components/ui/card"
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/client/components/ui/dialog"
import { Input } from "@/client/components/ui/input"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/client/components/ui/table"
import { jobApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import { JOB_STATUS_LABEL, type JobDTO, type JobStatus } from "../../../shared/modules/job/job.entity"
import {
    AUTOMATION_HOOKS,
    AUTOMATION_TRIGGERS,
    type AutomationTask,
} from "../../../shared/modules/job/automation"

const FILTERS: Array<{ key: JobStatus | "all"; label: string }> = [
    { key: "all", label: "全部" },
    { key: "running", label: "执行中" },
    { key: "queued", label: "排队中" },
    { key: "succeeded", label: "成功" },
    { key: "failed", label: "失败" },
]

const TRIGGER_LABEL: Record<JobDTO["trigger"], string> = {
    manual: "手动",
    scheduled: "定时",
    event: "事件",
}

const STATUS_VARIANT: Record<JobStatus, "default" | "secondary" | "destructive" | "outline"> = {
    queued: "outline",
    running: "default",
    succeeded: "secondary",
    failed: "destructive",
}

function fmtTime(ts: number | null): string {
    if (!ts) return "-"
    const d = new Date(ts)
    const pad = (n: number) => String(n).padStart(2, "0")
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function fmtMs(ms: number | null): string {
    if (ms == null) return "-"
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

function triggerLabel(key: string): string {
    return AUTOMATION_TRIGGERS.find((t) => t.key === key)?.label || key
}

function hookLabel(key: string): string {
    return AUTOMATION_HOOKS.find((h) => h.key === key)?.label || key
}

const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

interface TaskDraft {
    id?: string
    name: string
    enabled: boolean
    hooks: string[]
    triggers: string[]
    schedule_minutes: number
    only_pending: boolean
    ai_prompt?: string
}

function draftOf(t: AutomationTask): TaskDraft {
    return { ...t, hooks: [...t.hooks], triggers: [...t.triggers], ai_prompt: t.ai_prompt || "" }
}

const EMPTY_DRAFT: TaskDraft = {
    name: "",
    enabled: true,
    hooks: [],
    triggers: [],
    schedule_minutes: 0,
    only_pending: true,
    ai_prompt: "",
}

function TaskEditor({ draft, busy, onClose, onSave }: {
    draft: TaskDraft
    busy: boolean
    onClose: () => void
    onSave: (d: TaskDraft) => void
}) {
    const [d, setD] = useState(draft)
    const set = (patch: Partial<TaskDraft>) => setD((v) => ({ ...v, ...patch }))
    const orderedHooks = [...d.hooks].sort((a, b) => AUTOMATION_HOOKS.findIndex((h) => h.key === a) - AUTOMATION_HOOKS.findIndex((h) => h.key === b))

    const move = (key: string, dir: -1 | 1) => {
        const list = [...orderedHooks]
        const i = list.indexOf(key)
        const j = i + dir
        if (i < 0 || j < 0 || j >= list.length) return
        ;[list[i], list[j]] = [list[j], list[i]]
        set({ hooks: list })
    }

    return (
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto px-4 sm:max-w-3xl sm:px-6">
            <DialogHeader>
                <DialogTitle>{draft.id ? "编辑自动化任务" : "新建自动化任务"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-5">
                <div className="flex flex-wrap items-end gap-3">
                    <label className="min-w-0 flex-1 basis-56 space-y-1 text-sm">
                        <span className="text-muted-foreground text-xs">任务名称</span>
                        <Input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="例如：新单自动建确认单" />
                    </label>
                    <label className="flex items-center gap-2 pb-2 text-sm">
                        <input type="checkbox" checked={d.enabled} onChange={() => set({ enabled: !d.enabled })} />
                        启用
                    </label>
                </div>

                <div className="space-y-2">
                    <div className="text-sm font-medium">钩子（按顺序执行）</div>
                    <div className="grid gap-1 md:grid-cols-2">
                        {orderedHooks.map((key, i) => (
                            <div key={key} className="flex min-w-0 flex-wrap items-start gap-2 rounded-md border px-2 py-1 text-sm sm:items-center">
                                <span className="w-5 shrink-0 text-xs">{i + 1}.</span>
                                <div className="min-w-0 flex-1">
                                    <span className="font-medium">{hookLabel(key)}</span>
                                    <span className="text-muted-foreground block text-xs sm:inline sm:pl-2">{hookMetaOf(key)?.description}</span>
                                </div>
                                <div className="ml-auto flex shrink-0 items-center">
                                    <Button size="icon" variant="ghost" className="size-9 sm:size-6" aria-label="上移钩子" onClick={() => move(key, -1)} disabled={i === 0}>
                                        ↑
                                    </Button>
                                    <Button size="icon" variant="ghost" className="size-9 sm:size-6" aria-label="下移钩子" onClick={() => move(key, 1)} disabled={i === orderedHooks.length - 1}>
                                        ↓
                                    </Button>
                                    <Button size="icon" variant="ghost" className="size-9 sm:size-6" aria-label="删除钩子" onClick={() => set({ hooks: d.hooks.filter((k) => k !== key) })}>
                                        <Trash2 className="size-3" />
                                    </Button>
                                </div>
                            </div>
                        ))}
                        {d.hooks.length === 0 && <p className="text-muted-foreground text-xs">还没有钩子，从下面添加</p>}
                    </div>
                    <div className="grid gap-1 md:grid-cols-2">
                        {AUTOMATION_HOOKS.filter((h) => !d.hooks.includes(h.key)).map((h) => (
                            <button
                                key={h.key}
                                type="button"
                                className="hover:bg-accent rounded-md border border-dashed px-2 py-1 text-left text-sm"
                                onClick={() => set({ hooks: [...d.hooks, h.key] })}
                            >
                                + {h.label}
                                <span className="text-muted-foreground block text-xs">{h.description}</span>
                            </button>
                        ))}
                    </div>
                </div>

                <div className="space-y-2">
                    <div className="text-sm font-medium">触发时机</div>
                    <div className="grid gap-1 md:grid-cols-2">
                        {AUTOMATION_TRIGGERS.map((t) => (
                            <label key={t.key} className="flex cursor-pointer items-start gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    className="mt-1"
                                    checked={d.triggers.includes(t.key)}
                                    onChange={() => set({ triggers: toggle(d.triggers, t.key) })}
                                />
                                <span>
                                    {t.label}
                                    <span className="text-muted-foreground block text-xs">{t.description}</span>
                                </span>
                            </label>
                        ))}
                    </div>
                    {d.triggers.length === 0 && (
                        <p className="text-muted-foreground text-xs">不勾选任何时机时，任务只能手动执行</p>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-6 text-sm">
                    <label className="flex items-center gap-2">
                        每
                        <Input
                            type="number"
                            min={0}
                            max={1440}
                            className="h-8 w-20"
                            value={d.schedule_minutes}
                            onChange={(e) => set({ schedule_minutes: Math.max(0, Math.min(1440, Math.floor(Number(e.target.value) || 0))) })}
                        />
                        分钟轮询（0 = 关闭）
                    </label>
                    <label className="flex items-center gap-2">
                        <input type="checkbox" checked={d.only_pending} onChange={() => set({ only_pending: !d.only_pending })} />
                        只处理没成功跑过本任务的订单
                    </label>
                </div>

                <div className="space-y-1.5">
                    <label className="text-xs font-medium">
                        AI 自然语言指令（勾选「AI 自由执行指令」时生效，支持直接推送阶段、豁免、更新状态、签发确认单、打包材料、写备注）
                    </label>
                    <textarea
                        className="border-input bg-background min-h-[76px] w-full rounded-md border p-2 text-xs outline-none focus:ring-1 focus:ring-primary"
                        value={d.ai_prompt || ""}
                        onChange={(e) => set({ ai_prompt: e.target.value })}
                        placeholder="例如：如果订单来自 VisaGo 且客户表单已填完，自动豁免确认单并把订单推送至账号分配阶段；若备注出现补件字样，写备注提醒客服。"
                    />
                </div>

                <div className="flex justify-end gap-2">
                    <Button variant="outline" size="sm" onClick={onClose}>
                        取消
                    </Button>
                    <Button size="sm" disabled={busy || !d.name.trim() || d.hooks.length === 0} onClick={() => onSave(d)}>
                        保存
                    </Button>
                </div>
            </div>
        </DialogContent>
    )
}

function hookMetaOf(key: string) {
    return AUTOMATION_HOOKS.find((h) => h.key === key)
}

export function JobsPage() {
    const auth = getAuth() as string
    const [status, setStatus] = useState<JobStatus | "all">("all")
    const [taskFilter, setTaskFilter] = useState<string>("all")
    const [jobs, setJobs] = useState<JobDTO[]>([])
    const [tasks, setTasks] = useState<AutomationTask[]>([])
    const [loading, setLoading] = useState(true)
    const [editing, setEditing] = useState<TaskDraft | null>(null)
    const [selected, setSelected] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [page, setPage] = useState(1)
    const PAGE_SIZE = 10
    const requestCount = useRef(0)

    const load = async (silent = false) => {
        const request = ++requestCount.current
        if (!silent) setLoading(true)
        try {
            const res: any = await jobApi.list({
                status,
                task_id: taskFilter === "all" ? undefined : taskFilter,
                limit: 100,
                auth,
            })
            if (request !== requestCount.current) return
            if (res?.success === false) throw new Error(res.message || "加载任务失败")
            setJobs((res?.data?.list as JobDTO[]) || [])
        } catch (e: any) {
            if (!silent && request === requestCount.current) toast.error(`加载失败: ${e?.message || ""}`)
        } finally {
            if (request === requestCount.current) setLoading(false)
        }
    }

    const loadTasks = async () => {
        try {
            const res: any = await jobApi.tasks({ auth })
            if (res?.data) setTasks(res.data as AutomationTask[])
        } catch {
            /* 未登录或接口不可用时保持空列表 */
        }
    }

    useEffect(() => {
        setPage(1)
        load()
        loadTasks()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, taskFilter])

    useEffect(() => {
        const id = setInterval(() => load(true), 5000)
        return () => clearInterval(id)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status, taskFilter])

    const summary = useMemo(() => {
        const count = (s: JobStatus) => jobs.filter((j) => j.status === s).length
        return { active: count("queued") + count("running"), failed: count("failed"), succeeded: count("succeeded") }
    }, [jobs])

    const saveTask = async (d: TaskDraft) => {
        setBusy(true)
        try {
            const payload = {
                name: d.name,
                enabled: d.enabled,
                hooks: d.hooks,
                triggers: d.triggers,
                schedule_minutes: d.schedule_minutes,
                only_pending: d.only_pending,
                ai_prompt: d.ai_prompt || "",
                auth,
            }
            const res: any = d.id ? await jobApi.updateTask({ ...payload, id: d.id }) : await jobApi.createTask(payload)
            toast.success(d.id ? "任务已保存" : "任务已创建")
            setEditing(null)
            await loadTasks()
            return res
        } catch (e: any) {
            toast.error(e?.message || "保存失败")
        } finally {
            setBusy(false)
        }
    }

    const deleteTask = async (t: AutomationTask) => {
        if (!window.confirm(`删除任务「${t.name}」？`)) return
        setBusy(true)
        try {
            await jobApi.deleteTask({ id: t.id, auth })
            toast.success("任务已删除")
            if (taskFilter === t.id) setTaskFilter("all")
            await loadTasks()
        } catch (e: any) {
            toast.error(e?.message || "删除失败")
        } finally {
            setBusy(false)
        }
    }

    const clearJobs = async () => {
        if (!window.confirm("清除已完成或失败的执行记录？")) return
        setBusy(true)
        try {
            const res: any = await jobApi.clear({ auth })
            toast.success(`已清空 ${res?.data?.deleted ?? 0} 条记录`)
            setSelected(null)
            await load()
        } catch (e: any) {
            toast.error(e?.message || "清空失败")
        } finally {
            setBusy(false)
        }
    }

    const runPending = async () => {
        setBusy(true)
        try {
            const res: any = await jobApi.runPending({ task_id: taskFilter === "all" ? undefined : taskFilter, auth })
            if (res?.success === false) throw new Error(res.message || "执行失败")
            if (!res?.data?.queued) {
                toast.info("没有新增任务，符合条件的订单可能已在队列中")
                await load(true)
                return
            }
            toast.success(`已排队 ${res?.data?.queued ?? 0} 个执行记录`)
            await load(true)
        } catch (e: any) {
            toast.error(e?.message || "执行失败")
        } finally {
            setBusy(false)
        }
    }

    const retryJob = async (id: string) => {
        setBusy(true)
        try {
            const res: any = await jobApi.retry({ id, auth })
            if (!res?.data?.ok) throw new Error(res?.message || "任务状态已变化，或同一订单已有该任务在排队")
            setStatus("all")
            toast.success("已排队，将从未完成的步骤继续")
            await load(true)
        } catch (error: any) {
            toast.error(error?.message || "重试失败")
        } finally {
            setBusy(false)
        }
    }

    const detail = jobs.find((j) => j.id === selected) || null
    const activeTasks = tasks.filter((t) => t.enabled)
    const totalPages = Math.max(1, Math.ceil(jobs.length / PAGE_SIZE))
    const safePage = Math.min(page, totalPages)
    const pagedJobs = jobs.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)

    const STATUS_PILL: Record<JobStatus, string> = {
        queued: "bg-amber-50 text-amber-700 border-amber-200",
        running: "bg-blue-50 text-blue-700 border-blue-200",
        succeeded: "bg-emerald-50 text-emerald-700 border-emerald-200",
        failed: "bg-red-50 text-red-700 border-red-200",
    }

    return (
        <div className="min-w-0 space-y-4 sm:space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                    <h1 className="text-xl font-semibold tracking-tight">自动化任务</h1>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-medium text-amber-700">
                            待处理 {summary.active}
                        </span>
                        <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-700">
                            成功 {summary.succeeded}
                        </span>
                        <span className="rounded-full border border-red-200 bg-red-50 px-2.5 py-0.5 font-medium text-red-700">
                            失败 {summary.failed}
                        </span>
                        <span className="text-muted-foreground">（仅拉取最近 100 条）</span>
                    </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:h-10">
                    <Button variant="outline" size="sm" disabled={busy} onClick={clearJobs}>
                        <Trash2 /> 清空记录
                    </Button>
                    <Button size="sm" disabled={busy || activeTasks.length === 0} onClick={runPending}>
                        <Play /> 立即执行
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => load()}>
                        <RefreshCw /> 刷新
                    </Button>
                </div>
            </div>

            <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 px-3 pb-3 sm:px-6">
                    <div className="text-sm font-medium">任务定义</div>
                    <Button size="sm" variant="outline" className="h-10 sm:h-8" onClick={() => setEditing({ ...EMPTY_DRAFT })}>
                        <Plus /> 新建任务
                    </Button>
                </CardHeader>
                <CardContent className="p-0">
                    <div className="divide-y lg:hidden">
                        {tasks.length === 0 && <p className="text-muted-foreground p-4 text-center text-sm">还没有任务，点「新建任务」添加</p>}
                        {tasks.map((task) => (
                            <div key={task.id} className="space-y-2 px-3 py-3 sm:px-6">
                                <div className="flex items-start justify-between gap-2">
                                    <button
                                        type="button"
                                        className="min-h-9 min-w-0 text-left text-sm font-medium [overflow-wrap:anywhere]"
                                        aria-pressed={taskFilter === task.id}
                                        onClick={() => setTaskFilter(task.id)}
                                    >
                                        {task.name}
                                    </button>
                                    <label className="text-muted-foreground flex min-h-9 shrink-0 items-center gap-1.5 text-xs">
                                        <input
                                            type="checkbox"
                                            checked={task.enabled}
                                            disabled={busy}
                                            aria-label={`启用 ${task.name}`}
                                            onChange={() => saveTask(draftOf({ ...task, enabled: !task.enabled }))}
                                        />
                                        {task.enabled ? "已启用" : "已停用"}
                                    </label>
                                </div>
                                {task.hooks.length > 0 && (
                                    <div className="flex flex-wrap gap-1">
                                        {task.hooks.map((hook, index) => (
                                            <Badge key={hook} variant="outline" className="max-w-full whitespace-normal">
                                                {index + 1}. {hookLabel(hook)}
                                            </Badge>
                                        ))}
                                    </div>
                                )}
                                <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                                    {task.triggers.length ? task.triggers.map(triggerLabel).join(" · ") : "仅手动"}
                                    {" · "}{task.schedule_minutes > 0 ? `每 ${task.schedule_minutes} 分钟` : "不轮询"}
                                </p>
                                <div className="flex flex-wrap justify-end gap-1">
                                    <Button size="sm" variant="ghost" className="h-10" onClick={() => setEditing(draftOf(task))}>
                                        <Pencil /> 编辑
                                    </Button>
                                    <Button size="sm" variant="ghost" className="h-10" aria-label={`删除任务 ${task.name}`} disabled={busy} onClick={() => deleteTask(task)}>
                                        <Trash2 />
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                    <div className="hidden lg:block">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-12"></TableHead>
                                <TableHead>任务</TableHead>
                                <TableHead>钩子</TableHead>
                                <TableHead>触发时机</TableHead>
                                <TableHead>定时</TableHead>
                                <TableHead className="w-32"></TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {tasks.length === 0 && (
                                <TableRow>
                                    <TableCell colSpan={6} className="text-muted-foreground py-8 text-center">
                                        还没有任务，点「新建任务」添加
                                    </TableCell>
                                </TableRow>
                            )}
                            {tasks.map((t) => (
                                <TableRow key={t.id} data-state={taskFilter === t.id ? "selected" : undefined}>
                                    <TableCell>
                                        <input
                                            type="checkbox"
                                            title={t.enabled ? "已启用" : "已停用"}
                                            checked={t.enabled}
                                            disabled={busy}
                                            onChange={() => saveTask(draftOf({ ...t, enabled: !t.enabled }))}
                                        />
                                    </TableCell>
                                    <TableCell>
                                        <button className="text-left hover:underline" onClick={() => setTaskFilter(t.id)}>
                                            {t.name}
                                        </button>
                                        {!t.enabled && <span className="text-muted-foreground ml-2 text-xs">已停用</span>}
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex flex-wrap gap-1">
                                            {t.hooks.length === 0 && <span className="text-muted-foreground text-xs">无</span>}
                                            {t.hooks.map((h, i) => (
                                                <Badge key={h} variant="outline">
                                                    {i + 1}. {hookLabel(h)}
                                                </Badge>
                                            ))}
                                        </div>
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex flex-wrap gap-1">
                                            {t.triggers.length === 0 && <span className="text-muted-foreground text-xs">仅手动</span>}
                                            {t.triggers.map((k) => (
                                                <Badge key={k} variant="secondary">
                                                    {triggerLabel(k)}
                                                </Badge>
                                            ))}
                                        </div>
                                    </TableCell>
                                    <TableCell className="text-muted-foreground whitespace-nowrap">
                                        {t.schedule_minutes > 0 ? `每 ${t.schedule_minutes} 分钟` : "不轮询"}
                                    </TableCell>
                                    <TableCell>
                                        <div className="flex gap-1">
                                            <Button size="sm" variant="ghost" onClick={() => setEditing(draftOf(t))}>
                                                <Pencil /> 编辑
                                            </Button>
                                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => deleteTask(t)}>
                                                <Trash2 />
                                            </Button>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                    </div>
                </CardContent>
            </Card>

            <div className="flex flex-wrap items-center gap-1 sm:gap-2 max-sm:[&>button]:h-10 max-sm:[&>button]:px-2">
                {FILTERS.map((f) => (
                    <Button
                        key={f.key}
                        size="sm"
                        variant={status === f.key ? "secondary" : "ghost"}
                        onClick={() => setStatus(f.key)}
                    >
                        {f.label}
                    </Button>
                ))}
                <span className="text-muted-foreground mx-1 text-xs">|</span>
                <Button size="sm" variant={taskFilter === "all" ? "secondary" : "ghost"} onClick={() => setTaskFilter("all")}>
                    全部任务
                </Button>
                {tasks.map((t) => (
                    <Button
                        key={t.id}
                        size="sm"
                        variant={taskFilter === t.id ? "secondary" : "ghost"}
                        onClick={() => setTaskFilter(t.id)}
                    >
                        {t.name}
                    </Button>
                ))}
            </div>

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
                <Card className="overflow-hidden">
                    <CardContent className="p-0">
                        <div className="divide-y lg:hidden">
                            {jobs.length === 0 && (
                                <p className="text-muted-foreground p-4 text-center text-sm">
                                    {loading ? "加载中…" : "还没有执行记录，点「立即执行」为尚未处理完的订单排队"}
                                </p>
                            )}
                            {pagedJobs.map((job) => {
                                const expanded = selected === job.id
                                return (
                                    <div key={job.id} className="space-y-2 px-3 py-3 sm:px-6">
                                        <div className="flex items-start gap-2">
                                            <Link to={`/orders/${job.order_id}`} className="text-primary flex min-h-9 min-w-0 flex-1 items-center text-sm font-medium [overflow-wrap:anywhere] hover:underline">
                                                {job.order_name || job.order_id}
                                            </Link>
                                            <span className={`inline-flex shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_PILL[job.status]}`}>
                                                {JOB_STATUS_LABEL[job.status]}
                                            </span>
                                        </div>
                                        <p className="text-muted-foreground text-xs [overflow-wrap:anywhere]">
                                            {job.task_name} · {job.status === "running" ? "处理中…" : job.stage || "未记录阶段"}
                                            {job.stage_changed ? " · 已推进" : ""}
                                        </p>
                                        <div className="text-muted-foreground flex flex-wrap justify-between gap-1 text-xs">
                                            <span>{job.action_gaps > 0 ? `待办 ${job.pending_gaps} · 需行动 ${job.action_gaps}` : job.pending_gaps > 0 ? `待办 ${job.pending_gaps}（自动处理中）` : "无待办"}</span>
                                            <span>{fmtTime(job.started_time)} · {fmtMs(job.duration_ms)}</span>
                                        </div>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-10 w-full"
                                            aria-expanded={expanded}
                                            onClick={() => setSelected(expanded ? null : job.id)}
                                        >
                                            {expanded ? "收起执行详情" : "查看执行详情"}
                                        </Button>
                                        {expanded && (
                                            <div className="space-y-3 rounded-md border p-3 text-sm">
                                                <JobRunDetails job={job} busy={busy} onRetry={retryJob} />
                                            </div>
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                        <div className="hidden lg:block">
                        <Table>
                            <TableHeader className="bg-muted/40">
                                <TableRow>
                                    <TableHead className="text-xs">任务</TableHead>
                                    <TableHead className="text-xs">订单</TableHead>
                                    <TableHead className="text-xs">状态</TableHead>
                                    <TableHead className="text-xs">当前阶段</TableHead>
                                    <TableHead className="text-xs">评估后</TableHead>
                                    <TableHead className="text-xs">触发</TableHead>
                                    <TableHead className="text-xs">开始</TableHead>
                                    <TableHead className="text-xs">耗时</TableHead>
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {loading && jobs.length === 0 && (
                                    <TableRow>
                                        <TableCell colSpan={8} className="text-muted-foreground py-10 text-center text-sm">
                                            加载中…
                                        </TableCell>
                                    </TableRow>
                                )}
                                {!loading && jobs.length === 0 && (
                                    <TableRow>
                                        <TableCell colSpan={8} className="text-muted-foreground py-10 text-center text-sm">
                                            还没有执行记录，点「立即执行」为尚未处理完的订单排队
                                        </TableCell>
                                    </TableRow>
                                )}
                                {pagedJobs.map((j) => (
                                    <TableRow
                                        key={j.id}
                                        className={`cursor-pointer text-xs transition-colors hover:bg-muted/40 ${selected === j.id ? "bg-primary/5" : ""}`}
                                        data-state={selected === j.id ? "selected" : undefined}
                                        onClick={() => setSelected(j.id)}
                                    >
                                        <TableCell className="py-2.5 font-medium">
                                            <button className="text-left hover:underline" onClick={() => setTaskFilter(j.task_id)}>
                                                {j.task_name}
                                            </button>
                                        </TableCell>
                                        <TableCell className="py-2.5">
                                            <Link
                                                to={`/orders/${j.order_id}`}
                                                className="text-primary font-medium hover:underline"
                                                onClick={(e) => e.stopPropagation()}
                                            >
                                                {j.order_name}
                                            </Link>
                                        </TableCell>
                                        <TableCell className="py-2.5">
                                            <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_PILL[j.status]}`}>
                                                {JOB_STATUS_LABEL[j.status]}
                                            </span>
                                        </TableCell>
                                        <TableCell className="py-2.5">
                                            {j.status === "running" ? (
                                                "处理中…"
                                            ) : (
                                                <span className={j.stage_changed ? "font-medium text-emerald-700" : "text-muted-foreground"}>
                                                    {j.stage || "-"}
                                                    {j.stage_changed ? " · 已推进" : ""}
                                                </span>
                                            )}
                                        </TableCell>
                                        <TableCell className="py-2.5">
                                            {j.pending_gaps === 0 && j.action_gaps === 0 ? (
                                                <span className="text-muted-foreground">无待办</span>
                                            ) : j.action_gaps > 0 ? (
                                                <span className="text-amber-700">待办 {j.pending_gaps} → 需行动 {j.action_gaps}</span>
                                            ) : (
                                                <span className="text-muted-foreground">待办 {j.pending_gaps}（自动处理中）</span>
                                            )}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground py-2.5">
                                            {j.trigger === "event" && j.trigger_event
                                                ? triggerLabel(j.trigger_event)
                                                : TRIGGER_LABEL[j.trigger]}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground py-2.5 whitespace-nowrap">
                                            {fmtTime(j.started_time)}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground py-2.5">{fmtMs(j.duration_ms)}</TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </Table>
                        </div>
                        {jobs.length > 0 && (
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2.5 text-xs sm:px-4">
                                <span className="text-muted-foreground">
                                    共 {jobs.length} 条记录 · 第 {safePage} / {totalPages} 页
                                </span>
                                <div className="flex items-center gap-1.5">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-10 px-2.5 text-xs lg:h-7"
                                        disabled={safePage <= 1}
                                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                                    >
                                        上一页
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-10 px-2.5 text-xs lg:h-7"
                                        disabled={safePage >= totalPages}
                                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                                    >
                                        下一页
                                    </Button>
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>

                <Card className="hidden min-w-0 lg:flex">
                    <CardHeader className="pb-3">
                        <div className="text-sm font-medium">执行详情</div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-sm">
                        {!detail && <p className="text-muted-foreground">选中一行查看各步骤结果</p>}
                        {detail && <JobRunDetails job={detail} busy={busy} onRetry={retryJob} />}
                    </CardContent>
                </Card>
            </div>

            <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
                {editing && (
                    <TaskEditor draft={editing} busy={busy} onClose={() => setEditing(null)} onSave={saveTask} />
                )}
            </Dialog>
        </div>
    )
}

function JobRunDetails({ job, busy, onRetry }: { job: JobDTO; busy: boolean; onRetry: (id: string) => Promise<void> }) {
    return (
        <>
        <div className="hidden min-w-0 items-start justify-between gap-2 lg:flex">
            <span>
                {job.task_name} · {job.order_name}
            </span>
            <Badge variant={STATUS_VARIANT[job.status]}>{JOB_STATUS_LABEL[job.status]}</Badge>
        </div>
        {job.steps.map((s) => (
            <div key={s.key} className="flex items-start gap-2">
                <Badge
                    variant={s.status === "failed" ? "destructive" : s.status === "skipped" ? "outline" : "secondary"}
                    className="mt-0.5"
                >
                    {s.status === "failed" ? "失败" : s.status === "skipped" ? "跳过" : "完成"}
                </Badge>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                        <span>{s.label}</span>
                        <span className="text-muted-foreground shrink-0 text-xs">{fmtMs(s.duration_ms)}</span>
                    </div>
                    {s.message && <p className="text-muted-foreground [overflow-wrap:anywhere]">{s.message}</p>}
                </div>
            </div>
        ))}
        {job.error && <p className="text-destructive [overflow-wrap:anywhere]">{job.error}</p>}
        {job.status === "failed" && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void onRetry(job.id)}>
                重试未完成步骤
            </Button>
        )}
        <p className="text-muted-foreground text-xs">
            {fmtTime(job.create_time)} 创建 · {fmtTime(job.finished_time)} 结束
        </p>
        </>
    )
}
