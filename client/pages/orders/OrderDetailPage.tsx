import { useEffect, useId, useMemo, useRef, useState } from "react"
import { useWorkspaceTabTitle } from "@/client/components/admin/workspace-tabs"
import { Link, useParams } from "react-router-dom"
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Copy, Link2, Merge, MessageSquare, RefreshCw, Sparkles, Users, MessageCircle, Zap } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"

import {
    Card,
    CardHeader,
    CardTitle,
    CardDescription,
    CardContent,
} from "@/client/components/ui/card"
import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Skeleton } from "@/client/components/ui/skeleton"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/client/components/ui/dialog"
import { Input } from "@/client/components/ui/input"
import { Label } from "@/client/components/ui/label"
import { Textarea } from "@/client/components/ui/textarea"
import { ConversationDTO } from "../../../shared/modules/conversation/conversation.entity"
import { accountPoolApi, conversationApi, jobApi, orderApi, workbenchApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import type { OrderDTO } from "../../../shared/modules/order/order.entity"
import type { JobDTO } from "../../../shared/modules/job/job.entity"
import type { PoolAccountDTO } from "../../../shared/modules/account-pool/account-pool.entity"
import type { FormAssignment } from "../../../shared/modules/order/plugins/standard.manifest"
import { ensureClientPluginsRegistered } from "./plugins/index"
import { getEnabledClientOrderPlugins } from "./plugin-registry"
import { FormDetailCard } from "./FormDetailCard"
import { STANDARD_PLUGIN_ID, orderDisplayTitle } from "../../../shared/modules/order/plugins/standard.manifest"
import { VISA_TYPES } from "../../../shared/modules/order/visa"
import { OrderInfoCard, FormCollectionCard } from "./plugins/standard/DetailSection"
import { OrderStageBar, fmtStamp } from "./StageBar"
import { ConfirmationCard } from "./ConfirmationCard"
import { AccountPoolCard } from "./AccountPoolCard"
import { AppointmentCard } from "./AppointmentCard"
import { VisaStatusCard } from "./VisaStatusCard"
import { MaterialsCard } from "./MaterialsCard"
import { CountryTracksCard } from "./CountryTracksCard"

ensureClientPluginsRegistered()

type RelatedChat = {
    id: string
    chat_id: string
    name: string
    type: string
    last_send_time: number
    is_main: boolean
}

const STAGE_NOTE_LABEL: Record<string, string> = {
    order_info: "订单信息",
    form_collection: "表单收集",
    info_confirmation: "信息确认",
    account_allocation: "账号分配",
    appointment: "预约位置",
    visa_status: "签证状态",
}

function StageNote({
    order,
    stage,
    auth,
    reload,
}: {
    order: OrderDTO
    stage: string
    auth: string
    reload: () => void | Promise<void>
}) {
    const current = String(((order.data?.standard as any)?.stageNotes || {})[stage] || "")
    const [draft, setDraft] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)
    const value = draft ?? current

    const save = async () => {
        if (draft === null || saving) return
        const next = draft.trim()
        if (next === current) {
            setDraft(null)
            return
        }
        setSaving(true)
        try {
            const res = await orderApi.pluginAction({
                id: order.id,
                plugin_id: "standard",
                action: "save-stage-note",
                payload: { stage, content: next },
                auth,
            })
            if (res?.success === false) throw new Error(res.message || "备注保存失败")
            await reload()
            setDraft((previous) => previous === draft ? null : previous)
            toast.success(`${STAGE_NOTE_LABEL[stage] || stage}备注已保存`)
        } catch (e: any) {
            toast.error(`备注保存失败: ${e?.message || ""}`)
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="border-border bg-muted/20 rounded-b-lg border border-t-0 px-3 py-2">
            <div className="text-muted-foreground mb-1 flex items-center gap-2 text-[11px]">
                <span>备注 · 客服可见，也会作为 AI 生成的参考</span>
                {saving && <span>保存中…</span>}
            </div>
            <textarea
                className="border-input bg-background min-h-[52px] w-full resize-y rounded-md border px-2 py-1.5 text-xs"
                placeholder="例如：表单里的姓名已更正过；这个账号要先激活邮箱；行程避开红眼航班…（失焦即保存）"
                value={value}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={save}
            />
        </div>
    )
}

type PickChat = {
    id: string
    name: string
    type: string
    last_message?: string
    msg_count?: number
}

type PickOrder = {
    id: string
    order_name: string
    customer_name?: string
    cancelled_at?: number | null
}

type NextActionItem = {
    id?: string
    urgency: "high" | "medium" | "low" | string
    label: string
    reason: string
    batch_action?: string | null
    stage_id?: string | null
}

export function OrderDetailPage() {
    const params = useParams()
    const auth = getAuth()
    const [order, setOrder] = useState<OrderDTO | null>(null)
    const stageIdPrefix = useId()
    useWorkspaceTabTitle(order?.order_name || order?.customer_name)
    const [accountRefreshKey, setAccountRefreshKey] = useState(0)
    const [relatedChats, setRelatedChats] = useState<RelatedChat[]>([])
    const [activeChatId, setActiveChatId] = useState<string | null>(null)
    const [messages, setMessages] = useState<ConversationDTO[]>([])
    const [loading, setLoading] = useState(true)
    const [loadingMessages, setLoadingMessages] = useState(false)
    const [remark, setRemark] = useState("")
    const [busy, setBusy] = useState(false)
    const [statusDialog, setStatusDialog] = useState<"cancel" | "reopen" | null>(null)
    const [statusReason, setStatusReason] = useState("")
    const [statusError, setStatusError] = useState("")
    const statusButton = useRef<HTMLButtonElement>(null)
    const [selForm, setSelForm] = useState<FormAssignment | null>(null)
    const [job, setJob] = useState<JobDTO | null>(null)
    const [jobPending, setJobPending] = useState(false)
    const [runningJob, setRunningJob] = useState(false)
    const [linkOpen, setLinkOpen] = useState(false)
    const [linkLoading, setLinkLoading] = useState(false)
    const [linkChats, setLinkChats] = useState<PickChat[]>([])
    const [linkQuery, setLinkQuery] = useState("")
    const [linkingId, setLinkingId] = useState("")
    const [mergeOpen, setMergeOpen] = useState(false)
    const [mergeLoading, setMergeLoading] = useState(false)
    const [mergeCandidates, setMergeCandidates] = useState<PickOrder[]>([])
    const [mergeQuery, setMergeQuery] = useState("")
    const [mergePicked, setMergePicked] = useState<string[]>([])
    const [mergePage, setMergePage] = useState(1)
    const [mergeTotal, setMergeTotal] = useState(0)
    const [merging, setMerging] = useState(false)
    const [poolAccounts, setPoolAccounts] = useState<PoolAccountDTO[]>([])
    const [clearingAlertId, setClearingAlertId] = useState<string | null>(null)
    const [nextActions, setNextActions] = useState<NextActionItem[]>([])
    const [aiFollowUp, setAiFollowUp] = useState<string | null>(null)
    const [generatingAi, setGeneratingAi] = useState(false)
    const [runningNextActionKey, setRunningNextActionKey] = useState<string | null>(null)
    const [copiedFollowUp, setCopiedFollowUp] = useState(false)

    const openLink = async () => {
        setLinkOpen(true)
        setLinkLoading(true)
        try {
            const res: any = await workbenchApi.home({ auth })
            setLinkChats((res?.data?.chats as PickChat[]) || [])
        } catch (e: any) {
            toast.error(`加载会话失败: ${e?.message || ""}`)
        } finally {
            setLinkLoading(false)
        }
    }

    const linkList = useMemo(() => {
        const q = linkQuery.trim().toLowerCase()
        if (!q) return linkChats
        return linkChats.filter(
            (c) => (c.name || "").toLowerCase().includes(q) || (c.last_message || "").toLowerCase().includes(q),
        )
    }, [linkChats, linkQuery])

    const submitLink = async (chat: PickChat) => {
        if (!params.id) return
        setLinkingId(chat.id)
        try {
            await orderApi.linkChat({ id: params.id, chat_id: chat.id, auth })
            toast.success(`已关联「${chat.name || "会话"}」`)
            setLinkOpen(false)
            await load()
        } catch (e: any) {
            toast.error(e?.message || "关联失败")
        } finally {
            setLinkingId("")
        }
    }

    const loadMergePage = async (page: number) => {
        const res: any = await orderApi.list({ page, auth })
        const list = (res?.data?.list as PickOrder[]) || []
        setMergeTotal(res?.data?.total || 0)
        setMergeCandidates((prev) => (page === 1 ? list : [...prev, ...list]))
        setMergePage(page)
    }

    const openMerge = async () => {
        setMergeOpen(true)
        setMergePicked([])
        setMergeQuery("")
        setMergeLoading(true)
        try {
            await loadMergePage(1)
        } catch (e: any) {
            toast.error(`加载订单失败: ${e?.message || ""}`)
        } finally {
            setMergeLoading(false)
        }
    }

    const mergeList = useMemo(() => {
        const q = mergeQuery.trim().toLowerCase()
        return mergeCandidates.filter((o) => {
            if (o.id === order?.id || o.cancelled_at) return false
            if (!q) return true
            return (o.order_name || "").toLowerCase().includes(q) || (o.customer_name || "").toLowerCase().includes(q)
        })
    }, [mergeCandidates, mergeQuery, order?.id])

    const submitMerge = async () => {
        if (!order || mergePicked.length === 0) return
        setMerging(true)
        try {
            const res: any = await orderApi.merge({ target_id: order.id, source_ids: mergePicked, auth })
            if (res?.success === false) {
                toast.error(res?.message || "合并失败")
                return
            }
            toast.success(`已把 ${mergePicked.length} 个订单并入本单`)
            setMergeOpen(false)
            setMergePicked([])
            await load()
        } catch (e: any) {
            toast.error(e?.message || "合并失败")
        } finally {
            setMerging(false)
        }
    }

    const orderRequest = useRef(0)
    const poolRequest = useRef(0)

    const load = async (opts: { silent?: boolean } = {}) => {
        if (!params.id) return
        const request = ++orderRequest.current
        // 已经有数据时默认静默刷新：整页变骨架屏会丢失滚动位置，改完一个字段就被拽回顶部
        const silent = opts.silent ?? !!order
        if (!silent) setLoading(true)
        try {
            const res: any = await orderApi.detail({ id: params.id, auth })
            if (request !== orderRequest.current) return
            if (res?.success === false) throw new Error(res.message || "订单加载失败")
            const d = res?.data
            if (d?.order) {
                setOrder(d.order)
                const chatsRes: any = await orderApi.relatedChats({ id: d.order.id, auth })
                if (request !== orderRequest.current) return
                const chats = (chatsRes?.data?.chats as RelatedChat[]) || []
                setRelatedChats(chats)
                // 静默刷新不动聊天面板，否则每次保存都会跳回第一个会话
                if (!silent && chats.length > 0) {
                    setActiveChatId(chats[0].id)
                    loadMessages(chats[0].id)
                }
            }
        } catch (e: any) {
            if (request === orderRequest.current) toast.error(`加载失败: ${e?.message || ""}`)
        } finally {
            if (request === orderRequest.current) setLoading(false)
        }
    }

    const loadMessages = async (chatId: string) => {
        setLoadingMessages(true)
        try {
            const cres: any = await conversationApi.list({ chat_id: chatId, limit: 30, auth })
            setMessages((cres?.data?.list as ConversationDTO[]) || [])
        } catch (e: any) {
            toast.error(`加载消息失败: ${e?.message || ""}`)
        } finally {
            setLoadingMessages(false)
        }
    }

    const switchChat = (chatId: string) => {
        setActiveChatId(chatId)
        loadMessages(chatId)
    }

    const loadJob = async () => {
        if (!params.id) return
        try {
            const res: any = await jobApi.orderStatus({ order_id: params.id || "", auth })
            if (!res?.data || res?.success === false) return
            setJob((res.data.latest as JobDTO) || null)
            setJobPending(Boolean(res.data.pending))
        } catch {
            /* 后台状态拿不到时不影响页面 */
        }
    }

    const runJob = async () => {
        if (!order) return
        setRunningJob(true)
        try {
            const response: any = await jobApi.runOrder({ order_id: order.id, auth })
            if (response?.success === false) throw new Error(response.message || "评估任务创建失败")
            if (response?.data?.already_pending) toast.info("该订单已有评估任务等待处理")
            setJobPending(true)
            await loadJob()
            await load({ silent: true })
        } catch (e: any) {
            toast.error(e?.message || "评估任务创建失败")
        } finally {
            setRunningJob(false)
        }
    }

    useEffect(() => {
        load()
        loadJob()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [params.id])

    const loadPoolAccounts = async (orderId: string) => {
        const request = ++poolRequest.current
        try {
            const res: any = await accountPoolApi.list({ order_id: orderId, auth })
            if (request === poolRequest.current && res?.success !== false) setPoolAccounts((res?.data?.list as PoolAccountDTO[]) || [])
        } catch {
            /* 账号预警拉取失败时不阻塞订单主视图 */
        }
    }

    useEffect(() => {
        if (!order?.id) {
            setPoolAccounts([])
            return
        }
        loadPoolAccounts(order.id)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [order?.id, order?.update_time, accountRefreshKey])

    useEffect(() => {
        if (!order?.id) {
            setNextActions([])
            return
        }
        let cancelled = false
        ;(async () => {
            try {
                const resp = await fetch("/api/order/next-actions", {
                    method: "POST",
                    headers: {
                        "Content-Type": "application/json",
                        Token: localStorage.getItem("access_token") || "",
                    },
                    body: JSON.stringify({ auth, order_id: order.id }),
                })
                if (!resp.ok || cancelled) return
                const res: any = await resp.json()
                if (cancelled) return
                const list = Array.isArray(res?.data?.actions)
                    ? res.data.actions
                    : Array.isArray(res?.actions)
                      ? res.actions
                      : []
                setNextActions(list as NextActionItem[])
            } catch {
                /* 智能下一步建议拉取失败时不阻塞页面 */
            }
        })()
        return () => {
            cancelled = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [order?.id, order?.version])

    const generateAiFollowUp = async () => {
        if (!order || generatingAi) return
        setGeneratingAi(true)
        try {
            const resp = await fetch("/api/order/next-actions", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Token: localStorage.getItem("access_token") || "",
                },
                body: JSON.stringify({ auth, order_id: order.id, withAi: true }),
            })
            if (!resp.ok) {
                toast.error(`生成催办话术失败（HTTP ${resp.status}）`)
                return
            }
            const res: any = await resp.json()
            if (res?.success === false) {
                toast.error(res?.message || "生成催办话术失败")
                return
            }
            const list = Array.isArray(res?.data?.actions)
                ? res.data.actions
                : Array.isArray(res?.actions)
                  ? res.actions
                  : null
            if (list) setNextActions(list as NextActionItem[])
            const draft = res?.data?.ai_follow_up ?? res?.ai_follow_up ?? ""
            if (draft) {
                setAiFollowUp(String(draft))
            } else {
                toast.error("未生成催办话术，请稍后重试")
            }
        } catch (e: any) {
            toast.error(`生成催办话术失败: ${e?.message || ""}`)
        } finally {
            setGeneratingAi(false)
        }
    }

    const runNextBatchAction = async (actionKey: string, batchAction: string) => {
        if (!order || runningNextActionKey) return
        setRunningNextActionKey(actionKey)
        try {
            const resp = await fetch("/api/order/batch-action", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Token: localStorage.getItem("access_token") || "",
                },
                body: JSON.stringify({
                    auth,
                    order_ids: [order.id],
                    action: batchAction,
                }),
            })
            if (!resp.ok) {
                toast.error(`执行失败（HTTP ${resp.status}）`)
                return
            }
            const res: any = await resp.json()
            if (res?.success === false) {
                toast.error(res?.message || "执行失败")
                return
            }
            const first = res?.data?.results?.[0]
            if (first && first.ok === false) {
                toast.error(first.message || "执行失败")
            } else {
                toast.success(first?.message || res?.message || "已执行")
            }
            await load()
        } catch (e: any) {
            toast.error(`执行失败: ${e?.message || ""}`)
        } finally {
            setRunningNextActionKey(null)
        }
    }

    const copyAiFollowUp = async () => {
        if (!aiFollowUp) return
        try {
            await navigator.clipboard.writeText(aiFollowUp)
            setCopiedFollowUp(true)
            toast.success("已复制话术")
            setTimeout(() => setCopiedFollowUp(false), 1800)
        } catch {
            toast.error("复制失败，请手动选中复制")
        }
    }

    const clearVisaAlert = async (acc: PoolAccountDTO) => {
        if (!order) return
        setClearingAlertId(acc.id)
        try {
            await accountPoolApi.upsert({ id: acc.id, clear_visa_alert: true, auth })
            toast.success("已标记处理")
            await Promise.all([loadPoolAccounts(order.id), load()])
        } catch (e: any) {
            toast.error(`标记失败: ${e?.message || ""}`)
        } finally {
            setClearingAlertId(null)
        }
    }

    useEffect(() => {
        if (!jobPending || !params.id) return
        let cancelled = false
        let polling = false
        const timer = setInterval(async () => {
            if (polling) return
            polling = true
            try {
                const res: any = await jobApi.orderStatus({ order_id: params.id || "", auth })
                if (cancelled || res?.success === false || !res?.data) return
                setJob((res.data.latest as JobDTO) || null)
                setJobPending(Boolean(res.data.pending))
                if (!res.data.pending) {
                    await Promise.all([load({ silent: true }), loadPoolAccounts(params.id || "")])
                }
            } catch {
                // The next tick will try again.
            } finally {
                polling = false
            }
        }, 3000)
        return () => { cancelled = true; clearInterval(timer) }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [jobPending, params.id])

    const onAddRemark = async () => {
        if (!order || !remark.trim()) return
        setBusy(true)
        try {
            await orderApi.remark({ id: order.id, content: remark.trim(), auth })
            toast.success("备注已追加")
            setRemark("")
            await load()
        } catch (e: any) {
            toast.error(`备注失败: ${e?.message || ""}`)
        } finally {
            setBusy(false)
        }
    }

    const openStatusDialog = (action: "cancel" | "reopen") => {
        setStatusReason("")
        setStatusError("")
        setStatusDialog(action)
    }

    const submitStatusChange = async () => {
        if (!order || !statusDialog || busy) return
        const action = statusDialog
        const note = statusReason.trim()
        if (action === "cancel" && !note) return
        setBusy(true)
        setStatusError("")
        try {
            const apply = action === "cancel" ? orderApi.cancel : orderApi.reopen
            const response = await apply({ id: order.id, note, auth })
            if (!response.success || !response.data?.order) {
                throw new Error(response.message || "未收到更新后的订单")
            }
            const updated = response.data.order
            if (Boolean(updated.cancelled_at) !== (action === "cancel")) {
                throw new Error("订单状态未更新，请刷新后重试")
            }
            orderRequest.current++
            setOrder(updated)
            setStatusDialog(null)
            toast.success(action === "cancel" ? "订单已取消" : "订单已恢复")
        } catch (error) {
            setStatusError(error instanceof Error ? error.message : "请求失败，请重试")
        } finally {
            setBusy(false)
        }
    }

    if (loading) return <Skeleton className="h-96 w-full" />
    if (!order) return <p className="text-muted-foreground">订单未找到</p>

    const clientPlugins = getEnabledClientOrderPlugins()
    const remarks = [...(order.remarks || [])].sort((a, b) => b.time - a.time)
    const visaAlertAccounts = poolAccounts.filter((a) => !!a.visa_alert)
    const latestSlaWarning = order.alert?.kind === "sla" ? order.alert.label : null
    const hasUrgentAlerts = visaAlertAccounts.length > 0 || !!latestSlaWarning
    const hasSevereVisaAlert = visaAlertAccounts.some((a) =>
        /拒签|拒绝|取消|refus|reject|cancel/i.test(a.visa_alert?.message || ""),
    )

    const activeChat = relatedChats.find((c) => c.id === activeChatId)

    const scrollToStage = (stageId: string) => {
        const aliasMap: Record<string, string> = {
            confirmation: "info_confirmation",
            completed: "completion",
        }
        const normalized = aliasMap[stageId] || stageId
        const fallbackMap: Record<string, string> = {
            registration: "account_allocation",
            completion: "visa_status",
        }
        const el =
            document.getElementById(`${stageIdPrefix}-stage-${normalized}`) ||
            (fallbackMap[normalized] ? document.getElementById(`${stageIdPrefix}-stage-${fallbackMap[normalized]}`) : null)
        el?.scrollIntoView({ behavior: "smooth", block: "start" })
    }

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                <Button variant="ghost" size="sm" asChild>
                    <Link to="/orders">
                        <ArrowLeft className="mr-1 size-4" /> 返回列表
                    </Link>
                </Button>
                <div className="min-w-0 flex-1">
                    <h2 className="break-words text-lg font-semibold sm:text-xl">
                        {orderDisplayTitle(order)}
                    </h2>
                    <p className="text-muted-foreground text-xs">
                        #{order.id.slice(0, 8)} · v{order.version}
                    </p>
                </div>
                {order.cancelled_at ? <Badge variant="destructive">已取消</Badge> : null}
                <div className="text-muted-foreground flex w-full min-w-0 flex-wrap items-center gap-2 text-xs sm:w-auto">
                    {jobPending ? (
                        <Badge>{job?.status === "running" ? "评估执行中" : "评估排队中"}</Badge>
                    ) : job ? (
                        <span className="w-full break-words sm:w-auto">
                            {job.status === "queued" ? "评估排队中" : job.status === "running" ? "评估执行中" : job.status === "succeeded" ? "最近评估" : "最近评估失败"} {fmtStamp(job.finished_time || job.create_time)}
                            {job.status === "succeeded" && job.pending_gaps > 0
                                ? ` · 待办 ${job.pending_gaps}${job.action_gaps === 0 ? "（自动处理中）" : ""}`
                                : job.status === "succeeded"
                                  ? " · 无待办"
                                  : job.error
                                    ? ` · ${job.error}`
                                    : ""}
                        </span>
                    ) : (
                        <span>尚未评估</span>
                    )}
                    <Button variant="outline" size="sm" onClick={() => load()}>
                        <RefreshCw className="size-3" />
                        刷新
                    </Button>
                    <Button variant="outline" size="sm" disabled={jobPending || runningJob} onClick={runJob}>
                        {jobPending ? "评估中" : "立即评估"}
                    </Button>
                </div>
                <select
                    className="border-input bg-background h-8 max-w-full rounded-md border px-2 text-xs"
                    aria-label="签证类型"
                    value={order.visa_type || ""}
                    disabled={busy}
                    onChange={async (e) => {
                        setBusy(true)
                        try {
                            await orderApi.setVisaType({ id: order.id, visa_type: e.target.value, auth })
                            toast.success("签证类型已更新")
                            await load()
                        } catch (err: any) {
                            toast.error(err?.message || "更新失败")
                        } finally {
                            setBusy(false)
                        }
                    }}
                >
                    <option value="">未标记签证类型</option>
                    {VISA_TYPES.map((v) => (
                        <option key={v.value} value={v.value}>
                            {v.label}
                        </option>
                    ))}
                </select>
                {!order.cancelled_at && (
                    <Button variant="outline" size="sm" disabled={busy || merging} onClick={openMerge}>
                        <Merge className="size-3" />
                        合并订单
                    </Button>
                )}
                <Button
                    ref={statusButton}
                    variant={order.cancelled_at ? "outline" : "ghost"}
                    size="sm"
                    className={order.cancelled_at ? undefined : "text-destructive hover:text-destructive"}
                    disabled={busy}
                    onClick={() => openStatusDialog(order.cancelled_at ? "reopen" : "cancel")}
                >
                    {order.cancelled_at ? "恢复订单" : "取消订单"}
                </Button>
            </div>

            {hasUrgentAlerts && (
                <div
                    className={`space-y-2.5 rounded-lg border px-4 py-3 ${
                        hasSevereVisaAlert
                            ? "border-red-500/50 bg-red-500/5"
                            : "border-amber-500/50 bg-amber-500/5"
                    }`}
                >
                    <div
                        className={`flex items-center gap-2 text-xs font-semibold ${
                            hasSevereVisaAlert
                                ? "text-red-700 dark:text-red-400"
                                : "text-amber-700 dark:text-amber-400"
                        }`}
                    >
                        <AlertTriangle className="size-4 shrink-0" />
                        <span>紧急预警（共 {visaAlertAccounts.length + (latestSlaWarning ? 1 : 0)} 项）</span>
                    </div>

                    <div className="space-y-2">
                        {visaAlertAccounts.map((acc) => {
                            const alert = acc.visa_alert!
                            const severe = /拒签|拒绝|取消|refus|reject|cancel/i.test(alert.message || "")
                            return (
                                <div
                                    key={acc.id}
                                    className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
                                        severe
                                            ? "border-red-500/40 bg-red-500/10 text-red-900 dark:text-red-200"
                                            : "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
                                    }`}
                                >
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                        <div className="flex flex-wrap items-center gap-1.5 font-medium">
                                            <span>{alert.message}</span>
                                            <span className="text-muted-foreground font-normal">
                                                · {acc.label || `账号 ${acc.seq}`}
                                                {acc.email ? `（${acc.email}）` : ""}
                                            </span>
                                        </div>
                                        {alert.email_subject && (
                                            <div className="text-muted-foreground truncate text-[11px]">
                                                原邮件：{alert.email_subject}
                                                {alert.time ? ` · ${fmtStamp(alert.time)}` : ""}
                                            </div>
                                        )}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="outline"
                                            className="h-7 px-2.5 text-xs"
                                            onClick={() => scrollToStage("visa_status")}
                                        >
                                            跳转签证状态
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant={severe ? "destructive" : "secondary"}
                                            className="h-7 px-2.5 text-xs"
                                            disabled={clearingAlertId === acc.id}
                                            onClick={() => clearVisaAlert(acc)}
                                        >
                                            {clearingAlertId === acc.id ? "处理中…" : "标记已处理"}
                                        </Button>
                                    </div>
                                </div>
                            )
                        })}

                        {latestSlaWarning && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
                                <div className="min-w-0 flex-1 space-y-0.5">
                                    <div className="font-medium break-words">{latestSlaWarning}</div>

                                </div>
                                <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-7 shrink-0 px-2.5 text-xs"
                                    onClick={() => scrollToStage("materials")}
                                >
                                    跳转材料准备
                                </Button>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {order.stages && order.stages.length > 0 && (
                <Card>
                    <CardContent className="space-y-3 pt-4 pb-3">
                        <div
                            onClick={(e) => {
                                const text = (e.target as HTMLElement | null)?.textContent?.trim()
                                if (!text) return
                                const matched = order.stages.find((s) => s.label === text)
                                if (matched) scrollToStage(matched.id)
                            }}
                        >
                            <OrderStageBar
                                stages={order.stages}
                                current={order.current_stage}
                                stoppedAt={order.cancelled_at ? order.current_stage : null}
                            />
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 border-t pt-2">
                            <span className="text-muted-foreground mr-1 text-[11px]">快速定位：</span>
                            {order.stages.map((s) => (
                                <button
                                    key={s.id}
                                    type="button"
                                    onClick={() => scrollToStage(s.id)}
                                    className={`cursor-pointer rounded-md border px-2 py-0.5 text-[11px] transition ${
                                        s.id === order.current_stage
                                            ? "border-primary bg-primary/10 text-primary font-medium"
                                            : s.state === "done"
                                              ? "border-emerald-500/40 bg-emerald-500/5 text-emerald-600 hover:bg-emerald-500/10"
                                              : "border-border text-muted-foreground hover:bg-muted hover:text-foreground"
                                    }`}
                                >
                                    {s.label}
                                </button>
                            ))}
                        </div>
                    </CardContent>
                </Card>
            )}

            {nextActions.length > 0 && (
                <Card className="border-indigo-500/30 bg-indigo-500/[0.03]">
                    <CardContent className="space-y-2.5 px-4 py-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                                <Sparkles className="size-3.5 shrink-0" />
                                <span>智能下一步建议</span>
                                <span className="text-muted-foreground font-normal">
                                    （{Math.min(nextActions.length, 3)} 项）
                                </span>
                            </div>
                            <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 gap-1 px-2.5 text-xs"
                                disabled={generatingAi}
                                onClick={generateAiFollowUp}
                            >
                                <Sparkles className="size-3" />
                                {generatingAi ? "生成中…" : "AI 生成催办话术"}
                            </Button>
                        </div>

                        <div className="space-y-1.5">
                            {nextActions.slice(0, 3).map((a, idx) => {
                                const actionKey = a.id || `${a.label}-${idx}`
                                const urgencyMeta =
                                    a.urgency === "high"
                                        ? {
                                              label: "紧急",
                                              cls: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400",
                                          }
                                        : a.urgency === "medium"
                                          ? {
                                                label: "建议",
                                                cls: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400",
                                            }
                                          : {
                                                label: "参考",
                                                cls: "border-slate-500/30 bg-slate-500/10 text-slate-600 dark:text-slate-400",
                                            }
                                return (
                                    <div
                                        key={actionKey}
                                        className="border-border/70 bg-background/80 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs"
                                    >
                                        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                                            <Badge
                                                variant="outline"
                                                className={`shrink-0 px-1.5 py-0 text-[10px] font-medium ${urgencyMeta.cls}`}
                                            >
                                                {urgencyMeta.label}
                                            </Badge>
                                            <span className="font-medium">{a.label}</span>
                                            {a.reason && (
                                                <span className="text-muted-foreground truncate text-[11px]">
                                                    · {a.reason}
                                                </span>
                                            )}
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                            {a.batch_action ? (
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="default"
                                                    className="h-7 gap-1 px-2.5 text-xs"
                                                    disabled={runningNextActionKey !== null}
                                                    onClick={() => runNextBatchAction(actionKey, a.batch_action!)}
                                                >
                                                    <Zap className="size-3" />
                                                    {runningNextActionKey === actionKey ? "执行中…" : "一键执行"}
                                                </Button>
                                            ) : a.stage_id ? (
                                                <Button
                                                    type="button"
                                                    size="sm"
                                                    variant="outline"
                                                    className="h-7 gap-1 px-2.5 text-xs"
                                                    onClick={() => scrollToStage(a.stage_id!)}
                                                >
                                                    前往处理
                                                    <ArrowRight className="size-3" />
                                                </Button>
                                            ) : null}
                                        </div>
                                    </div>
                                )
                            })}
                        </div>

                        {aiFollowUp && (
                            <div className="border-border/80 bg-background/90 space-y-1.5 rounded-md border px-3 py-2 text-xs">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-muted-foreground text-[11px] font-medium">
                                        AI 催办话术草稿
                                    </span>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="ghost"
                                        className="h-6 gap-1 px-2 text-[11px]"
                                        onClick={copyAiFollowUp}
                                    >
                                        {copiedFollowUp ? <Check className="size-3" /> : <Copy className="size-3" />}
                                        {copiedFollowUp ? "已复制" : "复制话术"}
                                    </Button>
                                </div>
                                <div className="text-foreground/90 whitespace-pre-wrap leading-relaxed select-all">
                                    {aiFollowUp}
                                </div>
                            </div>
                        )}
                    </CardContent>
                </Card>
            )}

            <div id={`${stageIdPrefix}-stage-order_info`} className="scroll-mt-4">
                <OrderInfoCard order={order} auth={auth} reload={load} />
                <StageNote order={order} stage="order_info" auth={auth} reload={load} />
            </div>

            <div className="space-y-4">
                <div id={`${stageIdPrefix}-stage-form_collection`} className="scroll-mt-4">
                    <div className="grid items-stretch gap-4 lg:grid-cols-2">
                        <Card className="lg:col-span-1">
                            <CardHeader>
                                <CardTitle>表单收集</CardTitle>
                                <CardDescription>分配表单链接给客户填写</CardDescription>
                            </CardHeader>
                            <CardContent className="flex h-full flex-col">
                                <FormCollectionCard
                                    order={order}
                                    auth={auth}
                                    reload={load}
                                    selectedId={selForm?.id || null}
                                    onSelectForm={setSelForm}
                                    bare
                                />
                            </CardContent>
                        </Card>
                        <Card className="lg:col-span-1">
                            <CardHeader>
                                <CardTitle>表单详情</CardTitle>
                                <CardDescription>已分配表单的填写内容</CardDescription>
                            </CardHeader>
                            <CardContent className="flex h-full flex-col">
                                <FormDetailCard order={order} form={selForm} auth={auth} />
                            </CardContent>
                        </Card>
                    </div>

                    <StageNote order={order} stage="form_collection" auth={auth} reload={load} />
                </div>

                <div id={`${stageIdPrefix}-stage-info_confirmation`} className="scroll-mt-4">
                    <ConfirmationCard orderId={order.id} reload={load} />
                    <StageNote order={order} stage="info_confirmation" auth={auth} reload={load} />
                </div>

                <CountryTracksCard order={order} auth={auth} reload={load} refreshKey={accountRefreshKey} />

                <div id={`${stageIdPrefix}-stage-account_allocation`} className="scroll-mt-4">
                    <span id={`${stageIdPrefix}-stage-registration`} className="scroll-mt-4" />
                    <AccountPoolCard
                        orderId={order.id}
                        orderVersion={order.update_time ?? undefined}
                        order={order}
                        customers={(order.applicants_detail || []).map((a) => ({
                            id: a.id,
                            name: a.name,
                            departure: a.departure,
                            destination: a.visa_country ?? null,
                        }))}
                        stages={order.stages}
                        reload={() => { setAccountRefreshKey((key) => key + 1); void load() }}
                    />
                    <StageNote order={order} stage="account_allocation" auth={auth} reload={load} />
                </div>

                <div id={`${stageIdPrefix}-stage-appointment`} className="scroll-mt-4">
                    <AppointmentCard orderId={order.id} orderVersion={order.update_time ?? undefined} refreshKey={accountRefreshKey} reload={load} />
                    <StageNote order={order} stage="appointment" auth={auth} reload={load} />
                </div>

                <div id={`${stageIdPrefix}-stage-materials`} className="scroll-mt-4">
                    <MaterialsCard
                        order={order}
                        customers={(order.applicants_detail || []).map((a) => ({
                            id: a.id,
                            customer_id: a.customer_id,
                            name: a.name,
                            visa_type: a.visa_type,
                            departure: a.departure,
                            destination: a.visa_country ?? null,
                        }))}
                        reload={load}
                    />
                    <StageNote order={order} stage="materials" auth={auth} reload={load} />
                </div>

                <div id={`${stageIdPrefix}-stage-visa_status`} className="grid scroll-mt-4 items-stretch gap-4 lg:grid-cols-3">
                    <div className="lg:col-span-2">
                        <span id={`${stageIdPrefix}-stage-completion`} className="scroll-mt-4" />
                        <VisaStatusCard orderId={order.id} orderVersion={order.version} reload={load} />
                        <StageNote order={order} stage="visa_status" auth={auth} reload={load} />
                    </div>
                    <Card>
                        <CardHeader>
                            <CardTitle>核心信息</CardTitle>
                        </CardHeader>
                        <CardContent className="flex h-full flex-col space-y-3 text-sm">
                            <div className="flex items-start justify-between gap-2">
                                <span className="text-muted-foreground flex items-center gap-1">
                                    <Users className="size-3" /> 参与客服
                                </span>
                                <span className="text-right font-medium">
                                    {order.agent_names && order.agent_names.length > 0
                                        ? order.agent_names.join("、")
                                        : "—"}
                                </span>
                            </div>
                            <div className="flex items-center justify-between">
                                <span className="text-muted-foreground">创建时间</span>
                                <span>{new Date(order.create_time).toLocaleString("zh-CN", { hour12: false })}</span>
                            </div>
                            {order.private_chat_id && (
                                <Button variant="outline" size="sm" className="w-full" asChild>
                                    <Link to={`/workbench/${order.private_chat_id}`}>
                                        <MessageSquare className="mr-1 size-3" /> 查看私聊会话
                                    </Link>
                                </Button>
                            )}
                            {order.chat_id && (
                                <Button variant="outline" size="sm" className="w-full" asChild>
                                    <Link to={`/workbench/${order.chat_id}`}>
                                        <Users className="mr-1 size-3" /> 查看群聊会话
                                    </Link>
                                </Button>
                            )}
                        </CardContent>
                    </Card>
                </div>

                {clientPlugins.filter((p) => p.manifest.id !== STANDARD_PLUGIN_ID).map((p) => (
                    <Card key={p.manifest.id}>
                        <CardHeader>
                            <CardTitle>{p.manifest.name}</CardTitle>
                            <CardDescription>插件 · v{p.manifest.version}</CardDescription>
                        </CardHeader>
                        <CardContent>
                            <p.DetailSection order={order} auth={auth} reload={load} />
                        </CardContent>
                    </Card>
                ))}
            </div>
            <Card>
                <CardHeader>
                    <CardTitle>备注时间线</CardTitle>
                    <CardDescription>插件可自动追加（auto），客服可手动填写（manual）</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex gap-2">
                        <input
                            className="border-input bg-background flex-1 rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-2"
                            placeholder="输入备注后回车追加"
                            value={remark}
                            onChange={(e) => setRemark(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") onAddRemark() }}
                        />
                        <Button size="sm" onClick={onAddRemark} disabled={busy || !remark.trim()}>
                            追加
                        </Button>
                    </div>
                    {remarks.length === 0 && (
                        <p className="text-muted-foreground text-sm">暂无备注</p>
                    )}
                    <div className="space-y-2">
                        {remarks.map((r) => (
                            <div key={r.id} className="border-l-2 pl-3 text-sm">
                                <div className="flex items-center gap-2">
                                    <Badge variant={r.source === "auto" ? "secondary" : "outline"} className="text-[10px]">
                                        {r.source === "auto" ? "自动" : "手动"}
                                    </Badge>
                                    <span className="text-muted-foreground text-xs">
                                        {new Date(r.time).toLocaleString("zh-CN", { hour12: false })}
                                    </span>
                                </div>
                                <div className="mt-0.5 whitespace-pre-wrap">{r.content}</div>
                            </div>
                        ))}
                    </div>
                </CardContent>
            </Card>
            <Card>
                <CardHeader>
                    <CardTitle>关联聊天记录</CardTitle>
                    <CardDescription>
                        {activeChat
                            ? `${activeChat.name} · 最近 30 条消息`
                            : "选择会话查看消息"}
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex flex-wrap gap-1 border-b pb-2">
                        {relatedChats.map((chat) => (
                            <button
                                key={chat.id}
                                onClick={() => switchChat(chat.id)}
                                className={`flex items-center gap-1 rounded-md px-2 py-1 text-xs transition ${
                                    activeChatId === chat.id
                                        ? "bg-primary text-primary-foreground"
                                        : "text-muted-foreground hover:bg-muted"
                                }`}
                            >
                                {chat.type === "group" ? (
                                    <Users className="size-3" />
                                ) : (
                                    <MessageCircle className="size-3" />
                                )}
                                <span className="max-w-[80px] truncate">{chat.name}</span>
                                {chat.is_main && (
                                    <Badge variant="secondary" className="text-[9px]">主</Badge>
                                )}
                            </button>
                        ))}
                        {relatedChats.length === 0 && (
                            <span className="text-muted-foreground text-xs">暂无关联会话</span>
                        )}
                        <Button variant="outline" size="sm" className="ml-auto h-6 px-2 text-xs" onClick={openLink}>
                            <Link2 className="size-3" />
                            关联会话
                        </Button>
                    </div>
                    {loadingMessages && <Skeleton className="h-32 w-full" />}
                    {!loadingMessages && messages.length === 0 && (
                        <p className="text-muted-foreground text-sm">无关联消息</p>
                    )}
                    {!loadingMessages && messages.length > 0 && (
                        <div className="space-y-2">
                            {messages.map((m) => (
                                <div key={m.id} className="border-l-2 pl-2 text-sm">
                                    <span className="text-muted-foreground text-xs">
                                        [{m.from_role}] {new Date(m.send_time).toLocaleString("zh-CN", { hour12: false })}
                                    </span>
                                    <div className="whitespace-pre-wrap break-all">{m.content}</div>
                                </div>
                            ))}
                        </div>
                    )}
                </CardContent>
            </Card>

            <Dialog open={statusDialog !== null} onOpenChange={(open) => {
                if (!open && !busy) setStatusDialog(null)
            }}>
                <DialogContent
                    className="sm:max-w-md"
                    showCloseButton={!busy}
                    onCloseAutoFocus={(event) => {
                        event.preventDefault()
                        statusButton.current?.focus()
                    }}
                >
                    <DialogHeader>
                        <DialogTitle>{statusDialog === "reopen" ? "恢复订单" : "取消订单"}</DialogTitle>
                        <DialogDescription>
                            {statusDialog === "reopen"
                                ? "恢复后，这笔订单将回到在办列表。"
                                : "取消后，这笔订单将移到已取消列表，可从详情页恢复。"}
                        </DialogDescription>
                    </DialogHeader>
                    <form className="space-y-4" onSubmit={(event) => {
                        event.preventDefault()
                        void submitStatusChange()
                    }}>
                        <div className="space-y-2">
                            <Label htmlFor={stageIdPrefix + "-status-reason"}>
                                {statusDialog === "reopen" ? "恢复原因（选填）" : "取消原因（必填）"}
                            </Label>
                            <Textarea
                                id={stageIdPrefix + "-status-reason"}
                                placeholder={statusDialog === "reopen" ? "填写恢复原因" : "例如：客户申请取消，已确认无需继续办理"}
                                value={statusReason}
                                disabled={busy}
                                required={statusDialog === "cancel"}
                                onChange={(event) => {
                                    setStatusReason(event.target.value)
                                    setStatusError("")
                                }}
                            />
                            {statusError && <p role="alert" className="text-destructive break-words text-sm">{statusError}</p>}
                        </div>
                        <DialogFooter>
                            <Button type="button" variant="outline" disabled={busy} onClick={() => setStatusDialog(null)}>
                                返回
                            </Button>
                            <Button
                                type="submit"
                                variant={statusDialog === "cancel" ? "destructive" : "default"}
                                disabled={busy || (statusDialog === "cancel" && !statusReason.trim())}
                            >
                                {busy ? "提交中…" : statusDialog === "reopen" ? "确认恢复" : "确认取消"}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={mergeOpen} onOpenChange={(o) => !merging && setMergeOpen(o)}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>合并订单</DialogTitle>
                        <DialogDescription>
                            选中的订单会并入「{order?.order_name}」：客户、表单、备注、负责客服并进来，确认单、材料、账号池、任务改挂到本单，被并入的订单标记为已取消。
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-2">
                        <Input
                            placeholder="搜索订单名或客户名"
                            value={mergeQuery}
                            onChange={(e) => setMergeQuery(e.target.value)}
                        />
                        <div className="max-h-[50vh] space-y-1 overflow-y-auto pr-1">
                            {mergeLoading && <p className="text-muted-foreground py-6 text-center text-sm">加载中…</p>}
                            {!mergeLoading && mergeList.length === 0 && (
                                <p className="text-muted-foreground py-6 text-center text-sm">没有可合并的订单</p>
                            )}
                            {mergeList.map((o) => {
                                const picked = mergePicked.includes(o.id)
                                return (
                                    <button
                                        key={o.id}
                                        type="button"
                                        disabled={merging}
                                        onClick={() =>
                                            setMergePicked((prev) =>
                                                picked ? prev.filter((x) => x !== o.id) : [...prev, o.id],
                                            )
                                        }
                                        className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left transition ${
                                            picked ? "border-primary bg-accent" : "hover:bg-accent"
                                        }`}
                                    >
                                        <span
                                            className={`flex size-4 shrink-0 items-center justify-center rounded border ${
                                                picked ? "bg-primary text-primary-foreground border-primary" : ""
                                            }`}
                                        >
                                            {picked && <Check className="size-3" />}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-sm font-medium">{o.order_name || "(未命名订单)"}</div>
                                            <div className="text-muted-foreground truncate text-xs">
                                                {o.customer_name || "—"}
                                            </div>
                                        </div>
                                    </button>
                                )
                            })}
                        </div>
                        {mergeCandidates.length < mergeTotal && (
                            <Button
                                variant="ghost"
                                size="sm"
                                className="w-full"
                                disabled={mergeLoading || merging}
                                onClick={() => loadMergePage(mergePage + 1)}
                            >
                                加载更多（{mergeCandidates.length}/{mergeTotal}）
                            </Button>
                        )}
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setMergeOpen(false)} disabled={merging}>
                            取消
                        </Button>
                        <Button variant="destructive" onClick={submitMerge} disabled={merging || mergePicked.length === 0}>
                            {merging ? "合并中…" : `并入本单（${mergePicked.length}）`}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={linkOpen} onOpenChange={(o) => !linkingId && setLinkOpen(o)}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>关联会话</DialogTitle>
                        <DialogDescription>
                            选一个群聊或私聊挂到这个订单上，消息记录和表单数据都以它为准。群聊挂到群聊、私聊挂到私聊。
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-2">
                        <Input
                            placeholder="搜索会话名或消息内容"
                            value={linkQuery}
                            onChange={(e) => setLinkQuery(e.target.value)}
                        />
                        <div className="max-h-[50vh] space-y-1 overflow-y-auto pr-1">
                            {linkLoading && <p className="text-muted-foreground py-6 text-center text-sm">加载中…</p>}
                            {!linkLoading && linkList.length === 0 && (
                                <p className="text-muted-foreground py-6 text-center text-sm">没有匹配的会话</p>
                            )}
                            {linkList.map((c) => (
                                <button
                                    key={c.id}
                                    type="button"
                                    disabled={!!linkingId}
                                    onClick={() => submitLink(c)}
                                    className="hover:bg-accent disabled:opacity-50 flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left transition"
                                >
                                    <div className="min-w-0 flex-1">
                                        <div className="truncate text-sm font-medium">{c.name || "(未命名会话)"}</div>
                                        <div className="text-muted-foreground truncate text-xs">
                                            {c.last_message || "(无消息)"}
                                        </div>
                                    </div>
                                    <span className="text-muted-foreground shrink-0 text-[11px]">
                                        {linkingId === c.id ? "关联中…" : c.type === "group" ? "群聊" : "私聊"}
                                    </span>
                                </button>
                            ))}
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setLinkOpen(false)} disabled={!!linkingId}>
                            取消
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}
