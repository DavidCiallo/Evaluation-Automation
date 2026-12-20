import { useEffect, useState } from "react"
import { AlertTriangle, Eye, EyeOff, KeyRound, Plus, Trash2, X } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"

import { Card, CardHeader, CardTitle, CardDescription, CardContent } from "@/client/components/ui/card"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { AttachmentList } from "@/client/components/AttachmentList"
import { CountryFlag, placeToIso } from "@/client/components/CountryFlag"
import { accountPoolApi, robotTaskApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import { stageBlockReason, stageNotStartedReason } from "@/client/pages/orders/StageBar"
import type { PoolAccountDTO, PoolPlatform } from "../../../shared/modules/account-pool/account-pool.entity"
import { POOL_PLATFORMS, PLATFORM_OUTPUT } from "../../../shared/modules/account-pool/account-pool.entity"
import type { RobotTaskDTO } from "../../../shared/modules/robot-task/robot-task.entity"
import type { OrderStageView } from "../../../shared/modules/order/stage"

const COUNTRY_FLAGS: Array<[RegExp, string]> = [
    [/英国|伦敦|曼彻斯特|爱丁堡|伯明翰|uk|london/i, "🇬🇧"],
    [/法国|巴黎|里昂|马赛|france|paris/i, "🇫🇷"],
    [/中国|北京|上海|广州|深圳|成都|杭州|南京|武汉|西安|重庆|china/i, "🇨🇳"],
    [/西班牙|马德里|巴塞罗那|spain/i, "🇪🇸"],
    [/意大利|罗马|米兰|italy/i, "🇮🇹"],
    [/德国|柏林|慕尼黑|法兰克福|germany/i, "🇩🇪"],
    [/冰岛|雷克雅未克|iceland/i, "🇮🇸"],
    [/挪威|奥斯陆|norway/i, "🇳🇴"],
    [/瑞士|日内瓦|苏黎世|switzerland/i, "🇨🇭"],
    [/荷兰|阿姆斯特丹|netherlands/i, "🇳🇱"],
    [/希腊|雅典|greece/i, "🇬🇷"],
    [/葡萄牙|里斯本|portugal/i, "🇵🇹"],
    [/奥地利|维也纳|austria/i, "🇦🇹"],
    [/比利时|布鲁塞尔|belgium/i, "🇧🇪"],
    [/瑞典|斯德哥尔摩|sweden/i, "🇸🇪"],
    [/丹麦|哥本哈根|denmark/i, "🇩🇰"],
    [/芬兰|赫尔辛基|finland/i, "🇫🇮"],
    [/美国|纽约|洛杉矶|旧金山|芝加哥|华盛顿|usa|us/i, "🇺🇸"],
    [/日本|东京|大阪|japan/i, "🇯🇵"],
    [/韩国|首尔|korea/i, "🇰🇷"],
    [/澳大利亚|悉尼|墨尔本|australia/i, "🇦🇺"],
    [/加拿大|多伦多|温哥华|canada/i, "🇨🇦"],
    [/新西兰|奥克兰|new zealand/i, "🇳🇿"],
    [/申根|schengen/i, "🇪🇺"],
];

function placeFlag(place: string | null | undefined): string {
    const s = String(place || "").trim();
    if (!s) return "";
    for (const [re, flag] of COUNTRY_FLAGS) {
        if (re.test(s)) return flag;
    }
    return "🏳️";
}

export function AccountPoolCard({
    orderId,
    order,
    customers,
    stages,
    reload,
    orderVersion,
}: {
    orderId: string
    order?: { visa_type?: string | null; visa_type_label?: string | null }
    customers: Array<{ id: string; name: string; departure?: string | null; destination?: string | null }>
    stages?: OrderStageView[]
    reload?: () => void
    orderVersion?: number
}) {
    const auth = getAuth()
    const [accounts, setAccounts] = useState<PoolAccountDTO[]>([])
    const [loading, setLoading] = useState(true)
    const [busy, setBusy] = useState(false)
    const [revealed, setRevealed] = useState<Record<string, string>>({})
    const [newLink, setNewLink] = useState<Record<string, string>>({})
    const [platformTab, setPlatformTab] = useState<PoolPlatform>(() => {
        if (order?.visa_type === "fr") return "fv"
        if (order?.visa_type === "es") return "bls"
        if (order?.visa_type === "schengen") return "vfs"
        return "fv"
    })
    const [showArchived, setShowArchived] = useState(false)
    const [robotTasks, setRobotTasks] = useState<Record<string, RobotTaskDTO>>({})
    const [robotStatusUnavailable, setRobotStatusUnavailable] = useState(false)
    const [robotRetrying, setRobotRetrying] = useState<string | null>(null)

    const customerName = (id: string) => customers.find((c) => c.id === id)?.name || id
    const needsFv = (a: PoolAccountDTO) => a.platforms.some((p) => PLATFORM_OUTPUT[p] === "fv_number")
    const needsTls = (a: PoolAccountDTO) => a.platforms.some((p) => PLATFORM_OUTPUT[p] === "tls_link")

    // 保存后的重取要静默：一旦置 loading，整张卡会被「加载中」替换，正在编辑的输入框就没了
    const load = async (silent = false) => {
        if (!silent) setLoading(true)
        try {
            const a: any = await accountPoolApi.list({ order_id: orderId, auth })
            setAccounts((a?.data?.list as PoolAccountDTO[]) || [])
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

    useEffect(() => {
        if (!orderId) return
        let cancelled = false
        let pending = false
        setRobotTasks({})
        const refresh = async () => {
            if (pending) return
            pending = true
            try {
                const res: any = await robotTaskApi.list({ order_id: orderId, auth })
                if (cancelled) return
                if (res?.success === false) throw new Error(res.message)
                const latest: Record<string, RobotTaskDTO> = {}
                for (const task of (res?.data?.list || []) as RobotTaskDTO[]) {
                    if (!latest[task.account_id]) latest[task.account_id] = task
                }
                setRobotTasks(latest)
                setRobotStatusUnavailable(false)
            } catch {
                if (!cancelled) setRobotStatusUnavailable(true)
            } finally {
                pending = false
            }
        }
        void refresh()
        const timer = setInterval(() => void refresh(), 8000)
        return () => { cancelled = true; clearInterval(timer) }
    }, [auth, orderId])

    const retryRobotTask = async (task: RobotTaskDTO) => {
        if (!window.confirm("请确认机器人已经停止上一轮注册或填表，然后再重试。")) return
        setRobotRetrying(task.id)
        try {
            const res: any = await robotTaskApi.retry({ id: task.id, auth })
            if (res?.success === false) throw new Error(res.message)
            const next = res?.data?.task as RobotTaskDTO | undefined
            if (!next) throw new Error("未收到新任务编号")
            setRobotTasks((tasks) => ({ ...tasks, [next.account_id]: next }))
            toast.success("已创建新任务，等待机器人领取")
        } catch (error: any) {
            toast.error(error?.message || "机器人任务重试失败")
        } finally {
            setRobotRetrying(null)
        }
    }

    const run = async (fn: () => Promise<any>, okMsg?: string) => {
        setBusy(true)
        try {
            const res: any = await fn()
            if (res?.success === false) throw new Error(res.message)
            if (okMsg) toast.success(okMsg)
            if (res?.data?.list) setAccounts(res.data.list)
            else await load(true)
            reload?.()
        } catch (e: any) {
            toast.error(e?.message || "操作失败")
        } finally {
            setBusy(false)
        }
    }

    // 回车和失焦都提交，和卡片里其他链接的失焦保存保持一致
    const commitLink = (a: PoolAccountDTO, value: string) => {
        const v = value.trim()
        if (!v) return
        setNewLink((s) => ({ ...s, [a.id]: "" }))
        run(() =>
            accountPoolApi.upsert({
                id: a.id,
                tls_links: [...a.tls_links, v],
                auth,
            }),
        )
    }

    const reveal = async (id: string) => {
        if (revealed[id]) {
            setRevealed((s) => {
                const n = { ...s }
                delete n[id]
                return n
            })
            return
        }
        try {
            const res: any = await accountPoolApi.list({ order_id: orderId, with_secret: true, auth })
            const found = (res?.data?.list as PoolAccountDTO[])?.find((x) => x.id === id)
            setRevealed((s) => ({ ...s, [id]: found?.password || "（空）" }))
        } catch (e: any) {
            toast.error(e?.message || "读取密码失败")
        }
    }

    const activeAccounts = accounts.filter((a) => !a.archived)
    const hasPlatformAccount = activeAccounts.some((a) => a.platforms.includes(platformTab))
    const archivedAccounts = accounts.filter((a) => a.archived)
    const assigned = new Set(activeAccounts.flatMap((a) => a.customer_ids))
    const unassigned = customers.filter((c) => !assigned.has(c.id))
    const poolBlocked = stageNotStartedReason(stages, "account_allocation")
    const poolProgress = stageBlockReason(stages, "account_allocation")

    return (
        <Card>
            <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <CardTitle className="flex items-center gap-2 text-lg">
                            <KeyRound className="size-4" />
                            办签账号
                        </CardTitle>
                        <CardDescription className="mt-1">
                            {poolBlocked ||
                                "决定用几个账号；给每个账号勾上要注册的平台，把客户挂上去，登记注册拿到的产物"}
                        </CardDescription>
                        {!poolBlocked && poolProgress && (
                            <p className="text-muted-foreground mt-1 text-xs">
                                还差：{poolProgress.replace(/^需先满足「[^」]*」：?/, "")}
                            </p>
                        )}
                    </div>
                    <div className="flex items-center gap-2">
                        <Button
                            size="sm"
                            variant="outline"
                            disabled={loading || busy || !!poolBlocked}
                            title={poolBlocked || `在当前 ${platformTab.toUpperCase()} 平台下新建一个账号`}
                            onClick={() => {
                                if (hasPlatformAccount && !window.confirm("当前平台已有账号。确定还需要新增一个账号？")) return
                                void run(() => accountPoolApi.plan({ order_id: orderId, platform: platformTab, add_another: hasPlatformAccount, auth }), "办签账号已更新")
                            }}
                        >
                            <Plus className="size-4" />
                            {hasPlatformAccount ? "再加一个" : "拟定"} {platformTab.toUpperCase()} 账号
                        </Button>
                    </div>
                </div>
            </CardHeader>
            <CardContent className="space-y-3">
                {loading && <p className="text-muted-foreground text-sm">加载中…</p>}

                {!loading && accounts.length === 0 && (
                    <p className="text-muted-foreground text-sm">
                        {poolBlocked ? `还不能建号：${poolBlocked}。` : "尚未建号。点「拟定账号」加一个账号。"}
                    </p>
                )}

                {unassigned.length > 0 && accounts.length > 0 && (
                    <div className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-600">
                        还有 {unassigned.length} 位客户未分配账号上：{unassigned.map((c) => c.name).join("、")}
                    </div>
                )}

                {activeAccounts.length > 0 && (() => {
                    const orderDst = customers.find((c) => c.destination)?.destination || ""
                    const platDstName = (plat: PoolPlatform) => {
                        const hit = activeAccounts.find((a) => a.platforms.includes(plat) && a.destination)?.destination
                        return hit || (plat === "bls" ? "西班牙" : plat === "fv" ? "法国" : orderDst)
                    }
                    const PLATFORM_SUB: Record<string, { flagPlace?: string; text: string }> = {
                        fv: { flagPlace: "法国", text: "France-Visas" },
                        tls: { flagPlace: platDstName("tls") || undefined, text: platDstName("tls") || "TLScontact" },
                        vfs: { flagPlace: platDstName("vfs") || undefined, text: platDstName("vfs") || "VFS Global" },
                        bls: { flagPlace: platDstName("bls") || "西班牙", text: platDstName("bls") || "BLS International" },
                        es: { flagPlace: "西班牙", text: "西班牙" },
                        other: { text: "其他平台" },
                    }
                    const tabList = POOL_PLATFORMS.filter(
                        (p) =>
                            ["fv", "tls", "vfs", "bls"].includes(p.value) ||
                            activeAccounts.some((a) => a.platforms.includes(p.value)),
                    )
                    return (
                        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                            {tabList.map((p) => {
                                const cnt = activeAccounts.filter((a) => a.platforms.includes(p.value)).length
                                const active = platformTab === p.value
                                const sub = PLATFORM_SUB[p.value] || { text: p.label }
                                return (
                                    <button
                                        key={p.value}
                                        type="button"
                                        onClick={() => setPlatformTab(p.value)}
                                        className={`flex flex-col justify-between rounded-lg border-2 px-3.5 py-2.5 text-left transition-all ${
                                            active
                                                ? "border-primary bg-primary/5 shadow-xs"
                                                : "border-border bg-card hover:border-muted-foreground/40"
                                        }`}
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-sm font-semibold">{p.label}</span>
                                            <span
                                                className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                                                    active
                                                        ? "bg-primary text-primary-foreground"
                                                        : "bg-muted text-muted-foreground"
                                                }`}
                                            >
                                                {cnt}
                                            </span>
                                        </div>
                                        <span className="text-muted-foreground mt-1.5 flex items-center gap-1.5 truncate text-xs">
                                            {sub.flagPlace && <CountryFlag place={sub.flagPlace} size="xs" />}
                                            <span className="truncate">{sub.text}</span>
                                        </span>
                                    </button>
                                )
                            })}
                        </div>
                    )
                })()}

                {activeAccounts
                    .filter((a) => a.platforms.includes(platformTab) || a.platforms.length === 0)
                    .map((a) => {
                        const showRoute = a.platforms.some((p) => p === "tls" || p === "vfs" || p === "bls")
                        const refCustomer =
                            customers.find((c) => a.customer_ids.includes(c.id)) || customers[0]
                        const depPlace = a.departure || refCustomer?.departure
                        const dstPlace = a.destination || refCustomer?.destination
                        const hasDep = !!placeToIso(depPlace)
                        const hasDst = !!placeToIso(dstPlace)
                        return (
                    <div key={a.id} className="space-y-3 rounded-md border px-3 py-3">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            <span className="text-sm font-medium">{a.label || `账号 ${a.seq}`}</span>
                            {showRoute && (hasDep || hasDst) && (
                                <span
                                    className="bg-muted/70 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs"
                                    title={`${depPlace || ""} → ${dstPlace || ""}`}
                                >
                                    {hasDep && <CountryFlag place={depPlace} size="xs" />}
                                    {hasDep && hasDst && <span className="text-muted-foreground">→</span>}
                                    {hasDst && <CountryFlag place={dstPlace} size="xs" />}
                                </span>
                            )}
                            {a.outputs_ready ? (
                                <span className="text-xs text-emerald-600">产物已齐</span>
                            ) : (
                                <span className="text-destructive text-xs">{a.outputs_missing.join("；")}</span>
                            )}
                            <Button
                                variant="ghost"
                                size="sm"
                                className="text-muted-foreground ml-auto h-8 px-2"
                                disabled={loading || busy || !!poolBlocked}
                                title={poolBlocked || "删除这个账号"}
                                onClick={() => run(() => accountPoolApi.remove({ id: a.id, auth }), "已删除账号")}
                            >
                                <Trash2 className="size-3.5" />
                            </Button>
                        </div>

                        {a.visa_alert && (() => {
                            const severe = /拒签|拒绝|取消|refus|reject|cancel/i.test(a.visa_alert.message || "")
                            return (
                                <div
                                    className={`flex flex-wrap items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs ${
                                        severe
                                            ? "border-red-500/40 bg-red-500/10 text-red-800 dark:text-red-300"
                                            : "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
                                    }`}
                                >
                                    <AlertTriangle className="size-3.5 shrink-0" />
                                    <div className="min-w-0 flex-1">
                                        <span className="font-medium">{a.visa_alert.message}</span>
                                        {a.visa_alert.email_subject && (
                                            <span className="text-muted-foreground ml-2 truncate text-[11px]">
                                                · {a.visa_alert.email_subject}
                                            </span>
                                        )}
                                    </div>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        className="h-6 shrink-0 px-2 text-[11px]"
                                        disabled={busy}
                                        onClick={() =>
                                            run(
                                                () =>
                                                    accountPoolApi.upsert({
                                                        id: a.id,
                                                        clear_visa_alert: true,
                                                        auth,
                                                    }),
                                                "已标记处理",
                                            )
                                        }
                                    >
                                        标记已处理
                                    </Button>
                                </div>
                            )
                        })()}

                        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
                            <div className="w-full min-w-0 space-y-1 sm:w-auto">
                                <span className="text-muted-foreground text-xs">平台</span>
                                <div className="flex flex-wrap items-center gap-1">
                                    {POOL_PLATFORMS.map((p) => {
                                        const on = a.platforms.includes(p.value)
                                        return (
                                            <button
                                                key={p.value}
                                                disabled={loading || busy || !!poolBlocked}
                                                title={poolBlocked || (on ? `取消注册 ${p.label}` : `这个邮箱也去注册 ${p.label}`)}
                                                className={`h-8 rounded-md border px-2.5 text-xs disabled:opacity-50 ${
                                                    on ? "border-primary text-primary" : "text-muted-foreground"
                                                }`}
                                                onClick={() =>
                                                    run(() =>
                                                        accountPoolApi.upsert({
                                                            id: a.id,
                                                            platforms: [p.value],
                                                            auth,
                                                        }),
                                                    )
                                                }
                                            >
                                                {on ? "✓ " : ""}
                                                {p.label}
                                            </button>
                                        )
                                    })}
                                </div>
                            </div>

                            <div className="w-full min-w-0 space-y-1 sm:w-auto">
                                <span className="text-muted-foreground text-xs">注册邮箱</span>
                                <Input
                                    defaultValue={a.email}
                                    placeholder="注册邮箱"
                                    className="h-9 w-full sm:h-8 sm:w-60"
                                    disabled={busy || !!poolBlocked || !!a.password}
                                    onBlur={(e) => {
                                        if (e.target.value !== a.email) {
                                            run(() => accountPoolApi.upsert({ id: a.id, email: e.target.value, auth }))
                                        }
                                    }}
                                />
                                {(a.mailbox_labels.length > 0 || a.grant_end_time) && (
                                    <div className="flex flex-wrap items-center gap-1">
                                        {a.mailbox_labels.map((l) => (
                                            <span
                                                key={l}
                                                className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-xs"
                                            >
                                                {l}
                                            </span>
                                        ))}
                                        {a.grant_end_time && (
                                            <span className="text-muted-foreground text-xs" title="邮箱授权到期时间">
                                                授权至 {new Date(a.grant_end_time).toLocaleDateString("zh-CN")}
                                            </span>
                                        )}
                                    </div>
                                )}
                            </div>

                            <div className="w-full min-w-0 space-y-1 sm:w-auto">
                                <span className="text-muted-foreground text-xs">密码</span>
                                <div className="flex items-center gap-1">
                                    <Input
                                        type="text"
                                        value={revealed[a.id] ?? (a.has_password ? "••••••••" : "")}
                                        placeholder="密码"
                                        className="h-9 min-w-0 flex-1 sm:h-8 sm:w-52 sm:flex-none"
                                        disabled={busy || !!poolBlocked || !!a.password}
                                        onChange={(e) => setRevealed((s) => ({ ...s, [a.id]: e.target.value }))}
                                        onBlur={(e) => {
                                            if (e.target.value === "••••••••") return
                                            run(() => accountPoolApi.upsert({ id: a.id, password: e.target.value, auth }))
                                        }}
                                    />
                                    <Button variant="ghost" size="sm" className="h-8 px-2" onClick={() => reveal(a.id)}>
                                        {revealed[a.id] ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                                    </Button>
                                </div>
                            </div>
                        </div>

                        <div className="bg-border h-px" />

                        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
                            <div className="space-y-1">
                                <span className="text-muted-foreground text-xs">客户</span>
                                <div className="flex min-h-8 flex-wrap items-center gap-1">
                                    {a.customer_ids.length === 0 && (
                                        <span className="text-muted-foreground text-xs">未挂客户</span>
                                    )}
                                    {customers
                                        .filter((x) => a.customer_ids.includes(x.id))
                                        .map((x) => (
                                            <button
                                                key={x.id}
                                                disabled={loading || busy || !!poolBlocked}
                                                title={poolBlocked || "点击移出，回到未分配"}
                                                className="hover:border-destructive h-8 rounded-md border px-2.5 text-xs disabled:opacity-50"
                                                onClick={() =>
                                                    run(() => accountPoolApi.assign({ order_id: orderId, account_id: "", customer_ids: [x.id], auth }))
                                                }
                                            >
                                                {x.name} ×
                                            </button>
                                        ))}
                                    {unassigned.length > 0 && (
                                        <select
                                            className="bg-background h-8 rounded-md border px-1 text-xs"
                                            disabled={loading || busy || !!poolBlocked}
                                            title={poolBlocked || undefined}
                                            value=""
                                            onChange={(e) => {
                                                const id = e.target.value
                                                if (!id) return
                                                run(() => accountPoolApi.assign({ order_id: orderId, account_id: a.id, customer_ids: [id], auth }))
                                                e.target.value = ""
                                            }}
                                        >
                                            <option value="">+ 挂到本邮箱</option>
                                            {unassigned.map((x) => (
                                                <option key={x.id} value={x.id}>
                                                    {x.name}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                </div>
                            </div>

                            <div className="min-w-0 flex-1 space-y-1">
                                {needsFv(a) &&
                                    a.customer_ids.map((cid, i) => {
                                        const value = a.fv_numbers?.[cid] ?? ""
                                        return (
                                            <div key={cid} className="grid grid-cols-[3.5rem_4rem_1fr] items-center gap-2">
                                                <span className="text-muted-foreground truncate text-xs">
                                                    {i === 0 ? "FV 号" : ""}
                                                </span>
                                                <span className="truncate text-xs">
                                                    {a.customer_ids.length > 1 ? customerName(cid) : ""}
                                                </span>
                                                <Input
                                                    defaultValue={value}
                                                    placeholder={a.customer_ids.length > 1 ? "FV 号" : `${customerName(cid)} 的 FV 号`}
                                                    disabled={loading || busy || !!poolBlocked}
                                                    className={`h-8 w-full max-w-[36rem] ${value.trim() ? "" : "border-destructive/60"}`}
                                                    onBlur={(e) => {
                                                        const v = e.target.value.trim()
                                                        if (v === value) return
                                                        run(() =>
                                                            accountPoolApi.upsert({
                                                                id: a.id,
                                                                fv_numbers: { ...a.fv_numbers, [cid]: v },
                                                                auth,
                                                            }),
                                                        )
                                                    }}
                                                />
                                            </div>
                                        )
                                    })}

                                {needsFv(a) && a.customer_ids.length === 0 && (
                                    <div className="grid grid-cols-[3.5rem_4rem_1fr] items-center gap-2">
                                        <span className="text-muted-foreground truncate text-xs">FV 号</span>
                                        <span />
                                        <span className="text-muted-foreground text-xs">先挂客户，再填各自的 FV 号</span>
                                    </div>
                                )}

                                {needsTls(a) &&
                                    a.tls_links.map((l, i) => (
                                        <div key={i} className="grid grid-cols-[3.5rem_4rem_1fr] items-center gap-2">
                                            <span className="text-muted-foreground truncate text-xs">
                                                {i === 0 ? "TLS 链接" : ""}
                                            </span>
                                            <span />
                                            <div className="flex items-center gap-2">
                                                <Input
                                                    defaultValue={l}
                                                    placeholder="签署链接"
                                                    disabled={loading || busy || !!poolBlocked}
                                                    className="h-8 w-full max-w-[36rem]"
                                                    onBlur={(e) => {
                                                        const v = e.target.value.trim()
                                                        if (v === l) return
                                                        const next = a.tls_links.map((x, j) => (j === i ? v : x))
                                                        run(() => accountPoolApi.upsert({ id: a.id, tls_links: next, auth }))
                                                    }}
                                                />
                                                <button
                                                    disabled={loading || busy || !!poolBlocked}
                                                    title={poolBlocked || "删除这条链接"}
                                                    className="text-muted-foreground hover:text-destructive disabled:opacity-50"
                                                    onMouseDown={(e) => {
                                                        e.preventDefault()
                                                        run(() =>
                                                            accountPoolApi.upsert({
                                                                id: a.id,
                                                                tls_links: a.tls_links.filter((_, j) => j !== i),
                                                                auth,
                                                            }),
                                                        )
                                                    }}
                                                >
                                                    <X className="size-4" />
                                                </button>
                                            </div>
                                        </div>
                                    ))}

                                {needsTls(a) && a.tls_links.length === 0 && (
                                    <div className="grid grid-cols-[3.5rem_4rem_1fr] items-center gap-2">
                                        <span className="text-muted-foreground truncate text-xs">TLS 链接</span>
                                        <span />
                                        <Input
                                            value={newLink[a.id] ?? ""}
                                            placeholder="+ 加入链接，回车或点别处确认"
                                            className="h-8 w-full max-w-[36rem]"
                                            disabled={loading || busy || !!poolBlocked}
                                            onChange={(e) => setNewLink((s) => ({ ...s, [a.id]: e.target.value }))}
                                            onBlur={(e) => commitLink(a, e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Enter") commitLink(a, e.currentTarget.value)
                                            }}
                                        />
                                    </div>
                                )}

                                {!needsFv(a) && !needsTls(a) && (
                                    <span className="text-muted-foreground text-xs">
                                        本账号的平台只要求注册，不需要登记产物
                                    </span>
                                )}
                            </div>
                        </div>

                        {a.error && <p className="text-destructive text-xs">{a.error}</p>}
                        {robotStatusUnavailable && a.task_id && <p className="text-muted-foreground text-xs">暂时无法读取机器人状态</p>}
                        {robotTasks[a.id] && (
                            <div className="flex flex-wrap items-center gap-2 rounded border px-2 py-1 text-xs">
                                <span>机器人任务 · {robotTasks[a.id].status === "dispatched" ? "等待机器人回调" : robotTasks[a.id].status_label}</span>
                                {robotTasks[a.id].error && <span className="text-destructive">{robotTasks[a.id].error}</span>}
                                {robotTasks[a.id].status === "failed" && !a.archived && (
                                    <Button size="sm" variant="outline" disabled={robotRetrying !== null} onClick={() => void retryRobotTask(robotTasks[a.id])}>
                                        重试机器人任务
                                    </Button>
                                )}
                            </div>
                        )}

                        <AttachmentList
                            value={a.vouchers || []}
                            onChange={(next) =>
                                run(async () => {
                                    await accountPoolApi.upsert({ id: a.id, vouchers: next, auth } as any)
                                })
                            }
                            uploadedBy="pool-voucher"
                            label="办签凭证"
                            disabled={loading || busy || !!poolBlocked}
                            emptyHint={poolBlocked || undefined}
                        />
                    </div>
                        )
                    })}

                {archivedAccounts.length > 0 && (
                    <div className="border-t pt-3">
                        <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground text-xs font-medium"
                            onClick={() => setShowArchived((v) => !v)}
                        >
                            {showArchived ? "收起" : "展开"}历史 / 已归档账号（{archivedAccounts.length}，不参与阶段校验）
                        </button>
                        {showArchived && (
                            <div className="mt-2 space-y-2">
                                {archivedAccounts.map((a) => (
                                    <div
                                        key={a.id}
                                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
                                    >
                                        <div className="flex items-center gap-2">
                                            <span className="font-medium text-foreground/80">
                                                {a.label || `账号 ${a.seq}`}
                                            </span>
                                            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
                                                {a.platforms_label}
                                            </span>
                                            {a.destination && (
                                                <span className="inline-flex items-center gap-1">
                                                    <CountryFlag place={a.destination} size="xs" />
                                                    {a.destination}
                                                </span>
                                            )}
                                            {a.email && <span className="font-mono">{a.email}</span>}
                                        </div>
                                        {a.archived_reason && (
                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px]">
                                                {a.archived_reason}
                                            </span>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </CardContent>
        </Card>
    )
}
