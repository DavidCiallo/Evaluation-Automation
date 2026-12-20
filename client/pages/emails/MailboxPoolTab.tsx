import { useEffect, useMemo, useState } from "react"
import { Loader2, Plus, RefreshCw, Pencil, Trash2, Tag, X, KeyRound, Search, AlertCircle } from "lucide-react"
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
import type { MailboxInfo, EmailProviderPresetDTO } from "../../../shared/modules/email/email.entity"

function fmtTime(ts?: number | null): string {
    if (!ts) return "—"
    return new Date(ts).toLocaleString("zh-CN", { hour12: false })
}

const TYPE_LABELS: Record<string, string> = {
    catchall: "自建域名",
    imap: "IMAP 同步",
    api: "API 推送",
}

export function MailboxPoolTab({
    auth,
    onBaseUrl,
    onQuickGrant,
}: {
    auth: string
    onBaseUrl?: (url: string) => void
    onQuickGrant?: (mailbox: MailboxInfo) => void
}) {
    const [list, setList] = useState<MailboxInfo[]>([])
    const [domains, setDomains] = useState<string[]>([])
    const [allLabels, setAllLabels] = useState<string[]>([])
    const [presets, setPresets] = useState<EmailProviderPresetDTO[]>([])
    const [loading, setLoading] = useState(false)
    const [selDomain, setSelDomain] = useState("")
    const [selType, setSelType] = useState("")
    const [selLabel, setSelLabel] = useState("")
    const [q, setQ] = useState("")
    const [syncingId, setSyncingId] = useState<string | null>(null)

    const [editOpen, setEditOpen] = useState(false)
    const [editing, setEditing] = useState<MailboxInfo | null>(null)
    const [labelTarget, setLabelTarget] = useState<MailboxInfo | null>(null)
    const [newLabel, setNewLabel] = useState("")
    const [savingLabel, setSavingLabel] = useState(false)

    const load = async () => {
        setLoading(true)
        try {
            const res: any = await emailApi.mailboxes({ auth })
            setList(res?.data?.list || [])
            setDomains(res?.data?.domains || [])
            setAllLabels(res?.data?.labels || [])
            if (res?.data?.base_url && onBaseUrl) onBaseUrl(res.data.base_url)
        } catch (e: any) {
            toast.error(`加载邮箱池失败: ${e?.message || ""}`)
        } finally {
            setLoading(false)
        }
    }

    const loadPresets = async () => {
        try {
            const res: any = await emailApi.mailboxProviders({ auth })
            setPresets(res?.data?.presets || [])
        } catch {
        }
    }

    useEffect(() => {
        load()
        loadPresets()
    }, []) // eslint-disable-line react-hooks/exhaustive-deps

    const filtered = useMemo(() => {
        const kw = q.trim().toLowerCase()
        return list.filter((m) => {
            if (selDomain && (m.domain || "").toLowerCase() !== selDomain.toLowerCase()) return false
            if (selType && m.type !== selType) return false
            if (selLabel && !(m.labels || []).includes(selLabel)) return false
            if (kw) {
                const hay = `${m.address} ${m.name} ${m.note || ""} ${(m.labels || []).join(" ")}`.toLowerCase()
                if (!hay.includes(kw)) return false
            }
            return true
        })
    }, [list, selDomain, selType, selLabel, q])

    const doDelete = async (m: MailboxInfo) => {
        if (!window.confirm(`确认删除邮箱 ${m.address}？`)) return
        try {
            await emailApi.mailboxDelete({ id: m.id, auth })
            toast.success("已删除邮箱")
            load()
        } catch (e: any) {
            toast.error(`删除失败: ${e?.message || ""}`)
        }
    }

    const doSync = async (m: MailboxInfo) => {
        setSyncingId(m.id)
        try {
            const res: any = await emailApi.mailboxSync({ id: m.id, auth })
            toast.success(`同步完成：扫描 ${res?.data?.scanned ?? 0} 封，新导入 ${res?.data?.imported ?? 0} 封`)
            load()
        } catch (e: any) {
            toast.error(`同步失败: ${e?.message || ""}`)
        } finally {
            setSyncingId(null)
        }
    }

    const doAddLabel = async () => {
        if (!labelTarget || !newLabel.trim()) return
        setSavingLabel(true)
        try {
            await emailApi.mailboxLabelSave({ id: labelTarget.id, label: newLabel.trim(), auth })
            toast.success("已添加标签")
            setNewLabel("")
            setLabelTarget(null)
            load()
        } catch (e: any) {
            toast.error(`添加标签失败: ${e?.message || ""}`)
        } finally {
            setSavingLabel(false)
        }
    }

    const doRemoveLabel = async (m: MailboxInfo, label: string) => {
        try {
            await emailApi.mailboxLabelRemove({ id: m.id, label, auth })
            load()
        } catch (e: any) {
            toast.error(`移除标签失败: ${e?.message || ""}`)
        }
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
                <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-56">
                        <Search className="text-muted-foreground absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2" />
                        <Input
                            className="h-8 pl-8 text-xs"
                            placeholder="搜索邮箱 / 名称 / 备注 / 标签…"
                            value={q}
                            onChange={(e) => setQ(e.target.value)}
                        />
                    </div>
                    <select
                        className="h-8 rounded-md border bg-background px-2 text-xs"
                        value={selDomain}
                        onChange={(e) => setSelDomain(e.target.value)}
                    >
                        <option value="">全部域名 ({list.length})</option>
                        {domains.map((d) => (
                            <option key={d} value={d}>{d}</option>
                        ))}
                    </select>
                    <select
                        className="h-8 rounded-md border bg-background px-2 text-xs"
                        value={selType}
                        onChange={(e) => setSelType(e.target.value)}
                    >
                        <option value="">全部类型</option>
                        <option value="catchall">自建域名</option>
                        <option value="imap">IMAP 同步</option>
                        <option value="api">API 推送</option>
                    </select>
                    {allLabels.length > 0 && (
                        <select
                            className="h-8 rounded-md border bg-background px-2 text-xs"
                            value={selLabel}
                            onChange={(e) => setSelLabel(e.target.value)}
                        >
                            <option value="">全部标签</option>
                            {allLabels.map((l) => (
                                <option key={l} value={l}>{l}</option>
                            ))}
                        </select>
                    )}
                    <span className="text-muted-foreground text-xs">共 {filtered.length} 个邮箱</span>
                </div>
                <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                        <RefreshCw className={`mr-1 size-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
                    </Button>
                    <Button size="sm" onClick={() => { setEditing(null); setEditOpen(true) }}>
                        <Plus className="mr-1 size-3.5" /> 新增邮箱
                    </Button>
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
                <Table className="email-management-table" role="table">
                    <TableHeader role="rowgroup">
                        <TableRow role="row">
                            <TableHead role="columnheader">邮箱地址</TableHead>
                            <TableHead role="columnheader" className="w-[95px]">类型</TableHead>
                            <TableHead role="columnheader" className="w-[100px]">状态 / 转发</TableHead>
                            <TableHead role="columnheader">标签</TableHead>
                            <TableHead role="columnheader">备注</TableHead>
                            <TableHead role="columnheader" className="w-[155px]">最近同步</TableHead>
                            <TableHead role="columnheader" className="w-[175px] text-right">操作</TableHead>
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
                                    暂无匹配的邮箱
                                </TableCell>
                            </TableRow>
                        )}
                        {filtered.map((m) => (
                            <TableRow role="row" key={m.id}>
                                <TableCell role="cell" data-label="邮箱地址">
                                    <div className="text-xs font-medium">{m.address}</div>
                                    {m.name && m.name !== m.address && (
                                        <div className="text-muted-foreground text-[11px]">{m.name}</div>
                                    )}
                                </TableCell>
                                <TableCell role="cell" data-label="类型">
                                    <Badge variant="outline" className="text-[10px]">
                                        {TYPE_LABELS[m.type] || m.type}
                                    </Badge>
                                </TableCell>
                                <TableCell role="cell" data-label="状态 / 转发">
                                    <div className="flex flex-wrap items-center gap-1">
                                        <Badge variant={m.status === "error" ? "destructive" : "secondary"} className="text-[10px]">
                                            {m.status === "error" ? "异常" : "正常"}
                                        </Badge>
                                        {m.forward_enabled && (
                                            <Badge variant="outline" className="border-emerald-300 text-[10px] text-emerald-700">
                                                转发
                                            </Badge>
                                        )}
                                    </div>
                                    {m.sync_error && (
                                        <div className="mt-0.5 flex items-center gap-0.5 text-[10px] text-destructive" title={m.sync_error}>
                                            <AlertCircle className="size-2.5 shrink-0" />
                                            <span className="max-w-[120px] truncate">{m.sync_error}</span>
                                        </div>
                                    )}
                                </TableCell>
                                <TableCell role="cell" data-label="标签">
                                    <div className="flex flex-wrap items-center gap-1">
                                        {(m.labels || []).map((lb) => (
                                            <Badge key={lb} variant="secondary" className="gap-1 pr-1 text-[10px]">
                                                {lb}
                                                <button
                                                    type="button"
                                                    className="hover:text-destructive"
                                                    onClick={() => doRemoveLabel(m, lb)}
                                                    title="移除标签"
                                                >
                                                    <X className="size-2.5" />
                                                </button>
                                            </Badge>
                                        ))}
                                        <button
                                            type="button"
                                            className="text-muted-foreground hover:text-foreground inline-flex items-center rounded border border-dashed px-1.5 py-0.5 text-[10px]"
                                            onClick={() => { setLabelTarget(m); setNewLabel("") }}
                                        >
                                            <Tag className="mr-0.5 size-2.5" /> +标签
                                        </button>
                                    </div>
                                </TableCell>
                                <TableCell role="cell" data-label="备注" className="text-muted-foreground max-w-[180px] truncate text-xs" title={m.note || ""}>
                                    {m.note || "—"}
                                </TableCell>
                                <TableCell role="cell" data-label="最近同步" className="text-muted-foreground text-[11px]">
                                    {fmtTime(m.last_sync_time)}
                                </TableCell>
                                <TableCell role="cell" data-label="操作" className="text-right">
                                    <div className="inline-flex items-center gap-1">
                                        {m.type === "imap" && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2 text-xs"
                                                disabled={syncingId === m.id}
                                                onClick={() => doSync(m)}
                                                title="立即同步"
                                            >
                                                <RefreshCw className={`size-3 ${syncingId === m.id ? "animate-spin" : ""}`} />
                                            </Button>
                                        )}
                                        {onQuickGrant && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-7 px-2 text-xs"
                                                onClick={() => onQuickGrant(m)}
                                                title="创建临时授权"
                                            >
                                                <KeyRound className="size-3" />
                                            </Button>
                                        )}
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-7 px-2 text-xs"
                                            onClick={() => { setEditing(m); setEditOpen(true) }}
                                            title="编辑"
                                        >
                                            <Pencil className="size-3" />
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                            onClick={() => doDelete(m)}
                                            title="删除"
                                        >
                                            <Trash2 className="size-3" />
                                        </Button>
                                    </div>
                                </TableCell>
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>

            <MailboxFormDialog
                open={editOpen}
                onClose={() => setEditOpen(false)}
                editing={editing}
                presets={presets}
                auth={auth}
                onSaved={() => { setEditOpen(false); load() }}
            />

            <Dialog open={!!labelTarget} onOpenChange={(v) => { if (!v) setLabelTarget(null) }}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto max-w-sm">
                    <DialogHeader>
                        <DialogTitle>添加标签</DialogTitle>
                        <DialogDescription>{labelTarget?.address}</DialogDescription>
                    </DialogHeader>
                    <div className="space-y-2">
                        <Input
                            placeholder="输入新标签（如：已分配、法签）"
                            value={newLabel}
                            onChange={(e) => setNewLabel(e.target.value)}
                            onKeyDown={(e) => { if (e.key === "Enter") doAddLabel() }}
                        />
                        {allLabels.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                                {allLabels.map((l) => (
                                    <button
                                        key={l}
                                        type="button"
                                        className="rounded border px-2 py-0.5 text-[11px] hover:bg-muted"
                                        onClick={() => setNewLabel(l)}
                                    >
                                        {l}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <DialogFooter>
                        <DialogClose asChild><Button size="sm" variant="outline">取消</Button></DialogClose>
                        <Button size="sm" onClick={doAddLabel} disabled={savingLabel || !newLabel.trim()}>
                            {savingLabel && <Loader2 className="mr-1 size-3 animate-spin" />}保存
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
}

function MailboxFormDialog({
    open,
    onClose,
    editing,
    presets,
    auth,
    onSaved,
}: {
    open: boolean
    onClose: () => void
    editing: MailboxInfo | null
    presets: EmailProviderPresetDTO[]
    auth: string
    onSaved: () => void
}) {
    const [type, setType] = useState("catchall")
    const [address, setAddress] = useState("")
    const [name, setName] = useState("")
    const [provider, setProvider] = useState("163")
    const [imapHost, setImapHost] = useState("")
    const [imapPort, setImapPort] = useState(993)
    const [imapTls, setImapTls] = useState(true)
    const [password, setPassword] = useState("")
    const [syncInterval, setSyncInterval] = useState(5)
    const [forwardEnabled, setForwardEnabled] = useState(true)
    const [note, setNote] = useState("")
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        if (!open) return
        if (editing) {
            setType(editing.type || "catchall")
            setAddress(editing.address || "")
            setName(editing.name || "")
            setProvider(editing.provider || "custom")
            setImapHost(editing.imap_host || "")
            setImapPort(editing.imap_port || 993)
            setImapTls(editing.imap_tls !== 0)
            setPassword("")
            setSyncInterval(editing.sync_interval || 0)
            setForwardEnabled(!!editing.forward_enabled)
            setNote(editing.note || "")
        } else {
            setType("catchall")
            setAddress("")
            setName("")
            setProvider("163")
            setImapHost("imap.163.com")
            setImapPort(993)
            setImapTls(true)
            setPassword("")
            setSyncInterval(5)
            setForwardEnabled(true)
            setNote("")
        }
    }, [open, editing])

    const applyPreset = (key: string) => {
        setProvider(key)
        const p = presets.find((x) => x.key === key)
        if (p && p.host) {
            setImapHost(p.host)
            setImapPort(p.port || 993)
            setImapTls(p.tls !== false)
        }
    }

    const submit = async () => {
        if (!address.trim() || !/^[^\s@]+@[^\s@]+$/.test(address.trim())) {
            toast.error("请填写有效的邮箱地址")
            return
        }
        setSaving(true)
        try {
            await emailApi.mailboxSave({
                id: editing?.id,
                mailbox: {
                    type,
                    address: address.trim().toLowerCase(),
                    name: name.trim(),
                    provider: type === "imap" ? provider : "",
                    imap_host: type === "imap" ? imapHost.trim() : "",
                    imap_port: type === "imap" ? Number(imapPort || 993) : 993,
                    imap_tls: imapTls ? 1 : 0,
                    sync_interval: type === "imap" ? Number(syncInterval || 0) : 0,
                    password: password,
                    forward_enabled: forwardEnabled ? 1 : 0,
                    note: note.trim(),
                },
                auth,
            })
            toast.success(editing ? "已更新邮箱" : "已新增邮箱")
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
                    <DialogTitle>{editing ? "编辑邮箱" : "新增邮箱"}</DialogTitle>
                    <DialogDescription>数据实时同步至 NW 邮箱服务（兼容原端口访问）。</DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                            <Label>邮箱类型</Label>
                            <select
                                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                value={type}
                                onChange={(e) => setType(e.target.value)}
                                disabled={!!editing}
                            >
                                <option value="catchall">自建域名 (catchall)</option>
                                <option value="api">API 推送 (api)</option>
                                <option value="imap">IMAP 同步 (imap)</option>
                            </select>
                        </div>
                        <div className="space-y-1">
                            <Label>显示名称</Label>
                            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="可选" />
                        </div>
                    </div>
                    <div className="space-y-1">
                        <Label>邮箱地址 *</Label>
                        <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="user@noworrytourism.cn" />
                    </div>
                    {type === "imap" && (
                        <>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <div className="space-y-1">
                                    <Label>服务商预设</Label>
                                    <select
                                        className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                        value={provider}
                                        onChange={(e) => applyPreset(e.target.value)}
                                    >
                                        {presets.length > 0 ? presets.map((p) => (
                                            <option key={p.key} value={p.key}>{p.label}</option>
                                        )) : (
                                            <>
                                                <option value="163">网易 163</option>
                                                <option value="qq">QQ 邮箱</option>
                                                <option value="custom">自定义</option>
                                            </>
                                        )}
                                    </select>
                                </div>
                                <div className="space-y-1">
                                    <Label>同步间隔（分钟）</Label>
                                    <Input type="number" value={syncInterval} onChange={(e) => setSyncInterval(Number(e.target.value))} />
                                </div>
                            </div>
                            <div className="grid grid-cols-[1fr_90px] gap-3">
                                <div className="space-y-1">
                                    <Label>IMAP 主机</Label>
                                    <Input value={imapHost} onChange={(e) => setImapHost(e.target.value)} placeholder="imap.163.com" />
                                </div>
                                <div className="space-y-1">
                                    <Label>端口</Label>
                                    <Input type="number" value={imapPort} onChange={(e) => setImapPort(Number(e.target.value))} />
                                </div>
                            </div>
                            <div className="space-y-1">
                                <Label>授权码 / 密码 {editing?.has_credential ? "（留空保持不变）" : ""}</Label>
                                <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="IMAP 授权码" />
                            </div>
                        </>
                    )}
                    <div className="space-y-1">
                        <Label>备注</Label>
                        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="用途、所属订单或说明" />
                    </div>
                    <label className="flex items-center gap-2 text-xs">
                        <input
                            type="checkbox"
                            checked={forwardEnabled}
                            onChange={(e) => setForwardEnabled(e.target.checked)}
                        />
                        允许匹配转发策略（forward_enabled）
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
