import { useEffect, useState } from "react"
import { Loader2, Plus, RefreshCw, Pencil, Trash2 } from "lucide-react"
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
import type { EmailStrategyDTO } from "../../../shared/modules/email/email.entity"

const ACTION_MAP: Record<string, { label: string; color: string }> = {
    send: { label: "转发邮件", color: "border-blue-300 text-blue-700" },
    webhook: { label: "Webhook 回调", color: "border-purple-300 text-purple-700" },
    archive: { label: "自动归档", color: "border-amber-300 text-amber-700" },
}

export function StrategiesTab({ auth }: { auth: string }) {
    const [list, setList] = useState<EmailStrategyDTO[]>([])
    const [loading, setLoading] = useState(false)
    const [open, setOpen] = useState(false)
    const [editing, setEditing] = useState<EmailStrategyDTO | null>(null)

    const load = async () => {
        setLoading(true)
        try {
            const res: any = await emailApi.strategyList({ auth })
            setList(res?.data?.list || [])
        } catch (e: any) {
            toast.error(`加载转发策略失败: ${e?.message || ""}`)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

    const toggleEnabled = async (s: EmailStrategyDTO) => {
        try {
            await emailApi.strategySave({
                strategy: { ...s, enabled: s.enabled ? 0 : 1 },
                auth,
            })
            toast.success(s.enabled ? "已停用策略" : "已启用策略")
            load()
        } catch (e: any) {
            toast.error(`操作失败: ${e?.message || ""}`)
        }
    }

    const doDelete = async (s: EmailStrategyDTO) => {
        if (!window.confirm(`确认删除策略「${s.name || s.id}」？`)) return
        try {
            await emailApi.strategyDelete({ id: s.id, auth })
            toast.success("已删除策略")
            load()
        } catch (e: any) {
            toast.error(`删除失败: ${e?.message || ""}`)
        }
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex items-center justify-between rounded-lg border bg-card p-3">
                <div className="text-muted-foreground text-xs">
                    邮件到达时按规则自动转发、触发 Webhook 或延迟归档；共 {list.length} 条策略。
                </div>
                <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                        <RefreshCw className={`mr-1 size-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
                    </Button>
                    <Button size="sm" onClick={() => { setEditing(null); setOpen(true) }}>
                        <Plus className="mr-1 size-3.5" /> 新增策略
                    </Button>
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
                <Table className="email-management-table" role="table">
                    <TableHeader role="rowgroup">
                        <TableRow role="row">
                            <TableHead role="columnheader">策略名称</TableHead>
                            <TableHead role="columnheader" className="w-[105px]">动作</TableHead>
                            <TableHead role="columnheader">匹配条件（发件 / 收件 / 主题）</TableHead>
                            <TableHead role="columnheader">目标</TableHead>
                            <TableHead role="columnheader" className="w-[80px]">状态</TableHead>
                            <TableHead role="columnheader" className="w-[110px] text-right">操作</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody role="rowgroup">
                        {loading && list.length === 0 && (
                            <TableRow role="row">
                                <TableCell role="cell" colSpan={6} className="text-muted-foreground py-8 text-center text-xs">
                                    <Loader2 className="mr-1 inline size-3.5 animate-spin" /> 加载中…
                                </TableCell>
                            </TableRow>
                        )}
                        {!loading && list.length === 0 && (
                            <TableRow role="row">
                                <TableCell role="cell" colSpan={6} className="text-muted-foreground py-8 text-center text-xs">
                                    暂无转发策略
                                </TableCell>
                            </TableRow>
                        )}
                        {list.map((s) => {
                            const act = ACTION_MAP[s.action] || { label: s.action || "转发", color: "" }
                            const target =
                                s.action === "webhook"
                                    ? s.webhook_url
                                    : s.action === "archive"
                                      ? `${s.archive_after_hours || 0} 小时后归档`
                                      : s.forward_to
                            return (
                                <TableRow role="row" key={s.id}>
                                    <TableCell role="cell" data-label="策略名称">
                                        <div className="text-xs font-medium">{s.name || "未命名策略"}</div>
                                        {s.scope === "temp" && (
                                            <Badge variant="secondary" className="mt-0.5 text-[9px]">临时授权策略</Badge>
                                        )}
                                    </TableCell>
                                    <TableCell role="cell" data-label="动作">
                                        <Badge variant="outline" className={`text-[10px] ${act.color}`}>
                                            {act.label}
                                        </Badge>
                                    </TableCell>
                                    <TableCell role="cell" data-label="匹配条件" className="text-[11px]">
                                        <div className="space-y-0.5">
                                            <div><span className="text-muted-foreground">发件：</span>{s.from_pattern || "*"}</div>
                                            <div><span className="text-muted-foreground">收件：</span>{s.to_pattern || "*"}</div>
                                            {s.subject_pattern && (
                                                <div><span className="text-muted-foreground">主题：</span>{s.subject_pattern}</div>
                                            )}
                                        </div>
                                    </TableCell>
                                    <TableCell role="cell" data-label="目标" className="max-w-[240px] truncate font-mono text-[11px]" title={target || ""}>
                                        {target || "—"}
                                    </TableCell>
                                    <TableCell role="cell" data-label="状态">
                                        <button
                                            type="button"
                                            onClick={() => toggleEnabled(s)}
                                            className="cursor-pointer"
                                            title="点击切换启停"
                                        >
                                            <Badge variant={s.enabled ? "default" : "secondary"} className="text-[10px]">
                                                {s.enabled ? "启用" : "停用"}
                                            </Badge>
                                        </button>
                                    </TableCell>
                                    <TableCell role="cell" data-label="操作" className="text-right">
                                        <div className="inline-flex items-center gap-1">
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2"
                                                onClick={() => { setEditing(s); setOpen(true) }}
                                            >
                                                <Pencil className="size-3" />
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2 text-destructive hover:text-destructive"
                                                onClick={() => doDelete(s)}
                                            >
                                                <Trash2 className="size-3" />
                                            </Button>
                                        </div>
                                    </TableCell>
                                </TableRow>
                            )
                        })}
                    </TableBody>
                </Table>
            </div>

            <StrategyFormDialog
                open={open}
                onClose={() => setOpen(false)}
                editing={editing}
                auth={auth}
                onSaved={() => { setOpen(false); load() }}
            />
        </div>
    )
}

function StrategyFormDialog({
    open,
    onClose,
    editing,
    auth,
    onSaved,
}: {
    open: boolean
    onClose: () => void
    editing: EmailStrategyDTO | null
    auth: string
    onSaved: () => void
}) {
    const [name, setName] = useState("")
    const [action, setAction] = useState("send")
    const [fromPattern, setFromPattern] = useState("*")
    const [toPattern, setToPattern] = useState("*")
    const [subjectPattern, setSubjectPattern] = useState("")
    const [forwardTo, setForwardTo] = useState("")
    const [webhookUrl, setWebhookUrl] = useState("")
    const [archiveHours, setArchiveHours] = useState(24)
    const [enabled, setEnabled] = useState(true)
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        if (!open) return
        if (editing) {
            setName(editing.name || "")
            setAction(editing.action || "send")
            setFromPattern(editing.from_pattern || "*")
            setToPattern(editing.to_pattern || "*")
            setSubjectPattern(editing.subject_pattern || "")
            setForwardTo(editing.forward_to || "")
            setWebhookUrl(editing.webhook_url || "")
            setArchiveHours(editing.archive_after_hours || 24)
            setEnabled(editing.enabled !== 0)
        } else {
            setName("")
            setAction("send")
            setFromPattern("*")
            setToPattern("*")
            setSubjectPattern("")
            setForwardTo("")
            setWebhookUrl("")
            setArchiveHours(24)
            setEnabled(true)
        }
    }, [open, editing])

    const submit = async () => {
        if (!name.trim()) {
            toast.error("请填写策略名称")
            return
        }
        if (action === "send" && !forwardTo.trim()) {
            toast.error("请填写转发目标邮箱")
            return
        }
        if (action === "webhook" && !webhookUrl.trim()) {
            toast.error("请填写 Webhook URL")
            return
        }
        setSaving(true)
        try {
            await emailApi.strategySave({
                strategy: {
                    ...(editing ? { id: editing.id } : {}),
                    name: name.trim(),
                    action,
                    from_pattern: fromPattern.trim() || "*",
                    to_pattern: toPattern.trim() || "*",
                    subject_pattern: subjectPattern.trim(),
                    forward_to: action === "send" ? forwardTo.trim() : "",
                    webhook_url: action === "webhook" ? webhookUrl.trim() : "",
                    archive_after_hours: action === "archive" ? Number(archiveHours || 0) : 0,
                    enabled: enabled ? 1 : 0,
                },
                auth,
            })
            toast.success(editing ? "策略已更新" : "策略已创建")
            onSaved()
        } catch (e: any) {
            toast.error(`保存失败: ${e?.message || ""}`)
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto max-w-lg">
                <DialogHeader>
                    <DialogTitle>{editing ? "编辑转发策略" : "新增转发策略"}</DialogTitle>
                    <DialogDescription>匹配支持通配符 `*` 或关键词（不区分大小写）。</DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                            <Label>策略名称 *</Label>
                            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="如：TLS 状态通知" />
                        </div>
                        <div className="space-y-1">
                            <Label>触发动作</Label>
                            <select
                                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                value={action}
                                onChange={(e) => setAction(e.target.value)}
                            >
                                <option value="send">转发邮件 (send)</option>
                                <option value="webhook">Webhook 回调 (webhook)</option>
                                <option value="archive">自动归档 (archive)</option>
                            </select>
                        </div>
                    </div>
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                            <Label>发件人匹配</Label>
                            <Input value={fromPattern} onChange={(e) => setFromPattern(e.target.value)} placeholder="*@tlscontact.com" />
                        </div>
                        <div className="space-y-1">
                            <Label>收件人匹配</Label>
                            <Input value={toPattern} onChange={(e) => setToPattern(e.target.value)} placeholder="*@noworrytourism.cn" />
                        </div>
                    </div>
                    <div className="space-y-1">
                        <Label>主题匹配（可选）</Label>
                        <Input value={subjectPattern} onChange={(e) => setSubjectPattern(e.target.value)} placeholder="如：*passport* 或留空匹配全部" />
                    </div>
                    {action === "send" && (
                        <div className="space-y-1">
                            <Label>转发目标邮箱 *</Label>
                            <Input value={forwardTo} onChange={(e) => setForwardTo(e.target.value)} placeholder="target@example.com（多个用逗号分隔）" />
                        </div>
                    )}
                    {action === "webhook" && (
                        <div className="space-y-1">
                            <Label>Webhook URL *</Label>
                            <Input value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} placeholder="https://...?msg={subject}&from={from}" />
                            <p className="text-muted-foreground text-[11px]">
                                支持占位符：<code>{"{from}"}</code> <code>{"{to}"}</code> <code>{"{subject}"}</code> <code>{"{time}"}</code> <code>{"{id}"}</code>
                            </p>
                        </div>
                    )}
                    {action === "archive" && (
                        <div className="space-y-1">
                            <Label>到达后多少小时归档</Label>
                            <Input type="number" min={0} value={archiveHours} onChange={(e) => setArchiveHours(Number(e.target.value))} />
                        </div>
                    )}
                    <label className="flex items-center gap-2 text-xs">
                        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                        立即启用
                    </label>
                </div>
                <DialogFooter>
                    <DialogClose asChild><Button size="sm" variant="outline">取消</Button></DialogClose>
                    <Button size="sm" onClick={submit} disabled={saving}>
                        {saving && <Loader2 className="mr-1 size-3 animate-spin" />}保存
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}
