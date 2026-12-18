import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { AlertTriangle, Filter, Loader2, Users } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"

import {
    Card,
    CardHeader,
    CardContent,
} from "@/client/components/ui/card"
import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { Skeleton } from "@/client/components/ui/skeleton"
import { orderApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import type { OrderDTO } from "../../../shared/modules/order/order.entity"
import { AGENT_OPTIONS } from "../../../shared/modules/case/case.entity"
import { VISA_TYPES } from "../../../shared/modules/order/visa"
import { ORDER_STAGES, type OrderStageId } from "../../../shared/modules/order/stage"
import { OrderStageBar, fmtDuration, fmtStamp, timeScaleMsPerPercent } from "./StageBar"
import { ensureClientPluginsRegistered } from "./plugins/index"
import { getEnabledClientOrderPlugins } from "./plugin-registry"
import { CountryFlag, placeToIso, placeToCountryLabel } from "@/client/components/CountryFlag"
import { STANDARD_PLUGIN_ID, orderDisplayTitle, type StandardPluginData } from "../../../shared/modules/order/plugins/standard.manifest"

ensureClientPluginsRegistered()

const STATUS_TABS: Array<{ key: string; label: string }> = [
    { key: "active", label: "在办" },
    { key: "cancelled", label: "已取消" },
    { key: "all", label: "全部" },
]

const BOTTLENECK_FILTERS: Array<{ id: OrderStageId; label: string }> = [
    { id: "form_collection", label: "待填表" },
    { id: "info_confirmation", label: "待回签" },
    { id: "appointment", label: "待约号" },
    { id: "materials", label: "待齐材料" },
]

type BatchActionKey = "auto_bind_forms" | "auto_allocate_accounts" | "auto_init_materials" | "sync_visa_status"

const BATCH_ACTIONS: Array<{ key: BatchActionKey; label: string }> = [
    { key: "auto_bind_forms", label: "批量绑表" },
    { key: "auto_allocate_accounts", label: "批量分号" },
    { key: "auto_init_materials", label: "批量初始化材料" },
    { key: "sync_visa_status", label: "批量同步签证邮件" },
]

type ViewMode = "card" | "stage" | "time"

const VIEW_TABS: Array<{ key: ViewMode; label: string; hint: string }> = [
    { key: "card", label: "卡片", hint: "每单一卡片，看单子本身" },
    { key: "stage", label: "阶段", hint: "每单一一行，横向对比各单进度与卡点" },
    { key: "time", label: "时间", hint: "每单一一行，看各阶段花了多久（最慢的一步铺满）" },
]

interface SavedFilters {
    status: string
    agents: string[]
    visaTypes: string[]
    stages: string[]
    view: ViewMode
}

const FILTER_STORAGE_KEY = "orders.filters.v1"

const DEFAULT_FILTERS: SavedFilters = { status: "active", agents: [], visaTypes: [], stages: [], view: "card" }

function loadFilters(): SavedFilters {
    try {
        const raw = localStorage.getItem(FILTER_STORAGE_KEY)
        if (!raw) return DEFAULT_FILTERS
        const p = JSON.parse(raw)
        return {
            status: STATUS_TABS.some((t) => t.key === p?.status) ? p.status : DEFAULT_FILTERS.status,
            agents: Array.isArray(p?.agents) ? p.agents.filter((x: any) => typeof x === "string") : [],
            visaTypes: Array.isArray(p?.visaTypes) ? p.visaTypes.filter((x: any) => typeof x === "string") : [],
            stages: Array.isArray(p?.stages) ? p.stages.filter((x: any) => typeof x === "string") : [],
            view: VIEW_TABS.some((t) => t.key === p?.view) ? p.view : DEFAULT_FILTERS.view,
        }
    } catch {
        return DEFAULT_FILTERS
    }
}

function saveFilters(f: SavedFilters) {
    try {
        localStorage.setItem(FILTER_STORAGE_KEY, JSON.stringify(f))
    } catch {
    }
}

function stageLabelOf(o: OrderDTO): string | null {
    return (o.stages || []).find((s) => s.state === "ready")?.label || null
}

function parseDateFromPlace(text: string): number | null {
    const m = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/)
    if (!m) return null
    const y = Number(m[1])
    const mo = Number(m[2])
    const d = Number(m[3])
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
    const dt = new Date(y, mo - 1, d)
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
    return dt.getTime()
}

function orderUrgency(o: OrderDTO): { label: string; severe: boolean } | null {
    if (o.cancelled_at || o.stages_done) return null
    const std = (o.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData
    const matStage = (o.stages || []).find((s) => s.id === "materials")
    const materialsDone = matStage
        ? matStage.state === "done" || matStage.state === "skipped"
        : Boolean(std.materials_ready_at)

    if (!materialsDone) {
        const placeTexts: string[] = []
        if (typeof (o as any).actual_place === "string") placeTexts.push((o as any).actual_place)
        if (Array.isArray((o as any).accounts)) {
            for (const a of (o as any).accounts) {
                if (typeof a?.actual_place === "string") placeTexts.push(a.actual_place)
            }
        }
        const apptStage = (o.stages || []).find((s) => s.id === "appointment")
        if (apptStage) {
            for (const r of apptStage.requirements || []) {
                if (r.detail) placeTexts.push(r.detail)
            }
        }
        const now = new Date()
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
        let minDays: number | null = null
        for (const text of placeTexts) {
            const ts = parseDateFromPlace(text)
            if (ts == null) continue
            const diffDays = Math.round((ts - todayStart) / 86400_000)
            if (diffDays >= 0 && diffDays <= 5) {
                if (minDays === null || diffDays < minDays) minDays = diffDays
            }
        }
        if (minDays !== null) {
            return {
                label: minDays === 0 ? "今日递签·材料未齐" : `距递签 ${minDays} 天·材料未齐`,
                severe: minDays <= 2,
            }
        }
    }

    const hasSla = (o.remarks || []).some((r) => (r.content || "").includes("[SLA 预警"))
    if (hasSla) {
        return { label: "SLA 预警", severe: true }
    }
    return null
}

function orderDepartureCountry(o: OrderDTO): string {
    const std = (o.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData
    const customers = std.draft?.customers || std.confirmed?.customers || []
    const dep = customers.map((c) => String(c.departure || "").trim()).find(Boolean)
    return dep ? placeToCountryLabel(dep) : ""
}

function orderTargetCountries(o: OrderDTO): string[] {
    const std = (o.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData
    const activeTracks = (std.country_tracks || []).filter((t) => t.status !== "archived").map((t) => t.country).filter(Boolean)
    if (activeTracks.length > 0) return [...new Set(activeTracks)]
    const customers = std.draft?.customers || std.confirmed?.customers || []
    const dests = customers.map((c) => String(c.destination || "").trim()).filter(Boolean)
    if (dests.length > 0) return [...new Set(dests)]
    if (o.visa_type === "fr") return ["法国"]
    if (o.visa_type === "es") return ["西班牙"]
    if (o.order_name && placeToIso(o.order_name)) return [o.order_name]
    return []
}

const APP_BADGE_CLASS: Record<string, string> = {
    approved: "border-emerald-500/60 bg-emerald-500/10 text-emerald-600",
    refused: "border-destructive/60 bg-destructive/10 text-destructive",
    cancelled: "border-destructive/60 bg-destructive/10 text-destructive",
    withdrawn: "border-amber-500/60 bg-amber-500/10 text-amber-600",
}

function MultiSelect({
    label,
    options,
    selected,
    onChange,
    width = "w-56",
}: {
    label: string
    options: Array<{ value: string; label: string }>
    selected: string[]
    onChange: (next: string[]) => void
    width?: string
}) {
    const [open, setOpen] = useState(false)
    const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v])
    const names = options.filter((o) => selected.includes(o.value)).map((o) => o.label)
    const summary = selected.length === 0 ? "全部" : names.length <= 2 ? names.join("、") : `已选 ${names.length} 项`

    return (
        <div className="relative">
            <Button variant="outline" size="sm" className={width} onClick={() => setOpen((o) => !o)}>
                <span className="truncate">
                    {label}：{summary}
                </span>
            </Button>
            {open && (
                <>
                    <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
                    <div className="bg-popover absolute right-0 z-50 mt-1 max-h-72 w-56 overflow-auto rounded-md border p-2 shadow-md">
                        <div className="mb-1 flex items-center justify-between px-1">
                            <span className="text-muted-foreground text-xs">{label}</span>
                            {selected.length > 0 && (
                                <button
                                    type="button"
                                    className="text-muted-foreground hover:text-foreground text-xs"
                                    onClick={() => onChange([])}
                                >
                                    清空
                                </button>
                            )}
                        </div>
                        {options.map((o) => (
                            <label
                                key={o.value}
                                className="hover:bg-muted flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm"
                            >
                                <input
                                    type="checkbox"
                                    className="accent-primary size-3.5"
                                    checked={selected.includes(o.value)}
                                    onChange={() => toggle(o.value)}
                                />
                                <span className="truncate">{o.label}</span>
                            </label>
                        ))}
                    </div>
                </>
            )}
        </div>
    )
}

export function OrdersPage() {
    const auth = getAuth()
    const saved = useMemo(loadFilters, [])
    const [status, setStatus] = useState(saved.status)
    const [agents, setAgents] = useState<string[]>(saved.agents)
    const [visaTypes, setVisaTypes] = useState<string[]>(saved.visaTypes)
    const [stages, setStages] = useState<string[]>(saved.stages)
    const [customer, setCustomer] = useState("")
    const [page, setPage] = useState(1)
    const [orders, setOrders] = useState<OrderDTO[]>([])
    const [total, setTotal] = useState(0)
    const [typeCounts, setTypeCounts] = useState<Record<string, number>>({})
    const [loading, setLoading] = useState(true)
    const [view, setView] = useState<ViewMode>(saved.view)
    const [urgentOnly, setUrgentOnly] = useState(false)
    const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
    const [batchRunning, setBatchRunning] = useState<BatchActionKey | null>(null)
    const needsStages = view !== "card" || urgentOnly

    useEffect(() => {
        saveFilters({ status, agents, visaTypes, stages, view })
    }, [status, agents, visaTypes, stages, view])

    const load = async () => {
        setLoading(true)
        try {
            const res: any = await orderApi.list({
                page,
                status,
                customer,
                agent_ids: agents,
                visa_types: visaTypes,
                stages,
                with_stages: needsStages,
                with_counts: true,
                auth,
            })
            setOrders((res?.data?.list as OrderDTO[]) || [])
            setTotal(res?.data?.total || 0)
            setTypeCounts((res?.data?.visa_type_counts as Record<string, number>) || {})
        } catch (e: any) {
            toast.error(`加载失败: ${e?.message || ""}`)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        load()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [page, status, view, agents, visaTypes, stages, urgentOnly])

    const totalPages = useMemo(() => Math.max(1, Math.ceil(total / 20)), [total])
    const typeOptions = useMemo(
        () =>
            [...VISA_TYPES]
                .sort((a, b) => (typeCounts[b.value] || 0) - (typeCounts[a.value] || 0))
                .map((v) => ({ ...v, label: `${v.label}（${typeCounts[v.value] || 0}）` })),
        [typeCounts],
    )
    const stageOptions = useMemo(() => ORDER_STAGES.map((s) => ({ value: s.id, label: s.label })), [])
    const clientPlugins = useMemo(() => getEnabledClientOrderPlugins(), [])
    const urgentCount = useMemo(() => orders.filter((o) => orderUrgency(o) !== null).length, [orders])
    const displayedOrders = useMemo(
        () => (urgentOnly ? orders.filter((o) => orderUrgency(o) !== null) : orders),
        [orders, urgentOnly],
    )
    const timeScale = useMemo(() => timeScaleMsPerPercent(displayedOrders), [displayedOrders])
    const bottleneckCounts = useMemo(() => {
        const counts: Record<string, number> = {}
        for (const o of orders) {
            if (o.cancelled_at || o.stages_done) continue
            const cur = o.current_stage || (o.stages || []).find((s) => s.state === "ready")?.id
            if (cur) counts[cur] = (counts[cur] || 0) + 1
        }
        return counts
    }, [orders])

    const toggleSelect = (orderId: string) => {
        setSelectedIds((prev) => {
            const next = new Set(prev)
            if (next.has(orderId)) next.delete(orderId)
            else next.add(orderId)
            return next
        })
    }

    const selectAllOnPage = () => {
        setSelectedIds((prev) => {
            const next = new Set(prev)
            for (const o of displayedOrders) next.add(o.id)
            return next
        })
    }

    const clearSelection = () => setSelectedIds(new Set())

    const runBatchAction = async (action: BatchActionKey, label: string) => {
        const ids = [...selectedIds]
        if (ids.length === 0 || batchRunning) return
        setBatchRunning(action)
        try {
            const res: any = await orderApi.batchAction({
                order_ids: ids,
                action,
                auth,
            })
            if (res?.success === false) {
                toast.error(`${label}失败：${res?.message || "未知错误"}`)
                return
            }
            const data = res?.data
            const totalCount = Number(data?.total ?? ids.length)
            const succeeded = Number(data?.succeeded ?? 0)
            const failed = Number(data?.failed ?? 0)
            if (failed === 0) {
                toast.success(`${label}完成：成功 ${succeeded}/${totalCount} 单`)
            } else {
                const firstErr = Array.isArray(data?.results)
                    ? data.results.find((r: any) => !r.ok)?.message
                    : ""
                toast.error(`${label}完成：成功 ${succeeded} 单，失败 ${failed} 单${firstErr ? `（${firstErr}）` : ""}`)
            }
            await load()
        } catch (e: any) {
            toast.error(`${label}失败：${e?.message || "请求异常"}`)
        } finally {
            setBatchRunning(null)
        }
    }

    return (
        <div className="space-y-6">
            <Card>
                <CardHeader>
                    <div className="flex flex-wrap items-center gap-2">
                        <Filter className="text-muted-foreground size-4" />
                        {STATUS_TABS.map((t) => (
                            <Badge
                                key={t.key}
                                variant={status === t.key ? "default" : "outline"}
                                className="cursor-pointer"
                                onClick={() => {
                                    setStatus(t.key)
                                    setPage(1)
                                }}
                            >
                                {t.label}
                            </Badge>
                        ))}
                        <span className="bg-border mx-1 h-4 w-px" />
                        {BOTTLENECK_FILTERS.map((b) => {
                            const active = stages.length === 1 && stages[0] === b.id
                            const cnt = bottleneckCounts[b.id] || 0
                            return (
                                <Badge
                                    key={b.id}
                                    variant={active ? "default" : "outline"}
                                    className={`cursor-pointer transition ${active ? "" : "hover:bg-muted"}`}
                                    onClick={() => {
                                        if (active) {
                                            setStages([])
                                            setPage(1)
                                        } else {
                                            setStages([b.id])
                                            setPage(1)
                                            if (view !== "stage") setView("stage")
                                        }
                                    }}
                                >
                                    {b.label}
                                    {cnt > 0 ? ` (${cnt})` : ""}
                                </Badge>
                            )
                        })}
                        <Badge
                            variant={urgentOnly ? "destructive" : "outline"}
                            className={`cursor-pointer gap-1 transition ${
                                urgentOnly
                                    ? ""
                                    : urgentCount > 0
                                        ? "border-destructive/50 text-destructive hover:bg-destructive/10"
                                        : "hover:bg-muted"
                            }`}
                            onClick={() => setUrgentOnly((v) => !v)}
                        >
                            <AlertTriangle className="size-3" />
                            仅看预警{urgentCount > 0 ? ` (${urgentCount})` : ""}
                        </Badge>
                        <Input
                            placeholder="按订单名称/客户筛选"
                            className="ml-auto w-56"
                            value={customer}
                            onChange={(e) => setCustomer(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    setPage(1)
                                    load()
                                }
                            }}
                        />
                        <Button variant="secondary" size="sm" onClick={() => { setPage(1); load() }}>
                            查询
                        </Button>
                        <MultiSelect
                            label="客服"
                            options={AGENT_OPTIONS}
                            selected={agents}
                            onChange={(v) => {
                                setAgents(v)
                                setPage(1)
                            }}
                        />
                        <MultiSelect
                            label="订单类型"
                            options={typeOptions}
                            selected={visaTypes}
                            onChange={(v) => {
                                setVisaTypes(v)
                                setPage(1)
                            }}
                        />
                        <MultiSelect
                            label="当前阶段"
                            options={stageOptions}
                            selected={stages}
                            onChange={(v) => {
                                setStages(v)
                                setPage(1)
                            }}
                        />
                        <div className="flex overflow-hidden rounded-md border">
                            {VIEW_TABS.map((v) => (
                                <button
                                    key={v.key}
                                    type="button"
                                    title={v.hint}
                                    className={`px-2.5 py-1 text-xs transition ${view === v.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
                                    onClick={() => setView(v.key as ViewMode)}
                                >
                                    {v.label}
                                </button>
                            ))}
                        </div>
                    </div>
                </CardHeader>
                <CardContent>
                    {loading && orders.length === 0 && (
                        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                            {Array.from({ length: 8 }).map((_, i) => (
                                <Skeleton key={i} className="h-40 w-full" />
                            ))}
                        </div>
                    )}

                    {!loading && displayedOrders.length === 0 && (
                        <p className="text-muted-foreground py-10 text-center text-sm">
                            {urgentOnly
                                ? "当前页暂无预警订单。"
                                : "暂无订单。群聊收到新消息后将自动建立订单。"}
                        </p>
                    )}

                    {displayedOrders.length > 0 && view === "stage" && (
                        <div className={`space-y-2.5 transition-opacity ${loading ? "pointer-events-none opacity-60" : ""}`}>
                            {displayedOrders.map((o) => {
                                const countries = orderTargetCountries(o)
                                const urgency = orderUrgency(o)
                                const selected = selectedIds.has(o.id)
                                return (
                                <Link
                                    key={o.id}
                                    to={`/orders/${o.id}`}
                                    className={`hover:border-primary/40 block rounded-md border px-3 py-3.5 transition hover:bg-muted/30 ${
                                        selected ? "border-primary bg-primary/5" : ""
                                    }`}
                                >
                                    <div className="mb-3 flex items-center gap-2">
                                        <span
                                            className="inline-flex shrink-0 items-center p-0.5"
                                            onClick={(e) => {
                                                e.preventDefault()
                                                e.stopPropagation()
                                                toggleSelect(o.id)
                                            }}
                                        >
                                            <input
                                                type="checkbox"
                                                aria-label={`选择订单 ${orderDisplayTitle(o)}`}
                                                className="accent-primary size-4 cursor-pointer"
                                                checked={selected}
                                                onChange={() => {}}
                                            />
                                        </span>
                                        <span className="truncate text-base font-medium">
                                            {orderDisplayTitle(o)}
                                        </span>
                                        {countries.length > 0 && (
                                            <span className="inline-flex shrink-0 items-center gap-1">
                                                {countries.map((c) => (
                                                    <CountryFlag key={c} place={c} size="xs" />
                                                ))}
                                            </span>
                                        )}
                                        {urgency && (
                                            <span
                                                className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                                                    urgency.severe
                                                        ? "border-destructive/60 bg-destructive/10 text-destructive"
                                                        : "border-amber-500/60 bg-amber-500/10 text-amber-600"
                                                }`}
                                            >
                                                {urgency.label}
                                            </span>
                                        )}
                                        {o.stages_done && (
                                            <Badge variant="outline" className="shrink-0 px-1 text-[10px]">
                                                已完结
                                            </Badge>
                                        )}
                                        <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                                            {fmtStamp(o.create_time)}
                                            {!o.stages_done &&
                                                (stageLabelOf(o)
                                                    ? ` · 进行到「${stageLabelOf(o)}」`
                                                    : " · 尚未开始")}
                                        </span>
                                    </div>
                                    <OrderStageBar stages={o.stages} current={o.current_stage} compact stoppedAt={o.cancelled_at ? o.current_stage : null} />
                                </Link>
                                )
                            })}
                        </div>
                    )}

                    {displayedOrders.length > 0 && view === "time" && (
                        <div className={`space-y-2.5 transition-opacity ${loading ? "pointer-events-none opacity-60" : ""}`}>
                            {displayedOrders.map((o) => {
                                const countries = orderTargetCountries(o)
                                const urgency = orderUrgency(o)
                                const selected = selectedIds.has(o.id)
                                return (
                                <Link
                                    key={o.id}
                                    to={`/orders/${o.id}`}
                                    className={`hover:border-primary/40 block rounded-md border px-3 py-3.5 transition hover:bg-muted/30 ${
                                        selected ? "border-primary bg-primary/5" : ""
                                    }`}
                                >
                                    <div className="mb-3 flex items-center gap-2">
                                        <span
                                            className="inline-flex shrink-0 items-center p-0.5"
                                            onClick={(e) => {
                                                e.preventDefault()
                                                e.stopPropagation()
                                                toggleSelect(o.id)
                                            }}
                                        >
                                            <input
                                                type="checkbox"
                                                aria-label={`选择订单 ${orderDisplayTitle(o)}`}
                                                className="accent-primary size-4 cursor-pointer"
                                                checked={selected}
                                                onChange={() => {}}
                                            />
                                        </span>
                                        <span className="truncate text-base font-medium">
                                            {orderDisplayTitle(o)}
                                        </span>
                                        {countries.length > 0 && (
                                            <span className="inline-flex shrink-0 items-center gap-1">
                                                {countries.map((c) => (
                                                    <CountryFlag key={c} place={c} size="xs" />
                                                ))}
                                            </span>
                                        )}
                                        {urgency && (
                                            <span
                                                className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                                                    urgency.severe
                                                        ? "border-destructive/60 bg-destructive/10 text-destructive"
                                                        : "border-amber-500/60 bg-amber-500/10 text-amber-600"
                                                }`}
                                            >
                                                {urgency.label}
                                            </span>
                                        )}
                                        <span className="text-muted-foreground ml-auto shrink-0 text-xs">
                                            {fmtStamp(o.create_time)} · 整单{" "}
                                            {fmtDuration(o.duration_ms || 0)}
                                        </span>
                                    </div>
                                    <OrderStageBar
                                        stages={o.stages || []}
                                        current={o.current_stage}
                                        compact
                                        showTime
                                        stoppedAt={o.cancelled_at ? o.current_stage : null}
                                        timeScale={timeScale}
                                    />
                                </Link>
                                )
                            })}
                        </div>
                    )}

                    {displayedOrders.length > 0 && view === "card" && (
                        <div className={`grid gap-4 transition-opacity sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 ${loading ? "pointer-events-none opacity-60" : ""}`}>
                            {displayedOrders.map((o) => {
                                const depCountry = orderDepartureCountry(o)
                                const countries = orderTargetCountries(o)
                                const urgency = orderUrgency(o)
                                const selected = selectedIds.has(o.id)
                                return (
                                <Link key={o.id} to={`/orders/${o.id}`}>
                                    <Card
                                        className={`hover:border-primary/50 hover:shadow-md h-full cursor-pointer transition ${
                                            selected ? "border-primary ring-primary/30 ring-1" : ""
                                        }`}
                                    >
                                        <CardHeader className="pb-2">
                                            <div className="flex items-start justify-between gap-2">
                                                <div className="flex min-w-0 items-start gap-2">
                                                    <span
                                                        className="mt-0.5 inline-flex shrink-0 items-center p-0.5"
                                                        onClick={(e) => {
                                                            e.preventDefault()
                                                            e.stopPropagation()
                                                            toggleSelect(o.id)
                                                        }}
                                                    >
                                                        <input
                                                            type="checkbox"
                                                            aria-label={`选择订单 ${orderDisplayTitle(o)}`}
                                                            className="accent-primary size-4 cursor-pointer"
                                                            checked={selected}
                                                            onChange={() => {}}
                                                        />
                                                    </span>
                                                    <div className="min-w-0">
                                                        <div className="truncate font-semibold">
                                                            {orderDisplayTitle(o)}
                                                        </div>
                                                        <div className="text-muted-foreground text-xs">
                                                            #{o.id.slice(0, 8)} · {fmtStamp(o.create_time)}
                                                        </div>
                                                    </div>
                                                </div>
                                                {o.cancelled_at ? <Badge variant="destructive">已取消</Badge> : null}
                                            </div>
                                        </CardHeader>
                                        <CardContent className="space-y-2">
                                            {(depCountry || countries.length > 0) && (
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {depCountry && (
                                                        <span
                                                            className="border-border bg-muted/40 text-muted-foreground inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]"
                                                            title={`出发地：${depCountry}`}
                                                        >
                                                            <CountryFlag place={depCountry} size="xs" />
                                                            <span>{depCountry}</span>
                                                        </span>
                                                    )}
                                                    {depCountry && countries.length > 0 && (
                                                        <span className="text-muted-foreground text-[11px]">→</span>
                                                    )}
                                                    {countries.length > 0 && (
                                                        <span
                                                            className="border-border bg-card text-foreground inline-flex flex-wrap items-center gap-1.5 rounded-md border px-1.5 py-0.5 text-[11px] font-medium"
                                                            title={`目标国：${countries.join(" / ")}`}
                                                        >
                                                            {countries.map((c, idx) => (
                                                                <span key={c} className="inline-flex items-center gap-1">
                                                                    {idx > 0 && <span className="text-muted-foreground/60">/</span>}
                                                                    <CountryFlag place={c} size="xs" />
                                                                    <span>{c}</span>
                                                                </span>
                                                            ))}
                                                        </span>
                                                    )}
                                                </div>
                                            )}
                                            <div className="flex flex-wrap gap-1">
                                                {urgency && (
                                                    <span
                                                        className={`rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${
                                                            urgency.severe
                                                                ? "border-destructive/60 bg-destructive/10 text-destructive"
                                                                : "border-amber-500/60 bg-amber-500/10 text-amber-600"
                                                        }`}
                                                    >
                                                        {urgency.label}
                                                    </span>
                                                )}
                                                {clientPlugins.map((p) =>
                                                    p.CardBadge ? <p.CardBadge key={p.manifest.id} order={o} /> : null,
                                                )}
                                            </div>
                                            <div className="text-muted-foreground flex items-center gap-1 text-xs">
                                                <Users className="size-3" />
                                                <span className="truncate">
                                                    {o.agent_names && o.agent_names.length > 0
                                                        ? o.agent_names.join("、")
                                                        : "暂无客服"}
                                                </span>
                                            </div>
                                            <div className="text-muted-foreground text-[11px]">
                                                {new Date(o.create_time).toLocaleString("zh-CN", { hour12: false })}
                                            </div>
                                        </CardContent>
                                    </Card>
                                </Link>
                                )
                            })}
                        </div>
                    )}

                    <div className="mt-4 flex items-center justify-between text-xs">
                        <span className="text-muted-foreground">
                            {urgentOnly ? `本页预警 ${displayedOrders.length} 条 · ` : ""}共 {total} 条
                        </span>
                        <div className="flex gap-2">
                            <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                                上一页
                            </Button>
                            <span className="text-muted-foreground flex items-center px-2">
                                {page} / {totalPages}
                            </span>
                            <Button variant="outline" size="sm" disabled={page >= totalPages} onClick={() => setPage((p) => p + 1)}>
                                下一页
                            </Button>
                        </div>
                    </div>
                </CardContent>
            </Card>

            {selectedIds.size > 0 && (
                <div className="bg-background/95 supports-[backdrop-filter]:bg-background/80 sticky bottom-4 z-30 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 shadow-lg backdrop-blur">
                    <div className="flex items-center gap-2 text-sm">
                        <span className="font-medium">已选 {selectedIds.size} 单</span>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2 text-xs"
                            disabled={batchRunning !== null || displayedOrders.length === 0}
                            onClick={selectAllOnPage}
                        >
                            全选本页
                        </Button>
                        <Button
                            variant="ghost"
                            size="sm"
                            className="text-muted-foreground h-7 px-2 text-xs"
                            disabled={batchRunning !== null}
                            onClick={clearSelection}
                        >
                            清空
                        </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                        {BATCH_ACTIONS.map((btn) => {
                            const isRunning = batchRunning === btn.key
                            return (
                                <Button
                                    key={btn.key}
                                    size="sm"
                                    variant="secondary"
                                    disabled={batchRunning !== null}
                                    onClick={() => runBatchAction(btn.key, btn.label)}
                                >
                                    {isRunning && <Loader2 className="mr-1.5 size-3.5 animate-spin" />}
                                    {btn.label}
                                </Button>
                            )
                        })}
                    </div>
                </div>
            )}
        </div>
    )
}

