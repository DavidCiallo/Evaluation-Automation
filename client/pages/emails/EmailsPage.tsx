import "./email-management-table.css"
import { useEffect, useRef, useState } from "react"
import {
    Loader2, RefreshCw, Mail, MailPlus, ScanSearch, Wand2, Paperclip, Download, Search,
    Inbox, Server, KeyRound, Route, ShieldAlert, ExternalLink, Trash2, Copy, Send, Archive,
} from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { Label } from "@/client/components/ui/label"
import { Textarea } from "@/client/components/ui/textarea"
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose,
} from "@/client/components/ui/dialog"
import {
    Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/client/components/ui/table"
import { emailApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import type { EmailDTO, MailboxInfo } from "../../../shared/modules/email/email.entity"
import { MailboxPoolTab } from "./MailboxPoolTab"
import { GrantsTab } from "./GrantsTab"
import { StrategiesTab } from "./StrategiesTab"
import { SafetyTab } from "./SafetyTab"

import { NamailTab } from "./NamailTab"

const SENDER_DOMAINS = ["ehex.cc", "noworrytourism.cn", "163.com"]
const PAGE_SIZE = 15

type TabKey = "inbox" | "namail" | "mailboxes" | "grants" | "strategies" | "safety"

type EmailDetailData = {
    id: string
    from: string
    to: string
    subject: string
    time: number
    text: string
    html: string
    attachments: Array<{ name?: string; filename?: string; index?: number; size?: number }> | null
    codes: string[]
}

function parseEmailAddr(raw: string): { name: string; email: string } {
    const s = String(raw || "").trim()
    if (!s) return { name: "—", email: "" }
    const m = s.match(/^(.*?)\s*<([^>]+)>$/)
    if (m) {
        const name = m[1].replace(/^["']|["']$/g, "").trim()
        const email = m[2].trim()
        return { name: name || email, email }
    }
    return { name: s, email: s }
}

function formatRelTime(ts: number): string {
    if (!ts) return "—"
    const d = new Date(ts)
    const now = new Date()
    const hhmm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
    if (d.toDateString() === now.toDateString()) return `今天 ${hhmm}`
    const yesterday = new Date(now)
    yesterday.setDate(yesterday.getDate() - 1)
    if (d.toDateString() === yesterday.toDateString()) return `昨天 ${hhmm}`
    const mm = String(d.getMonth() + 1).padStart(2, "0")
    const dd = String(d.getDate()).padStart(2, "0")
    if (d.getFullYear() === now.getFullYear()) return `${mm}-${dd} ${hhmm}`
    return `${d.getFullYear()}-${mm}-${dd}`
}

function fmtFullTime(ts: number): string {
    if (!ts) return "—"
    return new Date(ts).toLocaleString("zh-CN", { hour12: false })
}

export function EmailsPage() {
    const auth = getAuth()
    const [activeTab, setActiveTab] = useState<TabKey>("inbox")
    const [baseUrl, setBaseUrl] = useState("")
    const [mailboxes, setMailboxes] = useState<MailboxInfo[]>([])
    const [quickGrantMailbox, setQuickGrantMailbox] = useState<MailboxInfo | null>(null)

    useEffect(() => {
        emailApi.mailboxes({ auth })
            .then((res: any) => {
                if (res?.data?.base_url) setBaseUrl(res.data.base_url)
                if (Array.isArray(res?.data?.list)) setMailboxes(res.data.list)
            })
            .catch(() => {})
    }, []) // eslint-disable-line react-hooks/exhaustive-deps

    const tabs: Array<{ key: TabKey; label: string; icon: any }> = [
        { key: "inbox", label: "收件箱", icon: Inbox },
        { key: "namail", label: "Namail (163/yeah)", icon: Mail },
        { key: "mailboxes", label: "邮箱池", icon: Server },
        { key: "grants", label: "临时授权", icon: KeyRound },
        { key: "strategies", label: "转发策略", icon: Route },
        { key: "safety", label: "安全规则", icon: ShieldAlert },
    ]

    return (
        <div className="flex min-w-0 flex-1 flex-col gap-3 lg:min-h-[calc(100vh-8rem)]">
            <div className="flex min-w-0 flex-col items-start gap-2 border-b pb-2 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex w-full min-w-0 items-center gap-1 overflow-x-auto pb-1 lg:w-auto lg:flex-wrap lg:overflow-visible lg:pb-0">
                    {tabs.map((t) => {
                        const Icon = t.icon
                        const active = activeTab === t.key
                        return (
                            <Button
                                key={t.key}
                                size="sm"
                                variant={active ? "default" : "ghost"}
                                className="h-10 shrink-0 gap-1.5 whitespace-nowrap text-xs lg:h-8"
                                aria-pressed={active}
                                onClick={() => setActiveTab(t.key)}
                            >
                                <Icon className="size-3.5" />
                                {t.label}
                            </Button>
                        )
                    })}
                </div>
                {baseUrl && (
                    <a
                        href={baseUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs transition"
                    >
                        独立邮箱后台 <ExternalLink className="size-3" />
                    </a>
                )}
            </div>

            {activeTab === "inbox" && <InboxTab auth={auth} mailboxes={mailboxes} />}
            {activeTab === "namail" && <NamailTab auth={auth} />}
            {activeTab === "mailboxes" && (
                <MailboxPoolTab
                    auth={auth}
                    onBaseUrl={setBaseUrl}
                    onQuickGrant={(mb) => {
                        setQuickGrantMailbox(mb)
                        setActiveTab("grants")
                    }}
                />
            )}
            {activeTab === "grants" && (
                <GrantsTab
                    auth={auth}
                    preselectedMailbox={quickGrantMailbox}
                    onClearPreselect={() => setQuickGrantMailbox(null)}
                />
            )}
            {activeTab === "strategies" && <StrategiesTab auth={auth} />}
            {activeTab === "safety" && <SafetyTab auth={auth} />}
        </div>
    )
}

function InboxTab({ auth, mailboxes }: { auth: string; mailboxes: MailboxInfo[] }) {
    const [emails, setEmails] = useState<EmailDTO[]>([])
    const [total, setTotal] = useState(0)
    const [page, setPage] = useState(1)
    const [searchInput, setSearchInput] = useState("")
    const [keyword, setKeyword] = useState("")
    const [selTo, setSelTo] = useState("")
    const [contentFilter, setContentFilter] = useState<"all" | "code" | "links" | "attachments">("all")
    const [onlyBlocked, setOnlyBlocked] = useState(false)
    const [loading, setLoading] = useState(false)
    const [scanning, setScanning] = useState(false)

    const [selected, setSelected] = useState<Set<string>>(new Set())
    const [archiving, setArchiving] = useState(false)

    const [detailOpen, setDetailOpen] = useState(false)
    const [selEmailId, setSelEmailId] = useState<string | null>(null)
    const [detail, setDetail] = useState<EmailDetailData | null>(null)
    const [loadingDetail, setLoadingDetail] = useState(false)
    const [summarizing, setSummarizing] = useState(false)
    const [summary, setSummary] = useState<{ summary: string; intent: string } | null>(null)
    const [replyOpen, setReplyOpen] = useState(false)
    const [composeOpen, setComposeOpen] = useState(false)

    useEffect(() => {
        const t = setTimeout(() => {
            setKeyword(searchInput.trim())
            setPage(1)
        }, 300)
        return () => clearTimeout(t)
    }, [searchInput])

    const emailRequest = useRef(0)

    const loadEmails = async (p = page) => {
        const request = ++emailRequest.current
        setLoading(true)
        try {
            const res: any = await emailApi.list({
                to: selTo || undefined,
                keyword: keyword || undefined,
                blocked: onlyBlocked,
                has_code: contentFilter === "code" || undefined,
                has_links: contentFilter === "links" || undefined,
                has_attachments: contentFilter === "attachments" || undefined,
                page: p,
                limit: PAGE_SIZE,
                auth,
            })
            if (request !== emailRequest.current) return
            setEmails((res?.data?.list as EmailDTO[]) || [])
            setTotal(Number(res?.data?.total || 0))
            setPage(p)
        } catch (e: any) {
            if (request !== emailRequest.current) return
            toast.error(`加载邮件失败: ${e?.message || ""}`)
        } finally {
            if (request === emailRequest.current) setLoading(false)
        }
    }

    useEffect(() => {
        setSelected(new Set())
        loadEmails(1)
        return () => { emailRequest.current++ }
    }, [selTo, keyword, contentFilter, onlyBlocked]) // eslint-disable-line react-hooks/exhaustive-deps

    const doScan = async () => {
        setScanning(true)
        try {
            const res: any = await emailApi.scanEmails({ auth })
            toast.success(`扫描完成：检查 ${res?.data?.scanned ?? 0} 封，新入库 ${res?.data?.imported ?? 0} 封`)
            loadEmails(1)
        } catch (e: any) {
            toast.error(`扫描失败: ${e?.message || ""}`)
        } finally {
            setScanning(false)
        }
    }

    const openDetail = async (email: EmailDTO) => {
        setSelEmailId(email.id)
        setDetail(null)
        setSummary(null)
        setDetailOpen(true)
        setLoadingDetail(true)
        try {
            const res: any = await emailApi.detail({ id: email.id, auth })
            setDetail(res?.data?.email || null)
        } catch (e: any) {
            toast.error(`加载详情失败: ${e?.message || ""}`)
        } finally {
            setLoadingDetail(false)
        }
    }

    const doDeleteEmail = async (id: string) => {
        if (!window.confirm("确认归档/删除这封邮件？")) return
        try {
            await emailApi.deleteEmail({ id, auth })
            toast.success("已归档")
            setDetailOpen(false)
            setSelEmailId(null)
            setDetail(null)
            loadEmails(page)
        } catch (e: any) {
            toast.error(`归档失败: ${e?.message || ""}`)
        }
    }

    const doArchiveSelected = async () => {
        const ids = Array.from(selected)
        if (ids.length === 0 || archiving) return
        setArchiving(true)
        try {
            await Promise.all(ids.map((id) => emailApi.deleteEmail({ id, auth })))
            toast.success(`已归档 ${ids.length} 封邮件`)
            setSelected(new Set())
            loadEmails(page)
        } catch (e: any) {
            toast.error(`批量归档失败: ${e?.message || ""}`)
        } finally {
            setArchiving(false)
        }
    }

    const doSummarize = async () => {
        if (!selEmailId) return
        setSummarizing(true)
        try {
            const res: any = await emailApi.summarize({ id: selEmailId, auth })
            setSummary(res?.data || null)
        } catch (e: any) {
            toast.error(`AI 摘要失败: ${e?.message || ""}`)
        } finally {
            setSummarizing(false)
        }
    }

    const downloadAttachment = async (index: number, name: string) => {
        if (!selEmailId) return
        try {
            const res = await fetch("/api/email/attachment", {
                method: "POST",
                headers: { "Content-Type": "application/json", Authorization: auth || "" },
                body: JSON.stringify({ id: selEmailId, index }),
            })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const blob = await res.blob()
            const url = URL.createObjectURL(blob)
            const a = document.createElement("a")
            a.href = url
            a.download = name || `attachment_${index}`
            a.click()
            URL.revokeObjectURL(url)
        } catch (e: any) {
            toast.error(`附件下载失败: ${e?.message || ""}`)
        }
    }

    const copyCode = async (code: string, e?: React.MouseEvent) => {
        e?.stopPropagation()
        try {
            await navigator.clipboard.writeText(code)
            toast.success(`验证码 ${code} 已复制`)
        } catch {
            toast.error("复制失败")
        }
    }

    const allSelected = emails.length > 0 && emails.every((e) => selected.has(e.id))
    const toggleSelectAll = () => {
        if (allSelected) {
            setSelected(new Set())
        } else {
            setSelected(new Set(emails.map((e) => e.id)))
        }
    }
    const toggleSelect = (id: string) => {
        setSelected((prev) => {
            const next = new Set(prev)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

    return (
        <div className="flex min-w-0 flex-1 flex-col gap-3">
            {/* 顶部单行筛选栏（对齐线上 Email-Typer 视图） */}
            <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-0 basis-full sm:min-w-52 sm:flex-1">
                    <Search className="text-muted-foreground absolute left-2.5 top-1/2 size-4 -translate-y-1/2" />
                    <Input
                        className="h-9 pl-8 text-sm"
                        placeholder="搜索发件人 / 收件人 / 主题（如 预约信、NSVisa、伦敦、曼彻斯特、爱丁堡）…"
                        value={searchInput}
                        onChange={(e) => setSearchInput(e.target.value)}
                    />
                </div>

                <select
                    className="border-input bg-background h-10 min-w-0 flex-1 rounded-md border px-2.5 text-sm sm:h-9 sm:min-w-48 sm:max-w-xs"
                    aria-label="收件邮箱"
                    value={selTo}
                    onChange={(e) => setSelTo(e.target.value)}
                >
                    <option value="">全部收件邮箱</option>
                    {mailboxes.map((m) => (
                        <option key={m.id} value={m.address}>
                            {m.address}{m.note ? ` · ${m.note}` : m.name && m.name !== m.address ? ` · ${m.name}` : ""}
                        </option>
                    ))}
                </select>

                <select
                    className="border-input bg-background h-10 w-28 rounded-md border px-2.5 text-sm sm:h-9 sm:w-32"
                    aria-label="邮件内容筛选"
                    value={contentFilter}
                    onChange={(e) => setContentFilter(e.target.value as any)}
                >
                    <option value="all">全部内容</option>
                    <option value="code">携带验证码</option>
                    <option value="links">携带链接</option>
                    <option value="attachments">携带附件</option>
                </select>

                <div className="ml-auto flex w-full flex-wrap items-center justify-end gap-1.5 sm:w-auto">
                    <Button
                        size="sm"
                        variant={onlyBlocked ? "destructive" : "outline"}
                        className="h-9 gap-1.5 text-xs"
                        onClick={() => setOnlyBlocked((v) => !v)}
                        title="切换查看已拦截邮件"
                    >
                        <ShieldAlert className="size-3.5" />
                        {onlyBlocked ? "返回收件箱" : "已拦截"}
                    </Button>
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-9 gap-1.5 text-xs"
                        onClick={() => setComposeOpen(true)}
                    >
                        <Send className="size-3.5" />
                        写邮件
                    </Button>
                    <Button
                        size="icon"
                        variant="ghost"
                        className="size-9"
                        onClick={doScan}
                        disabled={scanning}
                        title="扫描入库新邮件"
                    >
                        <Inbox className={`size-4 ${scanning ? "animate-pulse" : ""}`} />
                    </Button>
                    <Button
                        size="icon"
                        variant="ghost"
                        className="size-9"
                        onClick={() => loadEmails(page)}
                        disabled={loading}
                        title="刷新"
                    >
                        <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
                    </Button>
                </div>
            </div>

            {/* 常用快捷关键词筛选 */}
            <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground text-xs">快捷搜索：</span>
                {["NSVisa", "预约信", "伦敦", "曼彻斯特", "曼城", "爱丁堡", "London", "Manchester", "Edinburgh"].map((kw) => {
                    const active = searchInput.trim().toLowerCase() === kw.toLowerCase()
                    return (
                        <button
                            key={kw}
                            type="button"
                            onClick={() => setSearchInput(active ? "" : kw)}
                            className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                                active
                                    ? "border-primary bg-primary text-primary-foreground"
                                    : "border-border bg-muted/40 text-muted-foreground hover:bg-muted"
                            }`}
                        >
                            {kw}
                        </button>
                    )
                })}
            </div>

            <div className={`min-w-0 rounded-lg border bg-card shadow-xs transition-opacity lg:hidden ${loading ? "opacity-60" : ""}`}>
                <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5">
                    <label className="flex min-h-9 items-center gap-2 text-xs">
                        <input type="checkbox" className="accent-primary size-4" checked={allSelected} onChange={toggleSelectAll} />
                        选择本页
                    </label>
                    {selected.size > 0 && (
                        <Button size="sm" variant="outline" disabled={archiving} onClick={doArchiveSelected}>
                            <Archive className="size-3.5" /> 归档 ({selected.size})
                        </Button>
                    )}
                </div>
                {emails.length === 0 && (
                    <p className="text-muted-foreground px-3 py-8 text-center text-sm">
                        {loading ? "加载中…" : "暂无邮件"}
                    </p>
                )}
                <ul className="divide-y">
                    {emails.map((email) => {
                        const sender = parseEmailAddr(email.from)
                        const recipient = parseEmailAddr(email.to)
                        const subject = email.subject || "（无主题）"
                        return (
                            <li key={email.id} className="flex gap-2 px-3 py-2">
                                <label className="flex min-h-11 min-w-9 items-start justify-center pt-2">
                                    <input
                                        type="checkbox"
                                        className="accent-primary size-4"
                                        aria-label={`选择邮件 ${subject}`}
                                        checked={selected.has(email.id)}
                                        onChange={() => toggleSelect(email.id)}
                                    />
                                </label>
                                <div className="min-w-0 flex-1">
                                    <button type="button" className="w-full min-w-0 space-y-0.5 rounded text-left" onClick={() => void openDetail(email)}>
                                        <span className="flex min-w-0 items-center gap-2 text-xs">
                                            <span className="min-w-0 flex-1 truncate font-medium">{sender.name || sender.email || "未知发件人"}</span>
                                            <time className="text-muted-foreground shrink-0 whitespace-nowrap">{formatRelTime(email.time)}</time>
                                        </span>
                                        <span className="flex min-w-0 items-start gap-1.5 text-sm">
                                            {email.blocked && <Badge variant="destructive" className="shrink-0">拦截</Badge>}
                                            <span className="min-w-0 wrap-anywhere font-medium">{subject}</span>
                                            {email.has_attachments && <Paperclip className="text-muted-foreground size-3.5 shrink-0" aria-label="有附件" />}
                                        </span>
                                        <span className="text-muted-foreground block truncate text-xs">收件：{recipient.email || recipient.name || "—"}</span>
                                    </button>
                                    {!!email.codes?.length && (
                                        <div className="mt-1 flex flex-wrap gap-1">
                                            {email.codes.map((code) => (
                                                <button
                                                    key={code}
                                                    type="button"
                                                    className="bg-primary/10 text-primary min-h-8 rounded px-2 font-mono text-xs"
                                                    aria-label={`复制验证码 ${code}`}
                                                    onClick={(event) => copyCode(code, event)}
                                                >
                                                    {code}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            </li>
                        )
                    })}
                </ul>
            </div>
            <div className={`hidden rounded-lg border bg-card shadow-xs transition-opacity lg:block ${loading ? "opacity-60" : ""}`}>
                <Table className="min-w-[820px] table-fixed">
                    <TableHeader>
                        <TableRow>
                            <TableHead className="h-11 w-12 pl-4">
                                <input
                                    type="checkbox"
                                    className="accent-primary size-4 cursor-pointer"
                                    checked={allSelected}
                                    onChange={toggleSelectAll}
                                />
                            </TableHead>
                            <TableHead className="h-11 w-52">发件人</TableHead>
                            <TableHead className="h-11 w-52">收件人</TableHead>
                            <TableHead className="h-11">主题</TableHead>
                            <TableHead className="h-11 w-48">
                                <div className="flex items-center justify-between gap-2">
                                    <span>时间</span>
                                    {selected.size > 0 && (
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-7 gap-1 px-2 text-xs"
                                            disabled={archiving}
                                            onClick={doArchiveSelected}
                                        >
                                            <Archive className="size-3" />
                                            归档 ({selected.size})
                                        </Button>
                                    )}
                                </div>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {!loading && emails.length === 0 ? (
                            <TableRow>
                                <TableCell colSpan={5} className="text-muted-foreground h-28 text-center text-sm">
                                    暂无邮件
                                </TableCell>
                            </TableRow>
                        ) : (
                            emails.map((email) => {
                                const fromInfo = parseEmailAddr(email.from)
                                const toInfo = parseEmailAddr(email.to)
                                const codes = email.codes || []
                                return (
                                    <TableRow
                                        key={email.id}
                                        className="cursor-pointer"
                                        onClick={() => openDetail(email)}
                                    >
                                        <TableCell className="w-12 pl-4" onClick={(e) => e.stopPropagation()}>
                                            <input
                                                type="checkbox"
                                                className="accent-primary size-4 cursor-pointer"
                                                checked={selected.has(email.id)}
                                                onChange={() => toggleSelect(email.id)}
                                            />
                                        </TableCell>
                                        <TableCell>
                                            <div className="overflow-hidden">
                                                <div className="h-5 truncate text-sm font-medium" title={fromInfo.name}>
                                                    {fromInfo.name}
                                                </div>
                                                <div className="text-muted-foreground h-4 truncate text-xs" title={fromInfo.email}>
                                                    {fromInfo.email}
                                                </div>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="overflow-hidden">
                                                <div className="h-5 truncate text-sm" title={toInfo.name}>
                                                    {toInfo.name}
                                                </div>
                                                <div className="text-muted-foreground h-4 truncate text-xs" title={toInfo.email}>
                                                    {toInfo.email}
                                                </div>
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            <div className="flex h-5 min-w-0 items-center gap-1.5">
                                                {email.blocked && (
                                                    <Badge variant="destructive" className="shrink-0 px-1.5 py-0 text-[10px]">
                                                        拦截
                                                    </Badge>
                                                )}
                                                <span className="truncate text-sm" title={email.subject}>
                                                    {email.subject || "（无主题）"}
                                                </span>
                                                {email.has_attachments && (
                                                    <Paperclip className="text-muted-foreground size-3.5 shrink-0" />
                                                )}
                                            </div>
                                            <div className="mt-1 flex h-5 flex-wrap gap-1">
                                                {codes.map((code) => (
                                                    <button
                                                        key={code}
                                                        type="button"
                                                        title="点击复制验证码"
                                                        className="bg-primary/10 text-primary hover:bg-primary/20 cursor-pointer rounded px-1.5 py-0.5 font-mono text-xs font-semibold tracking-wider transition-colors"
                                                        onClick={(e) => copyCode(code, e)}
                                                    >
                                                        {code}
                                                    </button>
                                                ))}
                                            </div>
                                        </TableCell>
                                        <TableCell className="text-muted-foreground whitespace-nowrap text-sm">
                                            {formatRelTime(email.time)}
                                        </TableCell>
                                    </TableRow>
                                )
                            })
                        )}
                    </TableBody>
                </Table>
            </div>

            {/* 底部分页 */}
            <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">共 {total} 封</span>
                <div className="flex items-center gap-2">
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={page <= 1 || loading}
                        onClick={() => loadEmails(page - 1)}
                    >
                        上一页
                    </Button>
                    <span className="text-muted-foreground text-xs">
                        {page} / {totalPages}
                    </span>
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={page >= totalPages || loading}
                        onClick={() => loadEmails(page + 1)}
                    >
                        下一页
                    </Button>
                </div>
            </div>

            {/* 宽敞的邮件详情弹窗（支持 AI 摘要、回复、附件与验证码复制） */}
            <Dialog open={detailOpen} onOpenChange={(v) => { if (!v) setDetailOpen(false) }}>
                <DialogContent className="flex h-[90dvh] max-h-[90dvh] w-[calc(100%-1rem)] max-w-[calc(100%-1rem)] flex-col gap-3 p-3 sm:w-[92vw] sm:max-w-6xl sm:gap-4 sm:p-6">
                    <DialogHeader className="min-w-0 text-left">
                        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 pr-6">
                            <DialogTitle className="min-w-0 wrap-anywhere text-base leading-snug">
                                {detail?.subject || "邮件详情"}
                            </DialogTitle>
                            {detail && (
                                <div className="flex shrink-0 items-center gap-1.5">
                                    <Button size="sm" variant="outline" onClick={doSummarize} disabled={summarizing}>
                                        {summarizing ? <Loader2 className="mr-1 size-3 animate-spin" /> : <ScanSearch className="mr-1 size-3" />}
                                        AI 摘要
                                    </Button>
                                    <Button size="sm" onClick={() => setReplyOpen(true)}>
                                        <Wand2 className="mr-1 size-3" /> 回复
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        className="px-2 text-destructive hover:text-destructive"
                                        onClick={() => doDeleteEmail(detail.id)}
                                        title="归档/删除"
                                    >
                                        <Trash2 className="size-3.5" />
                                    </Button>
                                </div>
                            )}
                        </div>
                        {detail && (
                            <div className="text-muted-foreground flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs [&>span]:min-w-0 [&>span]:wrap-anywhere">
                                <span><Badge variant="outline" className="mr-1 px-1 py-0 text-[10px]">发件</Badge>{detail.from}</span>
                                <span><Badge variant="outline" className="mr-1 px-1 py-0 text-[10px]">收件</Badge>{detail.to}</span>
                                <span><Badge variant="outline" className="mr-1 px-1 py-0 text-[10px]">时间</Badge>{fmtFullTime(detail.time)}</span>
                            </div>
                        )}
                    </DialogHeader>

                    {loadingDetail || !detail ? (
                        <div className="text-muted-foreground flex h-48 items-center justify-center gap-1.5 text-sm">
                            <Loader2 className="size-4 animate-spin" /> 加载邮件正文…
                        </div>
                    ) : (
                        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                            {detail.codes && detail.codes.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-muted-foreground text-xs">验证码：</span>
                                    {detail.codes.map((c) => (
                                        <button
                                            key={c}
                                            type="button"
                                            onClick={() => copyCode(c)}
                                            className="bg-primary/10 text-primary hover:bg-primary/20 inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 font-mono text-xs font-semibold"
                                        >
                                            {c} <Copy className="size-3" />
                                        </button>
                                    ))}
                                </div>
                            )}
                            {summary && (
                                <div className="rounded-md border bg-muted/40 p-2.5 text-xs">
                                    <Badge variant="outline" className="mr-1.5 px-1.5 text-[10px]">{summary.intent}</Badge>
                                    {summary.summary}
                                </div>
                            )}
                            {detail.attachments && detail.attachments.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                    {detail.attachments.map((a, i) => (
                                        <Button
                                            key={i}
                                            size="sm"
                                            variant="outline"
                                            className="h-7 text-xs"
                                            onClick={() => downloadAttachment(a.index ?? i, a.filename || a.name || `attachment_${i}`)}
                                        >
                                            <Download className="mr-1 size-3" />
                                            {a.filename || a.name || `附件${i + 1}`}
                                        </Button>
                                    ))}
                                </div>
                            )}
                            {detail.html ? (
                                <iframe
                                    title="email-html"
                                    className="min-h-[420px] w-full flex-1 rounded-md border bg-white"
                                    sandbox=""
                                    srcDoc={detail.html}
                                />
                            ) : (
                                <pre className="bg-muted/20 min-h-[240px] whitespace-pre-wrap break-words rounded-md border p-3 text-xs leading-relaxed">
                                    {detail.text || "（空邮件）"}
                                </pre>
                            )}
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            <ReplyDialog open={replyOpen} onClose={() => setReplyOpen(false)} detail={detail} auth={auth} onSent={() => {}} />
            <ReplyDialog open={composeOpen} onClose={() => setComposeOpen(false)} detail={null} auth={auth} onSent={() => {}} />
        </div>
    )
}

function ReplyDialog({ open, onClose, detail, auth, onSent }: {
    open: boolean
    onClose: () => void
    detail: EmailDetailData | null
    auth: string
    onSent: () => void
}) {
    const [from, setFrom] = useState("")
    const [to, setTo] = useState("")
    const [subject, setSubject] = useState("")
    const [html, setHtml] = useState("")
    const [instruction, setInstruction] = useState("")
    const [drafting, setDrafting] = useState(false)
    const [sending, setSending] = useState(false)
    const [seeded, setSeeded] = useState(false)

    useEffect(() => {
        if (open && !seeded) {
            if (detail) {
                const acc = detail.to.match(/^([\w.-]+)@/)
                setFrom(acc ? `${acc[1]}@ehex.cc` : "")
                setTo(detail.from.match(/([\w.+-]+@[\w.-]+)/)?.[1] || "")
                setSubject(detail.subject.startsWith("Re:") ? detail.subject : `Re: ${detail.subject}`)
            } else {
                setFrom("")
                setTo("")
                setSubject("")
                setHtml("")
            }
            setSeeded(true)
        }
        if (!open) setSeeded(false)
    }, [open, detail, seeded])

    const doDraft = async () => {
        if (!detail) return
        setDrafting(true)
        try {
            const res: any = await emailApi.draftReply({ id: detail.id, instruction: instruction || undefined, auth })
            if (res?.data?.draft) {
                setHtml(res.data.draft)
                toast.success("已生成回复草稿")
            } else {
                toast.error("起草失败")
            }
        } catch (e: any) {
            toast.error(`起草失败: ${e?.message || ""}`)
        } finally {
            setDrafting(false)
        }
    }

    const doSend = async () => {
        if (!from || !to || !subject) {
            toast.error("请填写发件人、收件人与主题")
            return
        }
        if (!SENDER_DOMAINS.includes(from.split("@")[1]?.toLowerCase() || "")) {
            toast.error(`发件域名仅支持：${SENDER_DOMAINS.join(" / ")}`)
            return
        }
        setSending(true)
        try {
            await emailApi.send({
                from,
                to,
                subject,
                html: html.replace(/\n/g, "<br/>"),
                auth,
            })
            toast.success("邮件已发送")
            onSent()
            onClose()
        } catch (e: any) {
            toast.error(`发送失败: ${e?.message || ""}`)
        } finally {
            setSending(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{detail ? "回复邮件" : "发送新邮件"}</DialogTitle>
                    <DialogDescription>发件域名限 {SENDER_DOMAINS.join(" / ")}{detail ? "；可用 AI 结合原邮件起草回复。" : "。"}</DialogDescription>
                </DialogHeader>
                <div className="space-y-2">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div className="space-y-1">
                            <Label>发件人</Label>
                            <Input value={from} onChange={(e) => setFrom(e.target.value)} placeholder="user@ehex.cc" />
                        </div>
                        <div className="space-y-1">
                            <Label>收件人</Label>
                            <Input value={to} onChange={(e) => setTo(e.target.value)} />
                        </div>
                    </div>
                    <div className="space-y-1">
                        <Label>主题</Label>
                        <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
                    </div>
                    {detail && (
                        <div className="space-y-1">
                            <Label>起草要求（可选）</Label>
                            <Input value={instruction} onChange={(e) => setInstruction(e.target.value)} placeholder="如：告知材料已收到，还需补充银行流水" />
                            <Button size="sm" variant="outline" onClick={doDraft} disabled={drafting}>
                                {drafting ? <Loader2 className="mr-1 size-3 animate-spin" /> : <Wand2 className="mr-1 size-3" />}
                                AI 起草
                            </Button>
                        </div>
                    )}
                    <div className="space-y-1">
                        <Label>正文</Label>
                        <Textarea rows={8} value={html} onChange={(e) => setHtml(e.target.value)} placeholder="邮件正文（发送时按纯文本换行转 HTML）" />
                    </div>
                </div>
                <DialogFooter>
                    <DialogClose asChild>
                        <Button size="sm" variant="outline">取消</Button>
                    </DialogClose>
                    <Button size="sm" onClick={doSend} disabled={sending || !from || !to || !subject}>
                        {sending ? <Loader2 className="mr-1 size-3 animate-spin" /> : <MailPlus className="mr-1 size-3" />}
                        发送
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
