import { useEffect, useMemo, useState } from "react"
import { Loader2, Plus, RefreshCw, Ban, Copy, Check, KeyRound } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Badge } from "@/client/components/ui/badge"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { Label } from "@/client/components/ui/label"
import {
    Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter, DialogClose,
} from "@/client/components/ui/dialog"
import {
    Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/client/components/ui/table"
import { emailApi } from "@/client/api/instance"
import type { MailboxGrantDTO, MailboxInfo } from "../../../shared/modules/email/email.entity"

function fmtTime(ts?: number | null): string {
    if (!ts) return "—"
    return new Date(ts).toLocaleString("zh-CN", { hour12: false })
}

export function GrantsTab({
    auth,
    preselectedMailbox,
    onClearPreselect,
}: {
    auth: string
    preselectedMailbox?: MailboxInfo | null
    onClearPreselect?: () => void
}) {
    const [list, setList] = useState<MailboxGrantDTO[]>([])
    const [mailboxes, setMailboxes] = useState<MailboxInfo[]>([])
    const [loading, setLoading] = useState(false)
    const [onlyActive, setOnlyActive] = useState(true)
    const [createOpen, setCreateOpen] = useState(false)
    const [createdResult, setCreatedResult] = useState<{ token: string; link?: string; address?: string } | null>(null)
    const [copied, setCopied] = useState(false)

    const [selMailboxId, setSelMailboxId] = useState("")
    const [days, setDays] = useState(7)
    const [canSend, setCanSend] = useState(false)
    const [note, setNote] = useState("")
    const [creating, setCreating] = useState(false)

    const load = async () => {
        setLoading(true)
        try {
            const [gRes, mRes]: any[] = await Promise.all([
                emailApi.grantList({ auth }),
                emailApi.mailboxes({ auth }),
            ])
            setList(gRes?.data?.list || [])
            setMailboxes(mRes?.data?.list || [])
        } catch (e: any) {
            toast.error(`加载临时授权失败: ${e?.message || ""}`)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (preselectedMailbox) {
            setSelMailboxId(preselectedMailbox.id)
            setDays(7)
            setCanSend(false)
            setNote("")
            setCreatedResult(null)
            setCreateOpen(true)
            onClearPreselect?.()
        }
    }, [preselectedMailbox]) // eslint-disable-line react-hooks/exhaustive-deps

    const now = Date.now()
    const filtered = useMemo(() => {
        return list.filter((g) => {
            if (!onlyActive) return true
            return !g.delete_time && Number(g.end_time) > now
        })
    }, [list, onlyActive, now])

    const doCreate = async () => {
        if (!selMailboxId) {
            toast.error("请选择要授权的邮箱")
            return
        }
        setCreating(true)
        try {
            const res: any = await emailApi.grantCreate({
                mailbox_id: selMailboxId,
                days: Number(days || 7),
                note: note.trim(),
                can_send: canSend,
                auth,
            })
            const box = mailboxes.find((m) => m.id === selMailboxId)
            setCreatedResult({
                token: res?.data?.token || "",
                link: res?.data?.link,
                address: box?.address || res?.data?.grant?.address,
            })
            toast.success("已生成临时授权链接")
            load()
        } catch (e: any) {
            toast.error(`创建失败: ${e?.message || ""}`)
        } finally {
            setCreating(false)
        }
    }

    const doRevoke = async (g: MailboxGrantDTO) => {
        if (!window.confirm(`确认撤销对 ${g.address} 的临时授权？`)) return
        try {
            await emailApi.grantRevoke({ id: g.id, auth })
            toast.success("已撤销授权")
            load()
        } catch (e: any) {
            toast.error(`撤销失败: ${e?.message || ""}`)
        }
    }

    const copyText = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
            toast.success("已复制到剪贴板")
            setTimeout(() => setCopied(false), 1800)
        } catch {
            toast.error("复制失败，请手动选中复制")
        }
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
                <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-xs">
                        <input
                            type="checkbox"
                            checked={onlyActive}
                            onChange={(e) => setOnlyActive(e.target.checked)}
                        />
                        仅看生效中
                    </label>
                    <span className="text-muted-foreground text-xs">共 {filtered.length} 条（总计 {list.length} 条）</span>
                </div>
                <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                        <RefreshCw className={`mr-1 size-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
                    </Button>
                    <Button
                        size="sm"
                        onClick={() => {
                            setCreatedResult(null)
                            setSelMailboxId(mailboxes[0]?.id || "")
                            setDays(7)
                            setCanSend(false)
                            setNote("")
                            setCreateOpen(true)
                        }}
                    >
                        <Plus className="mr-1 size-3.5" /> 创建临时授权
                    </Button>
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
                <Table className="email-management-table" role="table">
                    <TableHeader role="rowgroup">
                        <TableRow role="row">
                            <TableHead role="columnheader">授权邮箱</TableHead>
                            <TableHead role="columnheader" className="w-[95px]">状态</TableHead>
                            <TableHead role="columnheader" className="w-[95px]">权限</TableHead>
                            <TableHead role="columnheader" className="w-[160px]">开始时间</TableHead>
                            <TableHead role="columnheader" className="w-[160px]">过期时间</TableHead>
                            <TableHead role="columnheader">备注</TableHead>
                            <TableHead role="columnheader" className="w-[90px] text-right">操作</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody role="rowgroup">
                        {loading && list.length === 0 && (
                            <TableRow role="row">
                                <TableCell role="cell" colSpan={7} className="text-muted-foreground py-8 text-center text-xs">
                                    <Loader2 className="mr-1 inline size-3.5 animate-spin" /> 加载中…
                                </TableCell>
                            </TableRow>
                        )}
                        {!loading && filtered.length === 0 && (
                            <TableRow role="row">
                                <TableCell role="cell" colSpan={7} className="text-muted-foreground py-8 text-center text-xs">
                                    暂无临时授权记录
                                </TableCell>
                            </TableRow>
                        )}
                        {filtered.map((g) => {
                            const revoked = !!g.delete_time
                            const expired = !revoked && Number(g.end_time) <= now
                            return (
                                <TableRow role="row" key={g.id}>
                                    <TableCell role="cell" data-label="授权邮箱" className="text-xs font-medium">{g.address}</TableCell>
                                    <TableCell role="cell" data-label="状态">
                                        {revoked ? (
                                            <Badge variant="secondary" className="text-[10px]">已撤销</Badge>
                                        ) : expired ? (
                                            <Badge variant="outline" className="text-[10px]">已过期</Badge>
                                        ) : (
                                            <Badge className="bg-emerald-600 text-[10px] hover:bg-emerald-600">生效中</Badge>
                                        )}
                                    </TableCell>
                                    <TableCell role="cell" data-label="权限">
                                        <Badge variant="outline" className="text-[10px]">
                                            {g.can_send ? "读写+发信" : "仅查看"}
                                        </Badge>
                                    </TableCell>
                                    <TableCell role="cell" data-label="开始时间" className="text-muted-foreground text-[11px]">{fmtTime(g.start_time)}</TableCell>
                                    <TableCell role="cell" data-label="过期时间" className="text-muted-foreground text-[11px]">{fmtTime(g.end_time)}</TableCell>
                                    <TableCell role="cell" data-label="备注" className="text-muted-foreground text-xs">{g.note || "—"}</TableCell>
                                    <TableCell role="cell" data-label="操作" className="text-right">
                                        {!revoked && !expired && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                                onClick={() => doRevoke(g)}
                                            >
                                                <Ban className="mr-1 size-3" /> 撤销
                                            </Button>
                                        )}
                                    </TableCell>
                                </TableRow>
                            )
                        })}
                    </TableBody>
                </Table>
            </div>

            <Dialog open={createOpen} onOpenChange={(v) => { if (!v) setCreateOpen(false) }}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto max-w-md">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-1.5">
                            <KeyRound className="size-4" /> 创建临时访问授权 (tauth)
                        </DialogTitle>
                        <DialogDescription>
                            持链接者仅可查看该邮箱在授权开始时间之后的邮件；原始 Token 仅生成时显示一次。
                        </DialogDescription>
                    </DialogHeader>

                    {createdResult ? (
                        <div className="space-y-3 rounded-md border bg-muted/40 p-3 text-xs">
                            <div className="font-medium text-emerald-700">授权已创建：{createdResult.address}</div>
                            {createdResult.link && (
                                <div className="space-y-1">
                                    <Label className="text-[11px]">访问链接（推荐发给客户/同事）</Label>
                                    <div className="flex gap-1.5">
                                        <Input readOnly value={createdResult.link} className="h-8 font-mono text-[11px]" />
                                        <Button size="sm" variant="outline" onClick={() => copyText(createdResult.link!)}>
                                            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                                        </Button>
                                    </div>
                                </div>
                            )}
                            <div className="space-y-1">
                                <Label className="text-[11px]">原始 Token</Label>
                                <div className="flex gap-1.5">
                                    <Input readOnly value={createdResult.token} className="h-8 font-mono text-[11px]" />
                                    <Button size="sm" variant="outline" onClick={() => copyText(createdResult.token)}>
                                        <Copy className="size-3.5" />
                                    </Button>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <div className="space-y-1">
                                <Label>选择邮箱 *</Label>
                                <select
                                    className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                    value={selMailboxId}
                                    onChange={(e) => setSelMailboxId(e.target.value)}
                                >
                                    <option value="">请选择邮箱…</option>
                                    {mailboxes.map((m) => (
                                        <option key={m.id} value={m.id}>
                                            {m.address}{m.note ? ` (${m.note})` : ""}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="space-y-1">
                                <Label>有效期（天）</Label>
                                <div className="flex items-center gap-1.5">
                                    <Input type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} className="w-24" />
                                    {[1, 3, 7, 14, 30].map((d) => (
                                        <Button key={d} size="sm" variant={days === d ? "default" : "outline"} className="h-8 px-2 text-xs" onClick={() => setDays(d)}>
                                            {d}天
                                        </Button>
                                    ))}
                                </div>
                            </div>
                            <div className="space-y-1">
                                <Label>备注</Label>
                                <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="如：给张三查法签验证码" />
                            </div>
                            <label className="flex items-center gap-2 text-xs">
                                <input type="checkbox" checked={canSend} onChange={(e) => setCanSend(e.target.checked)} />
                                允许持链接者发信（默认仅只读查看）
                            </label>
                        </div>
                    )}

                    <DialogFooter>
                        <DialogClose asChild>
                            <Button size="sm" variant="outline">{createdResult ? "完成" : "取消"}</Button>
                        </DialogClose>
                        {!createdResult && (
                            <Button size="sm" onClick={doCreate} disabled={creating || !selMailboxId}>
                                {creating && <Loader2 className="mr-1 size-3 animate-spin" />}生成链接
                            </Button>
                        )}
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}
