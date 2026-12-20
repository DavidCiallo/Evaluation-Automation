import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { ArrowLeft, Loader2, Mail, Paperclip, RefreshCw, Search, Sparkles } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { Badge } from "@/client/components/ui/badge"
import { emailApi } from "@/client/api/instance"

interface NamailAccount {
    account: string
    address: string
    mails: number
    lastReceived: string
}

interface NamailMail {
    id: number
    account: string
    address: string
    subject: string
    summary: string
    from: string
    to: string
    date: string
    has_attachments: boolean
    unread: boolean
    text?: string
    html?: string
    attachments?: any[]
}

export function NamailTab({ auth }: { auth: string }) {
    const [mobilePane, setMobilePane] = useState<"accounts" | "mails" | "detail">("accounts")
    const mobilePaneFocus = useRef(false)
    const accountsHeading = useRef<HTMLHeadingElement>(null)
    const mailsHeading = useRef<HTMLHeadingElement>(null)
    const detailHeading = useRef<HTMLHeadingElement>(null)
    const showMobilePane = (pane: typeof mobilePane) => {
        mobilePaneFocus.current = true
        setMobilePane(pane)
    }

    useLayoutEffect(() => {
        if (!mobilePaneFocus.current) return
        mobilePaneFocus.current = false
        if (window.matchMedia("(min-width: 64rem)").matches) return
        const heading = mobilePane === "accounts" ? accountsHeading
            : mobilePane === "mails" ? mailsHeading : detailHeading
        heading.current?.focus({ preventScroll: true })
        heading.current?.scrollIntoView({ block: "nearest" })
    }, [mobilePane])

    const [accounts, setAccounts] = useState<NamailAccount[]>([])
    const [accQuery, setAccQuery] = useState("")
    const [selectedAcc, setSelectedAcc] = useState("")
    const [mails, setMails] = useState<NamailMail[]>([])
    const [mailQuery, setMailQuery] = useState("")
    const [selectedMail, setSelectedMail] = useState<NamailMail | null>(null)
    const [loadingAccs, setLoadingAccs] = useState(false)
    const [loadingMails, setLoadingMails] = useState(false)
    const [loadingDetail, setLoadingDetail] = useState(false)
    const [retriggering, setRetriggering] = useState(false)
    const loadedAccount = useRef("")
    const listRequest = useRef(0)
    const detailRequest = useRef(0)

    const handleRetriggerAI = async () => {
        if (!selectedMail || retriggering) return
        const account = selectedMail.account || selectedAcc
        const mailId = selectedMail.id
        setRetriggering(true)
        try {
            const res = await fetch("/api/automation/emit", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    token: auth,
                    Authorization: auth,
                },
                body: JSON.stringify({
                    type: "email.received",
                    source: "namail",
                    payload: {
                        namail_account: account,
                        namail_mail_id: mailId,
                        subject: selectedMail.subject,
                        from: selectedMail.from,
                        to: selectedMail.to || selectedMail.address || account,
                        text: selectedMail.text || "",
                        html: selectedMail.html || "",
                        attachments: selectedMail.attachments || [],
                    },
                    dedupe_key: `namail_manual:${account}:${mailId}:${Date.now()}`,
                    auth,
                }),
            })
            const json = await res.json()
            if (!res.ok || !json?.success) {
                throw new Error(json?.message || `HTTP ${res.status}`)
            }
            toast.success("已重新触发 AI 入库，可在「自动化引擎 → 事件流日志」查看结果")
        } catch (e: any) {
            toast.error(`重新触发 AI 入库失败：${e?.message || ""}`)
        } finally {
            setRetriggering(false)
        }
    }

    const loadAccounts = async () => {
        setLoadingAccs(true)
        try {
            const res: any = await emailApi.namailAccounts({ auth })
            const list: NamailAccount[] = res?.data?.list || []
            setAccounts(list)
            setSelectedAcc((account) => account || list[0]?.account || "")
        } catch (e: any) {
            toast.error(`加载 Namail 账号失败：${e?.message || ""}`)
        } finally {
            setLoadingAccs(false)
        }
    }

    const loadMails = async (acc: string) => {
        if (!acc) return
        const request = ++listRequest.current
        setLoadingMails(true)
        if (loadedAccount.current !== acc) {
            loadedAccount.current = acc
            detailRequest.current++
            setLoadingDetail(false)
            setMails([])
            setSelectedMail(null)
        }
        try {
            const res: any = await emailApi.namailMails({ account: acc, limit: 50, auth })
            if (request !== listRequest.current) return
            if (res?.success === false) throw new Error(res.message || "加载邮件失败")
            setMails(res?.data?.list || [])
        } catch (e: any) {
            if (request !== listRequest.current) return
            toast.error(`加载邮件失败：${e?.message || ""}`)
        } finally {
            if (request === listRequest.current) setLoadingMails(false)
        }
    }

    const openMail = async (m: NamailMail) => {
        const request = ++detailRequest.current
        setSelectedMail(m)
        setLoadingDetail(true)
        try {
            const res: any = await emailApi.namailDetail({ account: m.account, id: m.id, auth })
            if (request === detailRequest.current && res?.data?.mail) setSelectedMail(res.data.mail)
        } catch {
            // keep summary
        } finally {
            if (request === detailRequest.current) setLoadingDetail(false)
        }
    }

    useEffect(() => {
        loadAccounts()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        if (selectedAcc) loadMails(selectedAcc)
        return () => { listRequest.current++ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedAcc])

    const filteredAccs = useMemo(() => {
        const q = accQuery.trim().toLowerCase()
        if (!q) return accounts
        return accounts.filter((a) => a.address.toLowerCase().includes(q) || a.account.toLowerCase().includes(q))
    }, [accounts, accQuery])

    const filteredMails = useMemo(() => {
        const q = mailQuery.trim().toLowerCase()
        if (!q) return mails
        const cities = [["伦敦", "london"], ["曼彻斯特", "曼城", "manchester"], ["爱丁堡", "edinburgh"]]
        const terms = cities.find((aliases) => aliases.includes(q)) || [q]
        return mails.filter((mail) => {
            const text = [mail.subject, mail.from, mail.summary].join(" ").toLowerCase()
            return terms.some((term) => text.includes(term))
        })
    }, [mails, mailQuery])

    return (
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 lg:min-h-[calc(100vh-13rem)] lg:grid-cols-12">
            {/* 邮箱 */}
            <div className={`min-w-0 flex-col rounded-lg border bg-card lg:col-span-3 ${mobilePane === "accounts" ? "flex" : "hidden lg:flex"}`}>
                <h2 ref={accountsHeading} tabIndex={-1} className="px-3 pt-3 text-sm font-semibold outline-none lg:hidden">Namail 邮箱</h2>
                <div className="flex items-center gap-1.5 border-b p-2">
                    <div className="relative flex-1">
                        <Search className="text-muted-foreground absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
                        <Input
                            value={accQuery}
                            onChange={(e) => setAccQuery(e.target.value)}
                            placeholder={`筛选邮箱 (${accounts.length})`}
                            className="h-10 pl-7 text-sm lg:h-7 lg:text-xs"
                        />
                    </div>
                    <Button variant="ghost" size="icon" className="size-10 lg:size-7" aria-label="刷新 Namail 邮箱" onClick={loadAccounts} disabled={loadingAccs}>
                        <RefreshCw className={`size-3.5 ${loadingAccs ? "animate-spin" : ""}`} />
                    </Button>
                </div>
                <div className="flex-1 divide-y lg:max-h-[calc(100vh-17rem)] lg:overflow-y-auto">
                    {filteredAccs.map((a) => {
                        const active = selectedAcc === a.account
                        return (
                            <button
                                key={a.account}
                                type="button"
                                onClick={() => { setSelectedAcc(a.account); showMobilePane("mails") }}
                                className={`flex w-full items-center justify-between gap-2 px-3 py-3 text-left text-sm transition lg:py-2 lg:text-xs ${
                                    active ? "bg-primary/10 font-medium text-primary" : "hover:bg-muted/50"
                                }`}
                            >
                                <div className="min-w-0">
                                    <div className="truncate font-mono">{a.address}</div>
                                    <div className="text-muted-foreground text-[10px]">{a.lastReceived || "无邮件"}</div>
                                </div>
                                <Badge variant="secondary" className="shrink-0 text-[10px]">
                                    {a.mails}
                                </Badge>
                            </button>
                        )
                    })}
                </div>
            </div>

            {/* 中：邮件列表 */}
            <div className={`min-w-0 flex-col rounded-lg border bg-card lg:col-span-4 ${mobilePane === "mails" ? "flex" : "hidden lg:flex"}`}>
                <div className="flex min-w-0 items-center gap-2 border-b p-1 lg:hidden">
                    <Button variant="ghost" size="icon" className="size-10 shrink-0" onClick={() => showMobilePane("accounts")} aria-label="返回 Namail 邮箱列表">
                        <ArrowLeft className="size-4" />
                    </Button>
                    <h2 ref={mailsHeading} tabIndex={-1} className="min-w-0 truncate text-sm font-semibold outline-none">
                        {accounts.find((account) => account.account === selectedAcc)?.address || "邮件列表"}
                    </h2>
                </div>
                <div className="flex items-center gap-1.5 border-b p-2">
                    <div className="relative flex-1">
                        <Search className="text-muted-foreground absolute top-1/2 left-2 size-3.5 -translate-y-1/2" />
                        <Input
                            value={mailQuery}
                            onChange={(e) => setMailQuery(e.target.value)}
                            placeholder="搜索主题 / 预约信 / 伦敦 / 曼城 / 爱丁堡"
                            className="h-10 pl-7 text-sm lg:h-7 lg:text-xs"
                        />
                    </div>
                    <Button
                        variant="ghost"
                        size="icon"
                        className="size-10 lg:size-7"
                        onClick={() => loadMails(selectedAcc)}
                        aria-label="刷新 Namail 邮件"
                        disabled={loadingMails}
                    >
                        <RefreshCw className={`size-3.5 ${loadingMails ? "animate-spin" : ""}`} />
                    </Button>
                </div>
                <div className="flex flex-wrap items-center gap-1 border-b px-2 py-1.5">
                    {["NSVisa", "预约信", "伦敦", "曼彻斯特", "曼城", "爱丁堡"].map((kw) => {
                        const active = mailQuery.trim().toLowerCase() === kw.toLowerCase()
                        return (
                            <button
                                key={kw}
                                type="button"
                                onClick={() => setMailQuery(active ? "" : kw)}
                                className={`rounded-full border px-2 py-0.5 text-[11px] transition ${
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
                <div className="flex-1 divide-y lg:max-h-[calc(100vh-17rem)] lg:overflow-y-auto">
                    {loadingMails && mails.length === 0 && <p className="text-muted-foreground p-4 text-center text-xs">加载邮件中…</p>}
                    {!loadingMails && filteredMails.length === 0 && (
                        <p className="text-muted-foreground p-6 text-center text-xs">{mailQuery ? "最近 50 封邮件中没有匹配结果" : "当前邮箱暂无邮件"}</p>
                    )}
                    {filteredMails.map((m) => {
                        const active = selectedMail?.id === m.id
                        return (
                            <button
                                key={m.id}
                                type="button"
                                onClick={() => { void openMail(m); showMobilePane("detail") }}
                                className={`block w-full px-3 py-2.5 text-left transition ${
                                    active ? "bg-primary/10" : "hover:bg-muted/40"
                                }`}
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-xs font-medium">{m.from || "未知发件人"}</span>
                                    <span className="text-muted-foreground shrink-0 text-[10px]">{m.date}</span>
                                </div>
                                <div className="mt-0.5 flex items-center gap-1">
                                    <span className="truncate text-xs font-semibold">{m.subject || "（无主题）"}</span>
                                    {m.has_attachments && <Paperclip className="text-muted-foreground size-3 shrink-0" />}
                                </div>
                                <p className="text-muted-foreground mt-0.5 line-clamp-2 text-[11px]">{m.summary}</p>
                            </button>
                        )
                    })}
                </div>
            </div>

            {/* 右：正文阅读 */}
            <div className={`min-w-0 flex-col rounded-lg border bg-card lg:col-span-5 ${mobilePane === "detail" ? "flex" : "hidden lg:flex"}`}>
                <div className="flex min-w-0 items-center gap-2 border-b p-1 lg:hidden">
                    <Button variant="ghost" size="icon" className="size-10 shrink-0" onClick={() => showMobilePane("mails")} aria-label="返回 Namail 邮件列表">
                        <ArrowLeft className="size-4" />
                    </Button>
                    <h2 ref={detailHeading} tabIndex={-1} className="min-w-0 truncate text-sm font-semibold outline-none">邮件正文</h2>
                </div>
                {!selectedMail ? (
                    <div className="text-muted-foreground flex flex-1 flex-col items-center justify-center gap-2 p-8 text-xs">
                        <Mail className="size-8 opacity-40" />
                        <span>选择一封 Namail 邮件查看正文</span>
                    </div>
                ) : (
                    <>
                        <div className="space-y-1 border-b p-3">
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 wrap-anywhere text-sm font-semibold">{selectedMail.subject || "（无主题）"}</div>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 shrink-0 gap-1.5 px-2.5 text-xs"
                                    disabled={retriggering || loadingDetail || loadingMails}
                                    onClick={() => void handleRetriggerAI()}
                                >
                                    {retriggering ? (
                                        <Loader2 className="size-3.5 animate-spin" />
                                    ) : (
                                        <Sparkles className="size-3.5" />
                                    )}
                                    重新触发 AI 入库
                                </Button>
                            </div>
                            <div className="text-muted-foreground flex min-w-0 flex-wrap gap-x-4 gap-y-0.5 text-xs [&>span]:min-w-0 [&>span]:wrap-anywhere">
                                <span>发件人：{selectedMail.from}</span>
                                <span>收件人：{selectedMail.to}</span>
                                <span>时间：{selectedMail.date}</span>
                            </div>
                        </div>
                        <div className="min-w-0 flex-1 p-3 lg:max-h-[calc(100vh-19rem)] lg:overflow-auto">
                            {loadingDetail ? (
                                <p className="text-muted-foreground text-xs">加载正文中…</p>
                            ) : selectedMail.html ? (
                                <iframe
                                    title="namail-preview"
                                    sandbox=""
                                    srcDoc={selectedMail.html}
                                    className="min-h-[420px] w-full rounded border bg-white"
                                />
                            ) : (
                                <pre className="wrap-anywhere whitespace-pre-wrap font-sans text-sm leading-relaxed lg:text-xs">
                                    {selectedMail.text || selectedMail.summary || "（无正文内容）"}
                                </pre>
                            )}
                        </div>
                    </>
                )}
            </div>
        </div>
    )
}
