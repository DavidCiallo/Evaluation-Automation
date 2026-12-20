import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { ArrowLeft, Check, Sparkles, RefreshCw, Send, MoreHorizontal, ChevronUp, ShieldOff, ShieldCheck, ExternalLink, Users, User } from "lucide-react"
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
import { Input } from "@/client/components/ui/input"
import { intentApi, orderApi, workbenchApi, exemptionApi, syncApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import {
    STANDARD_PLUGIN_ID,
    type StandardPluginData,
} from "../../../shared/modules/order/plugins/standard.manifest"

type Chat = {
    id: string
    chat_id: string
    name: string
    type: "group" | "single"
    unread: number
    last_message: string
    last_msg_time: number
    last_msg_type: string
    msg_count: number
    pending?: boolean
    last_from_role?: string
    customer_remark?: string
}
type Member = {
    id: string
    chat_id: string
    wechat_id: string
    role: "agent" | "customer" | "unknown"
    name: string
    remark: string | null
    avatar: string | null
}
type Message = {
    id: string
    msg_id: string
    chat_id: string
    from_id: string
    from_role: "agent" | "customer" | "unknown"
    msg_type: string
    content: string
    send_time: number
}
type Order = {
    id: string
    chat_id: string
    customer_name: string
    customer_remark: string
    cancelled_at: number | null
    agent_names: string[]
    data: Record<string, any>
    version: number
    create_time: number
}


function timeAgo(ts: number): string {
    if (!ts) return ""
    const diff = Date.now() - ts
    if (diff < 60_000) return "刚刚"
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
    return `${Math.floor(diff / 86_400_000)} 天前`
}

export function WorkbenchPage() {
    const params = useParams()
    const auth = getAuth()
    const [chats, setChats] = useState<Chat[]>(() => {
        try {
            const cached = sessionStorage.getItem("workbench_chats")
            return cached ? JSON.parse(cached) : []
        } catch { return [] }
    })
    const [selectedId, setSelectedId] = useState<string | null>((params.chatId as string) || null)
    const [mobilePane, setMobilePane] = useState<"list" | "chat" | "assistant">(
        params.chatId ? "chat" : "list",
    )
    const mobilePaneFocus = useRef(false)
    const listHeading = useRef<HTMLHeadingElement>(null)
    const chatHeading = useRef<HTMLHeadingElement>(null)
    const assistantHeading = useRef<HTMLHeadingElement>(null)
    const showMobilePane = (pane: typeof mobilePane) => {
        mobilePaneFocus.current = true
        setMobilePane(pane)
    }

    useLayoutEffect(() => {
        if (!mobilePaneFocus.current) return
        mobilePaneFocus.current = false
        if (window.matchMedia("(min-width: 64rem)").matches) return
        const heading = mobilePane === "list" ? listHeading
            : mobilePane === "chat" ? chatHeading : assistantHeading
        heading.current?.focus({ preventScroll: true })
    }, [mobilePane])

    const [status, setStatus] = useState<"all" | "pending">("all")
    const [kind, setKind] = useState<"all" | "group" | "single">("all")
    const [chatSearch, setChatSearch] = useState("")
    const [visibleCount, setVisibleCount] = useState(50)
    const [members, setMembers] = useState<Member[]>([])
    const [messages, setMessages] = useState<Message[]>([])
    const [drafts, setDrafts] = useState<Order[]>([])
    const [summary, setSummary] = useState<string>("")
    const [loadingChat, setLoadingChat] = useState(false)
    const [busySummary, setBusySummary] = useState(false)
    const [busyCreate, setBusyCreate] = useState(false)
    const [exempt, setExempt] = useState(false)
    const [busyExempt, setBusyExempt] = useState(false)
    const [syncing, setSyncing] = useState(false)
    const [expandedMsgIds, setExpandedMsgIds] = useState<Set<string>>(new Set())
    const scrollRef = useRef<HTMLDivElement>(null)
    const scrollPosition = useRef({ top: 0, followLatest: true })
    const currentChat = useRef(selectedId)
    const loadedChat = useRef<string | null>(null)
    const chatRequest = useRef(0)

    const selectChat = useCallback((id: string) => {
        if (currentChat.current === id) return
        currentChat.current = id
        chatRequest.current++
        scrollPosition.current = { top: 0, followLatest: true }
        loadedChat.current = null
        setMembers([])
        setMessages([])
        setDrafts([])
        setSummary("")
        setExempt(false)
        setLoadingChat(true)
        setSelectedId(id)
    }, [])

    const handleScroll = () => {
        const el = scrollRef.current
        if (!el?.clientHeight || loadingChat) return
        scrollPosition.current = {
            top: el.scrollTop,
            followLatest: el.scrollHeight - el.scrollTop - el.clientHeight < 80,
        }
    }

    const loadChats = useCallback(async () => {
        const res: any = await workbenchApi.home({ auth })
        const list: Chat[] = res?.data?.chats || []
        setChats(list)
        try { sessionStorage.setItem("workbench_chats", JSON.stringify(list)) } catch {}
    }, [auth])

    const refreshFromSource = async () => {
        if (syncing) return
        setSyncing(true)
        try {
            const res: any = await syncApi.refresh({ auth })
            if (res?.success === false) {
                toast.error(res.message || "拉取会话失败")
                return
            }
            const n = res?.data?.inserted ?? 0
            toast.success(n > 0 ? `已拉取 ${n} 条新消息` : "没有新消息")
            await loadChats()
        } catch (e: any) {
            toast.error(e?.message || "拉取会话失败")
        } finally {
            setSyncing(false)
        }
    }

    useEffect(() => {
        let alive = true
        const fetchOnce = async () => {
            const res: any = await workbenchApi.home({ auth })
            if (!alive) return
            const list: Chat[] = res?.data?.chats || []
            setChats(list)
            try { sessionStorage.setItem("workbench_chats", JSON.stringify(list)) } catch {}
            if (!currentChat.current && list.length > 0) selectChat(list[0].id)
        }
        const refresh = () => { void fetchOnce().catch(() => {}) }
        refresh()
        const id = setInterval(refresh, 30_000)
        return () => { alive = false; clearInterval(id) }
    }, [auth, selectChat])

    const loadChat = useCallback(async (chatId: string) => {
        if (currentChat.current !== chatId) return
        const request = ++chatRequest.current
        try {
            const res: any = await workbenchApi.chat({ chat_id: chatId, auth })
            if (request !== chatRequest.current) return
            const d = res?.data
            if (!d) return
            const differentChat = loadedChat.current !== chatId
            loadedChat.current = chatId
            setMembers(d.members || [])
            setMessages(d.messages || [])
            setDrafts(d.drafts || [])
            setExempt(!!d.exempt)
            if (differentChat) setSummary(d.summary || "")
        } catch {
            // Keep the last successful snapshot.
        } finally {
            if (request === chatRequest.current) setLoadingChat(false)
        }
    }, [auth])

    useEffect(() => {
        if (!selectedId) return
        const refresh = () => { void loadChat(selectedId) }
        refresh()
        const timer = setInterval(refresh, 30_000)
        return () => {
            clearInterval(timer)
            chatRequest.current++
        }
    }, [loadChat, selectedId])

    useLayoutEffect(() => {
        const el = scrollRef.current
        if (!el || loadingChat) return
        const { top, followLatest } = scrollPosition.current
        el.scrollTop = followLatest ? el.scrollHeight : top
    }, [loadingChat, messages, mobilePane, selectedId])

    const filteredChats = useMemo(() => {
        let list = chats
        if (status === "pending") list = list.filter((c) => c.pending)
        if (kind !== "all") list = list.filter((c) => c.type === kind)
        if (chatSearch.trim()) {
            const q = chatSearch.trim().toLowerCase()
            list = list.filter((c) => c.name.toLowerCase().includes(q) || c.chat_id.toLowerCase().includes(q))
        }
        return list
    }, [chats, status, kind, chatSearch])

    const visibleChats = useMemo(() => filteredChats.slice(0, visibleCount), [filteredChats, visibleCount])
    const hasMore = visibleCount < filteredChats.length

    // 群聊即订单：每个群聊至多一个订单
    const activeOrder = useMemo(() => drafts[0] || null, [drafts])

    const handleSummary = async () => {
        if (!selectedId) return
        setBusySummary(true)
        try {
            const res: any = await intentApi.summary({ chat_id: selectedId, auth })
            const text = res?.data?.summary || ""
            if (currentChat.current === selectedId) setSummary(text)
            toast.success("已生成会话小结")
        } catch (e: any) {
            toast.error(`小结失败: ${e?.message || ""}`)
        } finally {
            setBusySummary(false)
        }
    }

    // 豁免/取消豁免此会话：不计入任何统计与待回复
    const toggleExempt = async () => {
        if (!selectedId) return
        const next = !exempt
        setBusyExempt(true)
        try {
            await exemptionApi.toggleChat({ chat_id: selectedId, exempt: next, auth })
            if (currentChat.current === selectedId) setExempt(next)
            toast.success(next ? "已豁免此会话，不再纳入统计" : "已取消豁免")
            loadChats()
        } catch (e: any) {
            toast.error(`操作失败: ${e?.message || ""}`)
        } finally {
            setBusyExempt(false)
        }
    }

    const createOrderFromChat = async () => {
        if (!selectedId) return
        setBusyCreate(true)
        try {
            const res: any = await orderApi.createFromChat({ chat_id: selectedId, auth })
            if (res?.success) {
                toast.success("已手动开单")
                await loadChat(selectedId)
            } else {
                toast.error(res?.message || "开单失败")
            }
        } catch (e: any) {
            toast.error(`开单失败: ${e?.message || ""}`)
        } finally {
            setBusyCreate(false)
        }
    }

    return (
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
            <div className={mobilePane === "list" ? "flex items-center justify-between" : "hidden items-center justify-between lg:flex"}>
                <div className="flex gap-2">
                    <Badge variant={kind === "all" ? "default" : "outline"} className="cursor-pointer" onClick={() => setKind("all")}>
                        全部
                    </Badge>
                    <Badge variant={kind === "group" ? "default" : "outline"} className="cursor-pointer" onClick={() => setKind("group")}>
                        群聊
                    </Badge>
                    <Badge variant={kind === "single" ? "default" : "outline"} className="cursor-pointer" onClick={() => setKind("single")}>
                        私聊
                    </Badge>
                </div>
                <Badge
                    variant={status === "pending" ? "default" : "outline"}
                    className="cursor-pointer"
                    onClick={() => setStatus(status === "pending" ? "all" : "pending")}
                >
                    待回复
                </Badge>
            </div>

            <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] gap-3 lg:grid-cols-[minmax(0,240px)_minmax(0,1fr)_minmax(0,240px)] xl:grid-cols-[320px_minmax(0,1fr)_320px]">
                <Card className={`min-h-0 min-w-0 overflow-hidden py-0 ${mobilePane === "list" ? "" : "hidden lg:flex"}`}>
                    <div className="flex h-full flex-col">
                        <div className="border-b p-3 space-y-2">
                            <div className="flex items-center justify-between">
                                <h2 ref={listHeading} tabIndex={-1} className="text-xs font-semibold text-muted-foreground outline-none">
                                    会话 ({filteredChats.length})
                                </h2>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    className="h-6 px-2 text-xs"
                                    onClick={refreshFromSource}
                                    disabled={syncing}
                                    title="从企小码拉取最新消息"
                                >
                                    <RefreshCw className={`mr-1 size-3 ${syncing ? "animate-spin" : ""}`} /> 刷新会话
                                </Button>
                            </div>
                            <Input
                                placeholder="搜索会话..."
                                value={chatSearch}
                                onChange={(e) => { setChatSearch(e.target.value); setVisibleCount(50) }}
                                className="h-7 text-xs"
                            />
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto">
                            {visibleChats.length === 0 && (
                                <p className="text-muted-foreground p-3 text-sm">暂无会话</p>
                            )}
                            {visibleChats.map((c) => (
                                <button
                                    key={c.id}
                                    onClick={() => { selectChat(c.id); showMobilePane("chat") }}
                                    className={`hover:bg-accent flex w-full flex-col gap-1 border-b px-3 py-3 text-left lg:py-2 transition ${
                                        selectedId === c.id ? "bg-accent" : ""
                                    }`}
                                >
                                    <div className="flex items-center gap-2">
                                        {c.type === "group" ? (
                                            <Users className="text-muted-foreground/50 size-3.5 shrink-0" />
                                        ) : (
                                            <User className="text-muted-foreground/50 size-3.5 shrink-0" />
                                        )}
                                        <span className="truncate text-sm font-medium">
                                            {c.name}
                                            {c.type === "single" && c.customer_remark && (
                                                <span className="text-muted-foreground/60 ml-1 text-xs font-normal">（{c.customer_remark}）</span>
                                            )}
                                        </span>
                                        {c.pending && (
                                            <Badge variant="destructive" className="h-4 px-1 text-[10px]">
                                                待回复
                                            </Badge>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <span className="text-muted-foreground truncate text-xs">
                                            {c.last_from_role === "agent" && <span className="text-primary/70 mr-0.5">[客服]</span>}
                                            {c.last_from_role === "customer" && <span className="text-orange-500/70 mr-0.5">[客户]</span>}
                                            {c.last_message || "(无消息)"}
                                        </span>
                                        <span className="text-muted-foreground ml-auto shrink-0 text-[10px]">{timeAgo(c.last_msg_time)}</span>
                                    </div>
                                </button>
                            ))}
                            {hasMore && (
                                <button
                                    onClick={() => setVisibleCount((v) => v + 50)}
                                    className="text-muted-foreground hover:text-foreground w-full py-2 text-xs text-center transition"
                                >
                                    加载更多 ({filteredChats.length - visibleCount} 条未显示)
                                </button>
                            )}
                        </div>
                    </div>
                </Card>
                <Card className={`min-h-0 min-w-0 overflow-hidden py-0 ${mobilePane === "chat" ? "" : "hidden lg:flex"}`}>
                    <div className="flex h-full flex-col">
                        <div className="flex min-w-0 items-center gap-1 border-b px-2 py-1 lg:px-4 lg:py-2">
                            <Button variant="ghost" size="icon" className="size-10 shrink-0 lg:hidden" onClick={() => showMobilePane("list")} aria-label="返回会话列表">
                                <ArrowLeft className="size-4" />
                            </Button>
                            <h2 ref={chatHeading} tabIndex={-1} className="min-w-0 flex-1 truncate text-sm font-medium outline-none">
                                {selectedId ? chats.find((c) => c.id === selectedId)?.name || "会话" : "请选择会话"}
                            </h2>
                            <Button variant="outline" size="sm" className="h-10 shrink-0 lg:hidden" onClick={() => showMobilePane("assistant")} disabled={!selectedId}>
                                订单与助手
                            </Button>
                            <Button variant="ghost" size="sm" className="hidden lg:inline-flex" onClick={loadChats}>
                                <RefreshCw className="mr-1 size-3" /> 刷新
                            </Button>
                        </div>
                        <div ref={scrollRef} onScroll={handleScroll} className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3 sm:p-4">
                            {!selectedId && <p className="text-muted-foreground text-sm">请从左侧选择一个会话</p>}
                            {!loadingChat &&
                                messages.map((m) => {
                                    const member = members.find((mem) => mem.wechat_id === m.from_id)
                                    const displayName = member
                                        ? member.remark && member.remark !== member.name
                                            ? `${member.name}（${member.remark}）`
                                            : member.name
                                        : m.from_id
                                    const avatarUrl = member?.avatar || null
                                    const fullText = m.content || `(非文本消息: ${m.msg_type})`
                                    const isLong = fullText.length > 150
                                    const isExpanded = expandedMsgIds.has(m.id)
                                    const showTruncated = isLong && !isExpanded

                                    return (
                                        <div key={m.id} className="flex justify-start">
                                            <div className="mr-2 mt-1 flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground overflow-hidden">
                                                {avatarUrl ? (
                                                    <img src={avatarUrl} alt="" className="size-full object-cover" />
                                                ) : (
                                                    displayName.charAt(0)
                                                )}
                                            </div>
                                            <div className="min-w-0 max-w-[84%] sm:max-w-[75%]">
                                                <div className="text-muted-foreground mb-0.5 text-[10px]">
                                                    {displayName} · {new Date(m.send_time).toLocaleString("zh-CN", { hour12: false })}
                                                </div>
                                                <div className="rounded-lg bg-muted px-3 py-2 text-sm text-foreground whitespace-pre-wrap break-all relative">
                                                {m.msg_type === "image" && m.content && m.content.startsWith("/api/media/") ? (
                                                        <a href={m.content} target="_blank" rel="noopener noreferrer">
                                                            <img src={m.content} alt="图片" className="max-h-[200px] max-w-full rounded cursor-pointer hover:opacity-90 transition sm:max-w-[280px]" />
                                                        </a>
                                                    ) : showTruncated ? (
                                                        <>
                                                            {fullText.slice(0, 150)}
                                                            <span className="text-muted-foreground">...</span>
                                                            <button
                                                                onClick={() => setExpandedMsgIds(prev => { const n = new Set(prev); n.add(m.id); return n })}
                                                                className="inline-flex items-center ml-1 text-muted-foreground hover:text-foreground align-middle"
                                                                title="显示全部"
                                                            >
                                                                <MoreHorizontal className="w-3.5 h-3.5" />
                                                            </button>
                                                        </>
                                                    ) : (
                                                        <>
                                                            {fullText}
                                                            {isLong && (
                                                                <button
                                                                    onClick={() => setExpandedMsgIds(prev => { const n = new Set(prev); n.delete(m.id); return n })}
                                                                    className="inline-flex items-center ml-1 text-muted-foreground hover:text-foreground align-middle"
                                                                    title="收起"
                                                                >
                                                                    <ChevronUp className="w-3.5 h-3.5" />
                                                                </button>
                                                            )}
                                                        </>
                                                    )}
                                                </div>
                                            </div>
                                        </div>
                                    )
                                })}
                        </div>
                        <div className="border-t p-2">
                            <div className="text-muted-foreground flex items-center gap-2 px-2 text-[10px]">
                                <Send className="size-3" /> 消息通过企业微信侧发送，此处为只读视图
                            </div>
                        </div>
                    </div>
                </Card>
                <Card className={`min-h-0 min-w-0 overflow-hidden py-0 ${mobilePane === "assistant" ? "" : "hidden lg:flex"}`}>
                    <div className="flex h-full flex-col">
                        <div className="flex items-center gap-1 border-b px-2 py-1 lg:px-3 lg:py-2">
                            <Button variant="ghost" size="icon" className="size-10 shrink-0 lg:hidden" onClick={() => showMobilePane("chat")} aria-label="返回会话消息">
                                <ArrowLeft className="size-4" />
                            </Button>
                            <h2 ref={assistantHeading} tabIndex={-1} className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium outline-none">
                                <Sparkles className="text-primary size-4" /> 订单与助手
                            </h2>
                            {activeOrder?.cancelled_at ? (
                                <Badge variant="destructive">已取消</Badge>
                            ) : null}
                        </div>

                        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
                            <div className="space-y-2">
                                <div className="text-muted-foreground text-xs font-semibold uppercase">订单</div>
                                {!activeOrder && (
                                    <div className="space-y-2">
                                        <div className="text-muted-foreground rounded-md border border-dashed p-3 text-sm">
                                            暂无订单。
                                        </div>
                                        <Button
                                            size="sm"
                                            className="w-full"
                                            onClick={createOrderFromChat}
                                            disabled={busyCreate}
                                        >
                                            {busyCreate ? "创建中..." : "手动开单"}
                                        </Button>
                                    </div>
                                )}
                                {activeOrder && (
                                    <OrderStandardCard order={activeOrder} />
                                )}
                            </div>
                            <div className="space-y-2">
                                <div className="flex items-center justify-between">
                                    <span className="text-muted-foreground text-xs font-semibold uppercase">会话小结</span>
                                    <Button variant="ghost" size="sm" onClick={handleSummary} disabled={!selectedId || busySummary}>
                                        {busySummary ? <RefreshCw className="mr-1 size-3 animate-spin" /> : <Sparkles className="mr-1 size-3" />}
                                        AI 总结
                                    </Button>
                                </div>
                                {!summary ? (
                                    <div className="text-muted-foreground rounded-md border border-dashed p-3 text-sm">
                                        点击 "AI 总结" 生成会话要点
                                    </div>
                                ) : (
                                    <div className="bg-muted/50 rounded-md p-3 text-xs whitespace-pre-wrap">{summary}</div>
                                )}
                            </div>

                            <div className="space-y-2">
                                <span className="text-muted-foreground text-xs font-semibold uppercase">统计豁免</span>
                                {exempt ? (
                                    <div className="space-y-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3">
                                        <div className="flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400">
                                            <ShieldOff className="size-3.5" /> 此会话非客户（已豁免）
                                        </div>
                                        <p className="text-muted-foreground text-xs">该会话的所有消息不纳入任何指标统计，也不计入待回复。</p>
                                        <Button size="sm" variant="outline" className="w-full" onClick={toggleExempt} disabled={busyExempt || !selectedId}>
                                            {busyExempt ? <RefreshCw className="mr-1 size-3 animate-spin" /> : <ShieldCheck className="mr-1 size-3" />}
                                            取消豁免
                                        </Button>
                                    </div>
                                ) : (
                                    <div className="space-y-2 rounded-md border border-dashed p-3">
                                        <p className="text-muted-foreground text-xs">若此会话并非真实客户（如内部群 / 测试群），可豁免后不纳入统计。</p>
                                        <Button size="sm" variant="outline" className="w-full" onClick={toggleExempt} disabled={busyExempt || !selectedId}>
                                            {busyExempt ? <RefreshCw className="mr-1 size-3 animate-spin" /> : <ShieldOff className="mr-1 size-3" />}
                                            豁免此会话
                                        </Button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </Card>
            </div>
        </div>
    )
}

function OrderStandardCard({ order }: { order: Order }) {
    const navigate = useNavigate()
    const std: StandardPluginData = (order.data?.[STANDARD_PLUGIN_ID] as StandardPluginData) || {}
    const src = std.draft || std.confirmed
    const orderName = src?.order_name || order.customer_remark || order.customer_name || "未命名订单"
    const price = src?.price
    const customers = src?.customers || []
    const hasContent = !!src

    return (
        <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between">
                <Badge variant="secondary">v{order.version}</Badge>
                <span className="text-muted-foreground text-xs">{orderName}</span>
            </div>
            {!hasContent && (
                <p className="text-muted-foreground text-xs">暂无订单内容，等待 AI 提取草稿。</p>
            )}
            {hasContent && (
                <div className="space-y-1">
                    {price != null && (
                        <div className="flex justify-between gap-2 text-xs">
                            <span className="text-muted-foreground shrink-0">价格</span>
                            <span className="font-medium">¥{price}</span>
                        </div>
                    )}
                    {customers.length > 0 && (
                        <div className="space-y-0.5">
                            {customers.map((c, i) => (
                                <div key={c.id || i} className="flex items-center gap-1 text-xs">
                                    <span className="font-medium">{c.name || `客户${i + 1}`}</span>
                                    {c.visa_type && <span className="text-muted-foreground">· {c.visa_type}</span>}
                                    {c.destination && <span className="text-muted-foreground">→ {c.destination}</span>}
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
            <div className="flex gap-2">
                <Button size="sm" className="flex-1" onClick={() => navigate(`/orders/${order.id}`)}>
                    <ExternalLink className="mr-1 size-3" /> 查看详情
                </Button>
            </div>
        </div>
    )
}
