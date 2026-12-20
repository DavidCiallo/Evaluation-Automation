import { useEffect, useState } from "react"
import { AlertTriangle, Check, ChevronDown, ChevronRight, MailCheck, RefreshCw, Truck, X } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/client/components/ui/card"
import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { accountPoolApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import {
    VISA_PROGRESS_STEPS,
    isVisaStatusReady,
    platformLabel,
    visaProgressLabel,
    visaProgressRank,
    type PoolAccountDTO,
    type VisaProgressStatus,
} from "../../../shared/modules/account-pool/account-pool.entity"

const STATUS_BADGE_CLASS: Record<VisaProgressStatus, string> = {
    pending: "border-border bg-muted text-muted-foreground",
    transferred_to_embassy: "border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-400",
    returned_to_center: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
    awaiting_delivery: "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-400",
    completed: "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
}

function fmtTime(ts: number | null | undefined): string {
    if (!ts) return "—"
    return new Date(ts).toLocaleString("zh-CN", { hour12: false })
}

export function VisaStatusCard({
    orderId,
    orderVersion,
    reload,
}: {
    orderId: string
    orderVersion?: number
    reload?: () => void
}) {
    const auth = getAuth()
    const [accounts, setAccounts] = useState<PoolAccountDTO[]>([])
    const [loading, setLoading] = useState(true)
    const [busy, setBusy] = useState(false)
    const [syncing, setSyncing] = useState(false)
    const [expandedHistory, setExpandedHistory] = useState<Record<string, boolean>>({})

    const load = async (silent = false) => {
        if (!silent) setLoading(true)
        try {
            const res: any = await accountPoolApi.list({ order_id: orderId, auth })
            setAccounts((res?.data?.list as PoolAccountDTO[]) || [])
        } catch (e: any) {
            toast.error(`加载账号失败: ${e?.message || ""}`)
        } finally {
            if (!silent) setLoading(false)
        }
    }

    useEffect(() => {
        if (orderId) load(accounts.length > 0)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [orderId, orderVersion])

    const save = async (id: string, patch: Record<string, unknown>, okMsg?: string) => {
        setBusy(true)
        try {
            await accountPoolApi.upsert({ id, ...patch, auth } as any)
            if (okMsg) toast.success(okMsg)
            await load(true)
            reload?.()
        } catch (e: any) {
            toast.error(`保存失败: ${e?.message || ""}`)
            await load(true)
        } finally {
            setBusy(false)
        }
    }

    const syncFromEmail = async () => {
        setSyncing(true)
        try {
            const res: any = await accountPoolApi.syncVisaStatus({ order_id: orderId, limit: 100, auth })
            const data = res?.data
            if (Array.isArray(data?.list)) {
                setAccounts(data.list)
            } else {
                await load(true)
            }
            reload?.()
            if (data) {
                if (data.updated_accounts > 0 || data.alerts > 0) {
                    toast.success(
                        `同步完成：更新 ${data.updated_accounts} 个账号${data.alerts > 0 ? `，新增 ${data.alerts} 条提醒` : ""}`,
                    )
                } else {
                    toast.success(`已扫描 ${data.scanned_emails} 封近期邮件，暂无新的签证进度变化`)
                }
            }
        } catch (e: any) {
            toast.error(`同步签证状态失败: ${e?.message || ""}`)
        } finally {
            setSyncing(false)
        }
    }

    const readyCount = accounts.filter((a) => isVisaStatusReady(a.visa_status)).length
    const completedCount = accounts.filter((a) => a.visa_status === "completed").length

    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                        <CardTitle className="flex items-center gap-2">
                            <MailCheck className="size-4" />
                            签证状态
                        </CardTitle>
                        <CardDescription>
                            自动从办签邮箱读取 TLS / VFS 审理邮件推进进度，也支持手动切换与补录运单号
                        </CardDescription>
                    </div>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={syncing || loading || accounts.length === 0}
                        onClick={syncFromEmail}
                    >
                        <RefreshCw className={`mr-1 size-3.5 ${syncing ? "animate-spin" : ""}`} />
                        {syncing ? "同步中…" : "从邮箱同步"}
                    </Button>
                </div>
            </CardHeader>
            <CardContent className="space-y-3">
                {loading && <p className="text-muted-foreground text-sm">加载中…</p>}

                {!loading && accounts.length === 0 && (
                    <p className="text-muted-foreground text-sm">还没有办签账号，先在「办签账号」里建号。</p>
                )}

                {!loading && accounts.length > 0 && (
                    <p className="text-muted-foreground text-xs">
                        已进入等待邮寄/自取 {readyCount}/{accounts.length} 个账号 · 已取回 {completedCount}/{accounts.length} 个账号
                    </p>
                )}

                {accounts.map((a) => {
                    const curRank = visaProgressRank(a.visa_status)
                    const events = [...(a.visa_events || [])].reverse()
                    const showHistory = !!expandedHistory[a.id]
                    return (
                        <div key={a.id} className="space-y-3 rounded-md border px-3 py-3">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="text-sm font-medium">{a.label || `账号 ${a.seq}`}</span>
                                <span className="text-muted-foreground text-xs">{a.email || "（未填邮箱）"}</span>
                                <span className="flex flex-wrap gap-1">
                                    {a.platforms.map((p) => (
                                        <span
                                            key={p}
                                            className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-xs"
                                        >
                                            {platformLabel(p)}
                                        </span>
                                    ))}
                                </span>
                                <span className="ml-auto flex items-center gap-2">
                                    {a.visa_status_time && (
                                        <span className="text-muted-foreground text-[11px]">
                                            更新于 {fmtTime(a.visa_status_time)}
                                        </span>
                                    )}
                                    <Badge
                                        variant="outline"
                                        className={STATUS_BADGE_CLASS[a.visa_status] || STATUS_BADGE_CLASS.pending}
                                    >
                                        {a.visa_status_label || visaProgressLabel(a.visa_status)}
                                    </Badge>
                                </span>
                            </div>

                            {a.visa_alert && (
                                <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-800 dark:text-amber-300">
                                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                                    <div className="min-w-0 flex-1">
                                        <div className="font-medium">{a.visa_alert.message}</div>
                                        {a.visa_alert.email_subject && (
                                            <div className="text-muted-foreground mt-0.5 truncate text-[11px]">
                                                原邮件：{a.visa_alert.email_subject} · {fmtTime(a.visa_alert.time)}
                                            </div>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        title="忽略提醒"
                                        disabled={busy}
                                        onClick={() => save(a.id, { clear_visa_alert: true })}
                                        className="text-muted-foreground hover:text-foreground shrink-0 rounded p-0.5"
                                    >
                                        <X className="size-3.5" />
                                    </button>
                                </div>
                            )}

                            <div className="flex flex-wrap gap-1.5">
                                {VISA_PROGRESS_STEPS.map((step, idx) => {
                                    const active = a.visa_status === step.value
                                    const passed = idx < curRank
                                    return (
                                        <button
                                            key={step.value}
                                            type="button"
                                            disabled={busy}
                                            title={step.description}
                                            onClick={() => {
                                                if (active) return
                                                save(
                                                    a.id,
                                                    { visa_status: step.value },
                                                    `${a.label || `账号 ${a.seq}`} 已更新为「${step.label}」`,
                                                )
                                            }}
                                            className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition ${
                                                active
                                                    ? "border-primary bg-primary text-primary-foreground font-medium"
                                                    : passed
                                                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
                                                      : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                                            }`}
                                        >
                                            {passed && <Check className="size-3" />}
                                            <span>{step.label}</span>
                                        </button>
                                    )
                                })}
                            </div>

                            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                                <label className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
                                    <Truck className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
                                    <span className="text-muted-foreground shrink-0 text-xs">快递</span>
                                    <Input
                                        key={`${a.id}-courier-${a.visa_courier}`}
                                        defaultValue={a.visa_courier}
                                        placeholder="如 UPS / Royal Mail / 顺丰"
                                        disabled={busy}
                                        className="h-9 min-w-0 flex-1 sm:h-7 sm:w-36 sm:flex-none sm:text-xs"
                                        onBlur={(e) => {
                                            const v = e.target.value.trim()
                                            if (v === a.visa_courier) return
                                            save(a.id, { visa_courier: v })
                                        }}
                                    />
                                </label>
                                <label className="flex w-full min-w-0 items-center gap-1.5 sm:w-auto">
                                    <span className="text-muted-foreground shrink-0 text-xs">运单号</span>
                                    <Input
                                        key={`${a.id}-track-${a.visa_tracking_no}`}
                                        defaultValue={a.visa_tracking_no}
                                        placeholder="自动识别或手动填写"
                                        disabled={busy}
                                        className="h-9 min-w-0 flex-1 font-mono sm:h-7 sm:w-52 sm:flex-none sm:text-xs"
                                        onBlur={(e) => {
                                            const v = e.target.value.trim()
                                            if (v === a.visa_tracking_no) return
                                            save(a.id, { visa_tracking_no: v })
                                        }}
                                    />
                                </label>
                                {a.visa_last_mail_sync && (
                                    <span className="text-muted-foreground ml-auto text-[11px]">
                                        上次查邮：{fmtTime(a.visa_last_mail_sync)}
                                    </span>
                                )}
                            </div>

                            {events.length > 0 && (
                                <div className="border-t pt-2">
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setExpandedHistory((prev) => ({ ...prev, [a.id]: !prev[a.id] }))
                                        }
                                        className="text-muted-foreground hover:text-foreground flex items-center gap-1 text-xs"
                                    >
                                        {showHistory ? (
                                            <ChevronDown className="size-3.5" />
                                        ) : (
                                            <ChevronRight className="size-3.5" />
                                        )}
                                        <span>进度记录（{events.length}）</span>
                                        {!showHistory && events[0]?.summary && (
                                            <span className="truncate opacity-80">· 最新：{events[0].summary}</span>
                                        )}
                                    </button>
                                    {showHistory && (
                                        <div className="mt-2 space-y-1.5 pl-1">
                                            {events.map((ev) => (
                                                <div key={ev.id} className="border-l-2 pl-2.5 text-xs">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                                            {visaProgressLabel(ev.status)}
                                                        </Badge>
                                                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">
                                                            {ev.source === "manual"
                                                                ? "手动"
                                                                : ev.matched_by === "llm"
                                                                  ? "邮箱 AI"
                                                                  : "邮箱规则"}
                                                        </Badge>
                                                        <span className="text-muted-foreground text-[11px]">
                                                            {fmtTime(ev.time)}
                                                        </span>
                                                    </div>
                                                    {ev.summary && <div className="mt-0.5">{ev.summary}</div>}
                                                    {ev.email_subject && (
                                                        <div className="text-muted-foreground mt-0.5 text-[11px]">
                                                            邮件主题：{ev.email_subject}
                                                        </div>
                                                    )}
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )
                })}
            </CardContent>
        </Card>
    )
}
