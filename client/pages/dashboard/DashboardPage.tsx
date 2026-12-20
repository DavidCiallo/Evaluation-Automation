import { ORDER_STAGE_LABEL, type OrderStageId } from "@/shared/modules/order/stage"
import { useCallback, useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import {
    Activity,
    Clock,
    Gauge,
    Inbox,
    ArrowUpRight,
    AlertTriangle,
    Radar,
    Loader2,
    CheckCircle2,
    Zap,
} from "lucide-react"

import {
    Card,
    CardHeader,
    CardTitle,
    CardDescription,
    CardContent,
} from "@/client/components/ui/card"
import { Badge } from "@/client/components/ui/badge"
import { Skeleton } from "@/client/components/ui/skeleton"
import { Button } from "@/client/components/ui/button"
import { toast } from "@/client/components/ui/sonner"
import { metricApi, configApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import { cn } from "@/client/lib/utils"

type Overview = {
    today_volume: number
    frt_avg_sec: number
    rate30: number
    pending_orders: number
}

type TrendPoint = { date: string; value: number }
type Agent = {
    agent_id: string
    agent_name: string
    frt_avg_sec: number
    art_avg_sec: number
    rate30: number
    conversations: number
    messages_handled: number
}
type Anomaly = {
    chat_id: string
    chat_name: string
    customer_name: string
    max_frt_sec: number
    last_msg_time: number
}

type OpsVisaAlert = {
    order_id: string
    order_name?: string
    visa_alert: string
}

type OpsUrgentAppointment = {
    order_id: string
    order_name?: string
    days_left: number
    actual_place?: string
    appointment_date?: string
}

type OpsStalledOrder = {
    order_id: string
    order_name?: string
    dwell_hours: number
    stage_id: OrderStageId
}

type OpsDigest = {
    visa_alerts?: OpsVisaAlert[]
    urgent_appointments?: OpsUrgentAppointment[]
    stalled_orders?: OpsStalledOrder[]
    done_events_24h?: number
    failed_events_24h?: number
    mail_bridge_error?: string | null
    pending_events?: number
    processing_events?: number
    oldest_pending_at?: number | null
    active_pipelines?: number
    bottleneck_counts?: Record<string, number>
}

const BOTTLENECK_STAGES: Array<{ label: string; keys: string[] }> = [
    { label: "待填表", keys: ["form_collection", "待填表", "pending_form", "waiting_form", "wait_form", "form_pending", "form"] },
    { label: "待回签", keys: ["info_confirmation", "待回签", "pending_sign", "waiting_sign", "wait_sign", "sign_pending", "sign"] },
    { label: "待约号", keys: ["待约号", "pending_appointment", "waiting_appointment", "wait_appointment", "appointment_pending", "appointment", "booking"] },
    { label: "待齐材料", keys: ["待齐材料", "pending_materials", "waiting_materials", "wait_materials", "materials_pending", "materials", "docs"] },
]

function getBottleneckCount(counts: Record<string, number> | undefined, keys: string[]): number {
    if (!counts) return 0
    for (const k of keys) {
        if (typeof counts[k] === "number" && Number.isFinite(counts[k])) {
            return counts[k]
        }
    }
    return 0
}

async function autoPost<T = any>(path: string, body: Record<string, any> = {}): Promise<T> {
    const auth = getAuth()
    const res = await fetch(`/api/automation${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", token: auth, Authorization: auth },
        body: JSON.stringify({ ...body, auth }),
    })
    const json = await res.json()
    if (!json?.success) throw new Error(json?.message || "请求失败")
    return json.data as T
}

function fmtSec(s: number): string {
    if (!s) return "—"
    const v = Math.round(s * 10) / 10
    if (v < 60) return `${v}s`
    const m = Math.floor(v / 60)
    const r = Math.round((v - m * 60) * 10) / 10
    return r ? `${m}m${r}s` : `${m}m`
}

export function DashboardPage() {
    const auth = getAuth()
    const [overview, setOverview] = useState<Overview | null>(null)
    const [trend, setTrend] = useState<TrendPoint[]>([])
    const [trendMetric, setTrendMetric] = useState<"frt" | "art" | "volume">("volume")
    const [trendRange, setTrendRange] = useState<"7d" | "30d">("7d")
    const [agents, setAgents] = useState<Agent[]>([])
    const [sort, setSort] = useState<"rate30" | "frt" | "art">("rate30")
    const [anomalies, setAnomalies] = useState<Anomaly[]>([])
    const [instantThreshold, setInstantThreshold] = useState(30)
    const [loading, setLoading] = useState(true)
    const [opsDigest, setOpsDigest] = useState<OpsDigest | null>(null)
    const [opsLoading, setOpsLoading] = useState(true)
    const [showAllAlerts, setShowAllAlerts] = useState(false)
    const [opsError, setOpsError] = useState(false)
    const [scanningSla, setScanningSla] = useState(false)
    const [scanEventId, setScanEventId] = useState<string | null>(null)
    const [scanState, setScanState] = useState<"pending" | "processing" | "unavailable">("pending")

    const maxTrend = useMemo(() => Math.max(1, ...trend.map((p) => p.value)), [trend])

    const loadOpsDigest = useCallback(async () => {
        setOpsLoading(true)
        setOpsError(false)
        try {
            const data = await autoPost<OpsDigest>("/ops-digest")
            if (!data) throw new Error("运营数据未返回")
            setOpsDigest(data)
        } catch (err) {
            setOpsError(true)
            console.error("[Dashboard] ops-digest error:", err)
        } finally {
            setOpsLoading(false)
        }
    }, [])

    useEffect(() => {
        void loadOpsDigest()
    }, [auth, loadOpsDigest])

    useEffect(() => {
        if (!scanEventId) return
        let cancelled = false
        let timer: ReturnType<typeof setTimeout> | undefined
        const poll = async () => {
            try {
                const { event } = await autoPost<{
                    event: { status: "pending" | "processing" | "done" | "failed"; error?: string }
                }>("/event-status", { id: scanEventId })
                if (cancelled) return
                if (event.status === "done" || event.status === "failed") {
                    setScanEventId(null)
                    setScanningSla(false)
                    if (event.status === "done") toast.success("SLA 巡检已完成")
                    else toast.error(event.error || "SLA 巡检失败")
                    void loadOpsDigest()
                    return
                }
                setScanState(event.status)
            } catch {
                if (!cancelled) setScanState("unavailable")
            }
            if (!cancelled) timer = setTimeout(poll, 3000)
        }
        void poll()
        return () => { cancelled = true; clearTimeout(timer) }
    }, [scanEventId, loadOpsDigest])

    const handleRunScan = async () => {
        if (scanningSla) return
        setScanningSla(true)
        setScanState("pending")
        try {
            const now = Date.now()
            const { event } = await autoPost<{ event: { id: string } }>("/emit", {
                type: "sla.scan_requested",
                source: "dashboard-ui",
                payload: { ts: now },
                dedupe_key: "dashboard_sla_" + now,
            })
            if (!event?.id) throw new Error("未收到巡检任务编号")
            setScanEventId(event.id)
        } catch (err: any) {
            setScanningSla(false)
            toast.error(err?.message || "触发巡检失败")
        }
    }

    const visaAlerts = opsDigest?.visa_alerts ?? []
    const urgentAppointments = opsDigest?.urgent_appointments ?? []
    const stalledOrders = opsDigest?.stalled_orders ?? []
    const urgentTotal = urgentAppointments.length + visaAlerts.length
    const visibleStalledOrders = stalledOrders.slice(0, 6)
    const alertCount = urgentTotal + visibleStalledOrders.length
    const doneEvents24h = opsError ? "—" : opsDigest?.done_events_24h ?? 0
    const failedEvents24h = opsDigest?.failed_events_24h ?? 0
    const activePipelines = opsError ? "—" : opsDigest?.active_pipelines ?? 0

    useEffect(() => {
        let cancelled = false
        async function load() {
            setLoading(true)
            try {
                const [ov, tr, lb, an, cfg] = await Promise.all([
                    metricApi.overview({ range: "7d", auth }),
                    metricApi.trend({ range: trendRange, metric: trendMetric, auth }),
                    metricApi.leaderboard({ range: "7d", sort, auth }),
                    metricApi.anomalies({ range: "7d", threshold: 300, auth }),
                    configApi.get({ auth }),
                ])
                if (cancelled) return
                setOverview((ov as any)?.data || null)
                setTrend(((tr as any)?.data?.points) as TrendPoint[] || [])
                setAgents(((lb as any)?.data?.agents) as Agent[] || [])
                setAnomalies(((an as any)?.data?.anomalies) as Anomaly[] || [])
                const thr = Number((cfg as any)?.data?.rate30_threshold_sec)
                if (Number.isFinite(thr) && thr > 0) setInstantThreshold(thr)
            } catch (err) {
                console.error("[Dashboard] API error:", err)
            } finally {
                if (!cancelled) setLoading(false)
            }
        }
        load()
        return () => { cancelled = true }
    }, [auth, trendRange, trendMetric, sort])

    return (
        <div className="min-w-0 space-y-4 sm:space-y-6">
            <div className="grid grid-cols-2 gap-2 sm:gap-4 lg:grid-cols-4">
                <KpiCard
                    title="今日咨询量"
                    value={overview ? String(overview.today_volume) : undefined}
                    icon={Activity}
                    hint="客户消息总数"
                />
                <KpiCard
                    title="平均首次响应"
                    value={overview ? fmtSec(overview.frt_avg_sec) : undefined}
                    icon={Clock}
                    hint="7天平均 FRT"
                />
                <KpiCard
                    title="即时应答率"
                    value={overview ? `${overview.rate30}%` : undefined}
                    icon={Gauge}
                    hint={`≤${instantThreshold}s 内应答 · 7天平均`}
                />
                <KpiCard
                    title="待处理订单"
                    value={overview ? String(overview.pending_orders) : undefined}
                    icon={Inbox}
                    hint="未完结或取消的订单"
                />
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <Card>
                    <CardHeader className="px-4 pb-3 sm:px-6">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                                <CardTitle className="text-base">订单 SLA 预警与急单</CardTitle>
                                <Badge
                                    variant={urgentTotal > 0 ? "destructive" : "secondary"}
                                    className="shrink-0"
                                >
                                    {urgentTotal}
                                </Badge>
                            </div>
                            <Button
                                size="sm"
                                variant="outline"
                                className="h-10 shrink-0 gap-1.5 text-xs sm:h-8"
                                onClick={handleRunScan}
                                disabled={scanningSla}
                            >
                                {scanningSla ? (
                                    <Loader2 className="size-3.5 animate-spin" />
                                ) : (
                                    <Radar className="size-3.5" />
                                )}
                                {!scanningSla ? "立即巡检" : scanState === "processing" ? "巡检执行中" : scanState === "unavailable" ? "正在重连" : "巡检排队中"}
                            </Button>
                        </div>
                        <CardDescription>使馆预警、临期递签与滞留订单实时雷达</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 px-4 sm:max-h-72 sm:overflow-y-auto sm:px-6">
                        {opsLoading && !opsDigest ? (
                            <>
                                <Skeleton className="h-11 w-full" />
                                <Skeleton className="h-11 w-full" />
                                <Skeleton className="h-11 w-full" />
                            </>
                        ) : opsError ? (
                            <div className="flex items-center justify-between gap-2 rounded-md border p-3 text-sm">
                                <span>运营数据加载失败</span>
                                <Button size="sm" variant="outline" onClick={() => void loadOpsDigest()}>重试</Button>
                            </div>
                        ) : visaAlerts.length > 0 || urgentAppointments.length > 0 || stalledOrders.length > 0 ? (
                            <>
                                {visaAlerts.map((item, idx) => {
                                    const alertText = item.visa_alert
                                    return (
                                        <Link
                                            key={`va-${item.order_id}-${idx}`}
                                            to={`/orders/${item.order_id}`}
                                            className={cn("hover:bg-accent flex min-h-12 items-center gap-2.5 rounded-md border border-red-200/70 bg-red-50/40 px-3 py-2 text-sm transition-colors dark:border-red-900/50 dark:bg-red-950/20", !showAllAlerts && idx >= 4 && "max-sm:hidden")}
                                        >
                                            <span className="inline-flex shrink-0 items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/60 dark:text-red-300">
                                                使馆预警
                                            </span>
                                            <div className="min-w-0 flex-1">
                                                <p className="[overflow-wrap:anywhere] font-medium sm:truncate">{item.order_name || item.order_id}</p>
                                                {alertText && (
                                                    <p className="text-muted-foreground [overflow-wrap:anywhere] text-xs sm:truncate">{alertText}</p>
                                                )}
                                            </div>
                                            <ArrowUpRight className="text-muted-foreground size-4 shrink-0" />
                                        </Link>
                                    )
                                })}
                                {urgentAppointments.map((item, idx) => {
                                    const isCritical = item.days_left <= 1
                                    return (
                                        <Link
                                            key={`ua-${item.order_id}-${idx}`}
                                            to={`/orders/${item.order_id}`}
                                            className={cn("hover:bg-accent flex min-h-12 items-center gap-2.5 rounded-md border px-3 py-2 text-sm transition-colors", !showAllAlerts && visaAlerts.length + idx >= 4 && "max-sm:hidden")}
                                        >
                                            <span
                                                className={
                                                    isCritical
                                                        ? "inline-flex shrink-0 items-center rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-700 dark:bg-red-900/60 dark:text-red-300"
                                                        : "inline-flex shrink-0 items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/60 dark:text-amber-300"
                                                }
                                            >
                                                距递签 {item.days_left} 天
                                            </span>
                                            <div className="min-w-0 flex-1">
                                                <p className="[overflow-wrap:anywhere] font-medium sm:truncate">{item.order_name || item.order_id}</p>
                                                {item.actual_place && (
                                                    <p className="text-muted-foreground [overflow-wrap:anywhere] text-xs sm:truncate">{item.actual_place}</p>
                                                )}
                                            </div>
                                            <ArrowUpRight className="text-muted-foreground size-4 shrink-0" />
                                        </Link>
                                    )
                                })}
                                {visibleStalledOrders.map((item, idx) => (
                                <Link
                                    key={`st-${item.order_id}-${idx}`}
                                    to={`/orders/${item.order_id}`}
                                    className={cn("hover:bg-accent flex min-h-12 items-center gap-2.5 rounded-md border px-3 py-2 text-sm transition-colors", !showAllAlerts && urgentTotal + idx >= 4 && "max-sm:hidden")}
                                >
                                    <span className="inline-flex shrink-0 items-center rounded-full bg-amber-100/80 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-zinc-800 dark:text-amber-300">
                                        滞留 {item.dwell_hours > 48 ? `${Math.floor(item.dwell_hours / 24)} 天` : `${item.dwell_hours} 小时`}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <p className="[overflow-wrap:anywhere] font-medium sm:truncate">{item.order_name || item.order_id}</p>
                                        {item.stage_id && (
                                            <p className="text-muted-foreground truncate text-xs">
                                                {ORDER_STAGE_LABEL[item.stage_id] || item.stage_id}
                                            </p>
                                        )}
                                    </div>
                                    <ArrowUpRight className="text-muted-foreground size-4 shrink-0" />
                                </Link>
                            ))}
                            {alertCount > 4 && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    className="h-10 w-full sm:hidden"
                                    aria-expanded={showAllAlerts}
                                    onClick={() => setShowAllAlerts((previous) => !previous)}
                                >
                                    {showAllAlerts ? "收起预警" : `查看其余 ${alertCount - 4} 条预警`}
                                </Button>
                            )}
                            </>
                        ) : (
                            <div className="flex flex-col items-center justify-center gap-1.5 rounded-md border border-emerald-200/70 bg-emerald-50/40 py-8 text-center dark:border-emerald-900/50 dark:bg-emerald-950/20">
                                <CheckCircle2 className="size-6 text-emerald-600 dark:text-emerald-400" />
                                <p className="text-sm font-medium text-emerald-700 dark:text-emerald-300">
                                    当前无紧急预警订单
                                </p>
                            </div>
                        )}
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader className="px-4 pb-3 sm:px-6">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <CardTitle className="flex items-center gap-1.5 text-base">
                                <Zap className="text-primary size-4 shrink-0" />
                                自动化引擎健康
                            </CardTitle>
                            <Link
                                to="/automation"
                                className="text-primary shrink-0 text-xs font-medium hover:underline"
                            >
                                进入控制台 →
                            </Link>
                        </div>
                        <CardDescription>事件总线运行态与订单阶段瓶颈快览</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                        {opsDigest && !opsError && (
                            <Link to="/automation" className="text-muted-foreground hover:text-foreground flex flex-wrap gap-x-3 gap-y-1 text-xs">
                                <span>排队 {opsDigest.pending_events ?? 0}</span>
                                <span>执行中 {opsDigest.processing_events ?? 0}</span>
                                {opsDigest.oldest_pending_at && (
                                    <span>最早入队 {new Date(opsDigest.oldest_pending_at).toLocaleString("zh-CN", { hour12: false })}</span>
                                )}
                            </Link>
                        )}
                        {opsDigest?.mail_bridge_error && (
                            <p className="rounded-md border border-amber-300 px-3 py-2 text-sm">{opsDigest.mail_bridge_error}</p>
                        )}
                        <div className="grid grid-cols-3 gap-1.5 sm:gap-3">
                            <div className="min-w-0 rounded-md border p-2 sm:p-3">
                                <p className="text-muted-foreground text-xs">24h 已处理事件</p>
                                {opsLoading && !opsDigest ? (
                                    <Skeleton className="mt-1.5 h-7 w-12" />
                                ) : (
                                    <p className="mt-1 text-2xl font-semibold">{doneEvents24h}</p>
                                )}
                            </div>
                            <div
                                className={
                                    failedEvents24h > 0
                                        ? "rounded-md border border-red-200 bg-red-50/60 p-3 dark:border-red-900/60 dark:bg-red-950/30"
                                        : "rounded-md border p-3"
                                }
                            >
                                <p
                                    className={
                                        failedEvents24h > 0
                                            ? "text-xs font-medium text-red-700 dark:text-red-300"
                                            : "text-muted-foreground text-xs"
                                    }
                                >
                                    24h 失败事件
                                </p>
                                {opsLoading && !opsDigest ? (
                                    <Skeleton className="mt-1.5 h-7 w-12" />
                                ) : (
                                    <p
                                        className={
                                            failedEvents24h > 0
                                                ? "mt-1 text-2xl font-semibold text-red-600 dark:text-red-400"
                                                : "mt-1 text-2xl font-semibold"
                                        }
                                    >
                                        {opsError ? "—" : failedEvents24h}
                                    </p>
                                )}
                            </div>
                            <div className="min-w-0 rounded-md border p-2 sm:p-3">
                                <p className="text-muted-foreground text-xs">运行中流水线</p>
                                {opsLoading && !opsDigest ? (
                                    <Skeleton className="mt-1.5 h-7 w-12" />
                                ) : (
                                    <p className="mt-1 text-2xl font-semibold">{activePipelines}</p>
                                )}
                            </div>
                        </div>

                        <div>
                            <p className="text-muted-foreground mb-2 text-xs font-medium">阶段瓶颈快览</p>
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                {BOTTLENECK_STAGES.map((stage) => {
                                    const count = getBottleneckCount(opsDigest?.bottleneck_counts, stage.keys)
                                    return (
                                        <Link
                                            key={stage.label}
                                            to="/orders"
                                            className="hover:bg-accent flex flex-col items-center justify-center rounded-md border px-2 py-2.5 text-center transition-colors"
                                        >
                                            {opsLoading && !opsDigest ? (
                                                <Skeleton className="h-6 w-8" />
                                            ) : (
                                                <span className="text-lg font-semibold leading-tight">{opsError ? "—" : count}</span>
                                            )}
                                            <span className="text-muted-foreground mt-0.5 text-xs">{stage.label}</span>
                                        </Link>
                                    )
                                })}
                            </div>
                        </div>
                    </CardContent>
                </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-3">
                <Card className="min-w-0 lg:col-span-2">
                    <CardHeader>
                        <CardTitle>趋势</CardTitle>
                        <CardDescription>近 {trendRange === "30d" ? "30 天" : "7 天"} 数据变化</CardDescription>
                        <div className="mt-2 flex flex-wrap gap-2">
                            {(["volume", "frt", "art"] as const).map((m) => (
                                <Badge
                                    key={m}
                                    variant={trendMetric === m ? "default" : "outline"}
                                    className="cursor-pointer"
                                    onClick={() => setTrendMetric(m)}
                                >
                                    {m === "volume" ? "咨询量" : m === "frt" ? "首次响应(s)" : "平均响应(s)"}
                                </Badge>
                            ))}
                            <div className="ml-auto flex gap-2">
                                {(["7d", "30d"] as const).map((r) => {
                                    const disabled = r === "30d"
                                    return (
                                        <Badge
                                            key={r}
                                            variant={trendRange === r ? "default" : "outline"}
                                            className={disabled ? "cursor-not-allowed opacity-40" : "cursor-pointer"}
                                            onClick={() => !disabled && setTrendRange(r)}
                                        >
                                            {r === "7d" ? "7 天" : "30 天"}
                                        </Badge>
                                    )
                                })}
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="flex min-w-0 flex-1 flex-col px-4 sm:px-6">
                        <div className="flex min-h-48 flex-1 gap-1 sm:min-h-80 sm:gap-2">
                            {trend.length === 0 ? (
                                <Skeleton className="h-full w-full" />
                            ) : (
                                trend.map((p, i) => {
                                    const label = trendMetric === "volume"
                                        ? String(p.value)
                                        : fmtSec(p.value)
                                    return (
                                        <div key={i} className="group flex min-w-0 flex-1 flex-col items-center gap-1">
                                            <div className="flex w-full flex-1 items-end">
                                                <div
                                                    className="bg-primary/80 hover:bg-primary relative w-full rounded-t-md transition-all"
                                                    style={{ height: `${(p.value / maxTrend) * 100}%`, minHeight: 2 }}
                                                >
                                                    <div className="pointer-events-none absolute bottom-full hidden sm:block left-1/2 z-10 -translate-x-1/2 rounded bg-foreground px-2 py-1 text-xs text-background opacity-0 transition-opacity group-hover:opacity-100 whitespace-nowrap mb-1">
                                                        {p.date} · {label}
                                                    </div>
                                                </div>
                                            </div>
                                            <span className="text-muted-foreground w-full truncate text-center text-[9px] sm:text-[10px]" title={p.date}><span className="sm:hidden">{p.date.slice(-5)}</span><span className="hidden sm:inline">{p.date}</span></span>
                                        </div>
                                    )
                                })
                            )}
                        </div>
                    </CardContent>
                </Card>

                <Card>
                    <CardHeader>
                        <CardTitle>异常预警</CardTitle>
                        <CardDescription>首响 &gt; 5 分钟的会话</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2 px-4 sm:h-80 sm:overflow-y-auto sm:px-6">
                        {anomalies.length === 0 && !loading && (
                            <p className="text-muted-foreground text-sm">无异常</p>
                        )}
                        {anomalies.length === 0 && loading && (
                            <Skeleton className="h-12 w-full" />
                        )}
                        {anomalies.slice(0, 8).map((a, i) => (
                            <Link
                                key={i}
                                to={`/workbench`}
                                className="hover:bg-accent flex items-center gap-3 rounded-md border p-2 text-sm"
                            >
                                <AlertTriangle className="text-destructive size-4 shrink-0" />
                                <div className="min-w-0 flex-1">
                                    <p className="truncate font-medium">{a.chat_name}</p>
                                    <p className="text-muted-foreground truncate text-xs">
                                        {a.customer_name} · 最大首响 {fmtSec(a.max_frt_sec)}
                                    </p>
                                </div>
                            </Link>
                        ))}
                    </CardContent>
                </Card>
            </div>

            <Card>
                <CardHeader>
                    <CardTitle>客服排行榜</CardTitle>
                    <CardDescription>基于 7 天数据</CardDescription>
                    <div className="mt-2 flex flex-wrap gap-2">
                        {(["rate30", "frt", "art"] as const).map((s) => (
                            <Badge
                                key={s}
                                variant={sort === s ? "default" : "outline"}
                                className="cursor-pointer"
                                onClick={() => setSort(s)}
                            >
                                {s === "rate30" ? "按即时应答率" : s === "frt" ? "按 FRT 升序" : "按 ART 升序"}
                            </Badge>
                        ))}
                    </div>
                </CardHeader>
                <CardContent className="px-4 sm:px-6">
                    <div className="space-y-2 sm:hidden">
                        {agents.length === 0 && (
                            loading ? <Skeleton className="h-20 w-full" /> : <p className="text-muted-foreground py-4 text-center text-sm">暂无数据</p>
                        )}
                        {agents.map((agent, index) => (
                            <div key={agent.agent_id} className="space-y-2 rounded-md border p-3">
                                <div className="flex items-start gap-2">
                                    <span className="text-muted-foreground shrink-0 text-xs">{index + 1}.</span>
                                    <span className="min-w-0 flex-1 text-sm font-medium [overflow-wrap:anywhere]">{agent.agent_name}</span>
                                    <Badge variant={agent.rate30 >= 80 ? "default" : agent.rate30 >= 50 ? "secondary" : "destructive"}>
                                        即时 {agent.rate30}%
                                    </Badge>
                                </div>
                                <dl className="grid grid-cols-2 gap-x-2 gap-y-1 text-xs">
                                    <div className="flex flex-wrap gap-x-1"><dt className="text-muted-foreground">FRT</dt><dd>{fmtSec(agent.frt_avg_sec)}</dd></div>
                                    <div className="flex flex-wrap gap-x-1"><dt className="text-muted-foreground">ART</dt><dd>{fmtSec(agent.art_avg_sec)}</dd></div>
                                    <div className="flex flex-wrap gap-x-1"><dt className="text-muted-foreground">会话</dt><dd>{agent.conversations}</dd></div>
                                    <div className="flex flex-wrap gap-x-1"><dt className="text-muted-foreground">回复</dt><dd>{agent.messages_handled}</dd></div>
                                </dl>
                            </div>
                        ))}
                    </div>
                    <div className="hidden overflow-x-auto sm:block">
                        <table className="w-full text-sm">
                            <thead>
                                <tr className="text-muted-foreground border-b text-left">
                                    <th className="py-2 pr-3">#</th>
                                    <th className="py-2 pr-3">客服</th>
                                    <th className="py-2 pr-3">FRT</th>
                                    <th className="py-2 pr-3">ART</th>
                                    <th className="py-2 pr-3">即时应答率</th>
                                    <th className="py-2 pr-3">会话数</th>
                                    <th className="py-2 pr-3">回复数</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loading && agents.length === 0 &&
                                    Array.from({ length: 5 }).map((_, i) => (
                                        <tr key={i}>
                                            <td colSpan={7}>
                                                <Skeleton className="h-8 w-full" />
                                            </td>
                                        </tr>
                                    ))}
                                {!loading && agents.length === 0 && (
                                    <tr>
                                        <td colSpan={7} className="text-muted-foreground py-6 text-center">
                                            暂无数据
                                        </td>
                                    </tr>
                                )}
                                {agents.map((a, i) => (
                                    <tr key={a.agent_id} className="border-b last:border-0">
                                        <td className="py-2 pr-3">{i + 1}</td>
                                        <td className="py-2 pr-3 font-medium">{a.agent_name}</td>
                                        <td className="py-2 pr-3">{fmtSec(a.frt_avg_sec)}</td>
                                        <td className="py-2 pr-3">{fmtSec(a.art_avg_sec)}</td>
                                        <td className="py-2 pr-3">
                                            <Badge variant={a.rate30 >= 80 ? "default" : a.rate30 >= 50 ? "secondary" : "destructive"}>
                                                {a.rate30}%
                                            </Badge>
                                        </td>
                                        <td className="py-2 pr-3">{a.conversations}</td>
                                        <td className="py-2 pr-3">{a.messages_handled}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>快速操作</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-3">
                    <Button asChild>
                        <Link to="/workbench">
                            打开工作台 <ArrowUpRight className="size-4" />
                        </Link>
                    </Button>
                    <Button variant="outline" asChild>
                        <Link to="/orders">客户进程</Link>
                    </Button>
                </CardContent>
            </Card>
        </div>
    )
}

function KpiCard({
    title,
    value,
    icon: Icon,
    hint,
}: {
    title: string
    value?: string
    icon: React.ComponentType<{ className?: string }>
    hint?: string
}) {
    return (
        <Card className="min-w-0 gap-0 py-3 sm:gap-6 sm:py-6">
            <CardHeader className="px-3 sm:px-6">
                <div className="flex items-center justify-between">
                    <CardDescription className="text-xs sm:text-sm">{title}</CardDescription>
                    <div className="bg-muted text-muted-foreground flex size-6 shrink-0 items-center sm:size-8 justify-center rounded-md">
                        <Icon className="size-4" />
                    </div>
                </div>
                <CardTitle className="text-xl tabular-nums sm:text-3xl">
                    {value === undefined ? <Skeleton className="h-9 w-16" /> : value}
                </CardTitle>
                {hint && <p className="text-muted-foreground text-xs">{hint}</p>}
            </CardHeader>
            <CardContent className="hidden sm:block" />
        </Card>
    )
}
