import { useEffect, useState } from "react"
import { Copy, ExternalLink, FileCheck2, Plus, RefreshCw, Search, Trash2 } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/client/components/ui/card"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/client/components/ui/dialog"
import { Input } from "@/client/components/ui/input"
import { Label } from "@/client/components/ui/label"
import { Textarea } from "@/client/components/ui/textarea"
import { contractApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import type { ContractEntryView, ContractListItem } from "../../../shared/modules/contract/contract.entity"

const STATUS_BADGE: Record<string, { label: string; className: string }> = {
    pending: { label: "待确认", className: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-400" },
    confirmed: { label: "已确认", className: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" },
    voided: { label: "已作废", className: "border-destructive/40 bg-destructive/10 text-destructive" },
    expired: { label: "已替换", className: "border-border bg-muted text-muted-foreground" },
}

function fmtTime(ts: number): string {
    if (!ts) return "—"
    return new Date(ts).toLocaleString("zh-CN", { hour12: false })
}

export function ContractsPage() {
    const auth = getAuth()
    const [list, setList] = useState<ContractListItem[]>([])
    const [total, setTotal] = useState(0)
    const [page, setPage] = useState(1)
    const [status, setStatus] = useState("all")
    const [search, setSearch] = useState("")
    const [loading, setLoading] = useState(true)

    const [detail, setDetail] = useState<(ContractEntryView & { creator?: string }) | null>(null)
    const [createOpen, setCreateOpen] = useState(false)
    const [creating, setCreating] = useState(false)
    const [title, setTitle] = useState("")
    const [customerName, setCustomerName] = useState("")
    const [content, setContent] = useState("")
    const [days, setDays] = useState("3")

    const load = async (p = page) => {
        setLoading(true)
        try {
            const res: any = await contractApi.list({ page: p, status, search: search.trim() || undefined, auth })
            setList((res?.data?.list as ContractListItem[]) || [])
            setTotal(Number(res?.data?.total || 0))
            setPage(p)
        } catch (e: any) {
            toast.error(`加载确认单失败: ${e?.message || ""}`)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        load(1)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [status])

    const openDetail = async (id: string) => {
        try {
            const res: any = await contractApi.detail({ id, auth })
            if (res?.data) setDetail(res.data)
        } catch (e: any) {
            toast.error(e?.message || "读取详情失败")
        }
    }

    const doCreate = async () => {
        if (!title.trim() || !content.trim() || !customerName.trim()) {
            toast.error("请填写标题、客户姓名和确认单正文")
            return
        }
        setCreating(true)
        try {
            const names = customerName
                .split(/[,，、\n]+/)
                .map((s) => s.trim())
                .filter(Boolean)
            const deadline = Date.now() + Math.max(1, Number(days) || 3) * 86400_000
            const res: any = await contractApi.create({
                title: title.trim(),
                content: content.trim(),
                deadline,
                external_names: names,
                external_min: 1,
                internal_min: 0,
                auth,
            })
            if (res?.success === false) {
                toast.error(res?.message || "创建失败")
                return
            }
            toast.success("确认单已创建")
            setCreateOpen(false)
            setTitle("")
            setCustomerName("")
            setContent("")
            await load(1)
        } catch (e: any) {
            toast.error(e?.message || "创建失败")
        } finally {
            setCreating(false)
        }
    }

    const doDelete = async (id: string, itemTitle: string) => {
        if (!window.confirm(`确认删除「${itemTitle}」？`)) return
        try {
            await contractApi.del({ id, auth })
            toast.success("已删除")
            await load(page)
        } catch (e: any) {
            toast.error(e?.message || "删除失败")
        }
    }

    const copyLink = async (id: string, itemTitle: string) => {
        const url = `${window.location.origin}/sign?id=${id}`
        try {
            await navigator.clipboard.writeText(`${itemTitle}，${url}`)
            toast.success("签署链接已复制")
        } catch {
            toast.error("复制失败")
        }
    }

    const totalPages = Math.max(1, Math.ceil(total / 10))

    return (
        <div className="space-y-4">
            <Card>
                <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle className="flex items-center gap-2">
                                <FileCheck2 className="size-4" />
                                确认单管理
                            </CardTitle>
                            <CardDescription>
                                查看签署进度，或复制确认链接发给客户
                            </CardDescription>
                        </div>
                        <div className="flex items-center gap-2">
                            <Button size="sm" variant="outline" onClick={() => load(page)} disabled={loading}>
                                <RefreshCw className={`mr-1 size-3.5 ${loading ? "animate-spin" : ""}`} />
                                刷新
                            </Button>
                            <Button size="sm" onClick={() => setCreateOpen(true)}>
                                <Plus className="mr-1 size-3.5" />
                                新建确认单
                            </Button>
                        </div>
                    </div>
                </CardHeader>
                <CardContent className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                        {(
                            [
                                ["all", "全部"],
                                ["pending", "待确认"],
                                ["confirmed", "已确认"],
                                ["voided", "已作废"],
                                ["expired", "已替换"],
                            ] as const
                        ).map(([k, label]) => (
                            <Button
                                key={k}
                                size="sm"
                                variant={status === k ? "default" : "outline"}
                                className="h-7 px-2.5 text-xs"
                                onClick={() => setStatus(k)}
                            >
                                {label}
                            </Button>
                        ))}
                        <div className="flex w-full min-w-0 items-center gap-1.5 sm:ml-auto sm:w-auto">
                            <Input
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                onKeyDown={(e) => e.key === "Enter" && load(1)}
                                placeholder="搜索标题 / 姓名 / 正文"
                                className="h-9 min-w-0 flex-1 text-base sm:h-8 sm:w-56 sm:text-xs"
                            />
                            <Button size="sm" variant="outline" className="h-8" onClick={() => load(1)}>
                                <Search className="size-3.5" />
                            </Button>
                        </div>
                    </div>

                    {loading && <p className="text-muted-foreground py-6 text-center text-sm">加载中…</p>}
                    {!loading && list.length === 0 && (
                        <p className="text-muted-foreground py-6 text-center text-sm">暂无确认单</p>
                    )}

                    <div className="space-y-2">
                        {list.map((c) => {
                            const key = c.superseded ? "expired" : c.status
                            const st = STATUS_BADGE[key] || STATUS_BADGE.pending
                            return (
                                <div
                                    key={c.id}
                                    className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2.5 text-sm"
                                >
                                    <Badge variant="outline" className={st.className}>
                                        {st.label}
                                    </Badge>
                                    <button
                                        type="button"
                                        onClick={() => openDetail(c.id)}
                                        className="hover:text-primary min-w-0 flex-1 break-words text-left font-medium hover:underline sm:flex-none"
                                    >
                                        {c.title}
                                    </button>
                                    <span className="text-muted-foreground text-xs">
                                        已签 {c.signed}/{c.signer_total} · 创建于 {fmtTime(c.create_time)}
                                    </span>
                                    <div className="flex w-full flex-wrap items-center gap-1 sm:ml-auto sm:w-auto">
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-7 px-2 text-xs"
                                            onClick={() => copyLink(c.id, c.title)}
                                        >
                                            <Copy className="mr-1 size-3" /> 复制链接
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-7 px-2 text-xs"
                                            onClick={() => window.open(`/sign?id=${c.id}`, "_blank", "noopener")}
                                        >
                                            <ExternalLink className="mr-1 size-3" /> 打开
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="text-muted-foreground hover:text-destructive h-7 px-2 text-xs"
                                            onClick={() => doDelete(c.id, c.title)}
                                        >
                                            <Trash2 className="size-3" />
                                        </Button>
                                    </div>
                                </div>
                            )
                        })}
                    </div>

                    {total > 10 && (
                        <div className="flex items-center justify-between pt-2 text-xs">
                            <span className="text-muted-foreground">
                                共 {total} 条 · 第 {page}/{totalPages} 页
                            </span>
                            <div className="flex gap-1.5">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2.5 text-xs"
                                    disabled={page <= 1 || loading}
                                    onClick={() => load(page - 1)}
                                >
                                    上一页
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2.5 text-xs"
                                    disabled={page >= totalPages || loading}
                                    onClick={() => load(page + 1)}
                                >
                                    下一页
                                </Button>
                            </div>
                        </div>
                    )}
                </CardContent>
            </Card>

            <Dialog open={!!detail} onOpenChange={(o) => !o && setDetail(null)}>
                <DialogContent className="max-w-2xl">
                    <DialogHeader>
                        <DialogTitle>{detail?.title}</DialogTitle>
                        <DialogDescription>
                            ID: {detail?.id} · 截止：{fmtTime(detail?.deadline || 0)}
                        </DialogDescription>
                    </DialogHeader>
                    {detail && (
                        <div className="max-h-[65vh] space-y-3 overflow-y-auto pr-1 text-sm">
                            <div className="bg-muted/30 rounded-md border p-3 text-xs whitespace-pre-wrap">
                                {detail.content}
                            </div>
                            <div className="space-y-1.5">
                                <div className="text-xs font-medium">签署名单</div>
                                {detail.signers.map((s) => (
                                    <div key={s.id} className="flex items-center gap-2 rounded border px-2.5 py-1.5 text-xs">
                                        <Badge variant="outline">
                                            {s.signer_type === "internal" ? "员工" : "客户"}
                                        </Badge>
                                        <span className="font-medium">{s.name}</span>
                                        <span className="text-muted-foreground ml-auto">
                                            {s.result === "ok"
                                                ? `已确认 · ${fmtTime(s.signed_at)}`
                                                : s.result === "wrong"
                                                  ? `有异议：${s.reason}`
                                                  : "待签署"}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>

            <Dialog open={createOpen} onOpenChange={(o) => !creating && setCreateOpen(o)}>
                <DialogContent className="max-w-lg">
                    <DialogHeader>
                        <DialogTitle>新建确认单</DialogTitle>
                        <DialogDescription>只需客户确认即生效，创建后可直接复制 /sign?id=... 链接发给客户。</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-3">
                        <div className="space-y-1">
                            <Label className="text-xs">标题</Label>
                            <Input
                                value={title}
                                onChange={(e) => setTitle(e.target.value)}
                                placeholder="例如：NoWorry签证信息确认 - 张三"
                            />
                        </div>
                        <div className="grid gap-2 sm:grid-cols-3">
                            <div className="col-span-2 space-y-1">
                                <Label className="text-xs">客户姓名（多位用逗号隔开）</Label>
                                <Input
                                    value={customerName}
                                    onChange={(e) => setCustomerName(e.target.value)}
                                    placeholder="张三"
                                />
                            </div>
                            <div className="space-y-1">
                                <Label className="text-xs">有效天数</Label>
                                <Input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" />
                            </div>
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">确认单正文</Label>
                            <Textarea
                                rows={7}
                                value={content}
                                onChange={(e) => setContent(e.target.value)}
                                placeholder="请粘贴需要客户核对的资料内容…"
                            />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
                            取消
                        </Button>
                        <Button onClick={doCreate} disabled={creating}>
                            {creating ? "创建中…" : "创建"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}
