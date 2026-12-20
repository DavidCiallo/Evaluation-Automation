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
import type { EmailSafetyDTO } from "../../../shared/modules/email/email.entity"

const TYPE_LABELS: Record<string, string> = {
    blacklist: "黑名单",
    whitelist: "白名单",
    sensitive_word: "敏感词",
}

const FIELD_LABELS: Record<string, string> = {
    from: "发件人",
    to: "收件人",
    subject: "主题",
    content: "正文",
    any: "任意字段",
}

const MODE_LABELS: Record<string, string> = {
    glob: "通配符",
    keyword: "关键词",
    regex: "正则",
    exact: "精确",
}

export function SafetyTab({ auth }: { auth: string }) {
    const [list, setList] = useState<EmailSafetyDTO[]>([])
    const [loading, setLoading] = useState(false)
    const [typeFilter, setTypeFilter] = useState("")
    const [open, setOpen] = useState(false)
    const [editing, setEditing] = useState<EmailSafetyDTO | null>(null)

    const load = async () => {
        setLoading(true)
        try {
            const res: any = await emailApi.safetyList({ type: typeFilter || undefined, auth })
            setList(res?.data?.list || [])
        } catch (e: any) {
            toast.error(`加载安全规则失败: ${e?.message || ""}`)
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => { load() }, [typeFilter]) // eslint-disable-line react-hooks/exhaustive-deps

    const doDelete = async (r: EmailSafetyDTO) => {
        if (!window.confirm(`确认删除安全规则「${r.value}」？`)) return
        try {
            await emailApi.safetyDelete({ id: r.id, auth })
            toast.success("已删除规则")
            load()
        } catch (e: any) {
            toast.error(`删除失败: ${e?.message || ""}`)
        }
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
                <div className="flex items-center gap-1.5">
                    {[
                        { key: "", label: "全部" },
                        { key: "blacklist", label: "黑名单" },
                        { key: "whitelist", label: "白名单" },
                        { key: "sensitive_word", label: "敏感词" },
                    ].map((t) => (
                        <Button
                            key={t.key}
                            size="sm"
                            variant={typeFilter === t.key ? "default" : "outline"}
                            className="h-8 text-xs"
                            onClick={() => setTypeFilter(t.key)}
                        >
                            {t.label}
                        </Button>
                    ))}
                    <span className="text-muted-foreground ml-2 text-xs">共 {list.length} 条（按优先级从小到大判定）</span>
                </div>
                <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                        <RefreshCw className={`mr-1 size-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
                    </Button>
                    <Button size="sm" onClick={() => { setEditing(null); setOpen(true) }}>
                        <Plus className="mr-1 size-3.5" /> 新增规则
                    </Button>
                </div>
            </div>

            <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-card">
                <Table className="email-management-table" role="table">
                    <TableHeader role="rowgroup">
                        <TableRow role="row">
                            <TableHead role="columnheader" className="w-[85px]">分组</TableHead>
                            <TableHead role="columnheader" className="w-[75px]">动作</TableHead>
                            <TableHead role="columnheader">规则内容</TableHead>
                            <TableHead role="columnheader" className="w-[145px]">匹配维度</TableHead>
                            <TableHead role="columnheader" className="w-[70px]">优先级</TableHead>
                            <TableHead role="columnheader">备注</TableHead>
                            <TableHead role="columnheader" className="w-[100px] text-right">操作</TableHead>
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
                        {!loading && list.length === 0 && (
                            <TableRow role="row">
                                <TableCell role="cell" colSpan={7} className="text-muted-foreground py-8 text-center text-xs">
                                    暂无安全规则
                                </TableCell>
                            </TableRow>
                        )}
                        {list.map((r) => (
                            <TableRow role="row" key={r.id}>
                                <TableCell role="cell" data-label="分组">
                                    <Badge variant="outline" className="text-[10px]">
                                        {TYPE_LABELS[r.type] || r.type}
                                    </Badge>
                                </TableCell>
                                <TableCell role="cell" data-label="动作">
                                    <Badge
                                        variant={r.action === "allow" ? "secondary" : "destructive"}
                                        className="text-[10px]"
                                    >
                                        {r.action === "allow" ? "放行" : "拦截"}
                                    </Badge>
                                </TableCell>
                                <TableCell role="cell" data-label="匹配值" className="font-mono text-xs">{r.value}</TableCell>
                                <TableCell role="cell" data-label="匹配维度" className="text-muted-foreground text-[11px]">
                                    {FIELD_LABELS[r.match_field || ""] || r.match_field || "默认"} · {MODE_LABELS[r.match_mode || ""] || r.match_mode || "默认"}
                                </TableCell>
                                <TableCell role="cell" data-label="优先级" className="text-muted-foreground text-xs">{r.priority ?? "—"}</TableCell>
                                <TableCell role="cell" data-label="备注" className="text-muted-foreground text-xs">{r.note || "—"}</TableCell>
                                <TableCell role="cell" data-label="操作" className="text-right">
                                    <div className="inline-flex items-center gap-1">
                                        <Button size="sm" variant="ghost" className="h-7 px-2" onClick={() => { setEditing(r); setOpen(true) }}>
                                            <Pencil className="size-3" />
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="h-7 px-2 text-destructive hover:text-destructive"
                                            onClick={() => doDelete(r)}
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

            <SafetyFormDialog
                open={open}
                onClose={() => setOpen(false)}
                editing={editing}
                defaultType={typeFilter || "blacklist"}
                auth={auth}
                onSaved={() => { setOpen(false); load() }}
            />
        </div>
    )
}

function SafetyFormDialog({
    open,
    onClose,
    editing,
    defaultType,
    auth,
    onSaved,
}: {
    open: boolean
    onClose: () => void
    editing: EmailSafetyDTO | null
    defaultType: string
    auth: string
    onSaved: () => void
}) {
    const [type, setType] = useState("blacklist")
    const [value, setValue] = useState("")
    const [action, setAction] = useState("block")
    const [matchField, setMatchField] = useState("from")
    const [matchMode, setMatchMode] = useState("glob")
    const [priority, setPriority] = useState(100)
    const [note, setNote] = useState("")
    const [saving, setSaving] = useState(false)

    useEffect(() => {
        if (!open) return
        if (editing) {
            setType(editing.type || "blacklist")
            setValue(editing.value || "")
            setAction(editing.action || (editing.type === "whitelist" ? "allow" : "block"))
            setMatchField(editing.match_field || "from")
            setMatchMode(editing.match_mode || "glob")
            setPriority(editing.priority ?? 100)
            setNote(editing.note || "")
        } else {
            const t = defaultType || "blacklist"
            setType(t)
            setValue("")
            setAction(t === "whitelist" ? "allow" : "block")
            setMatchField(t === "sensitive_word" ? "content" : "from")
            setMatchMode(t === "sensitive_word" ? "keyword" : "glob")
            setPriority(t === "whitelist" ? 10 : 100)
            setNote("")
        }
    }, [open, editing, defaultType])

    const onTypeChange = (t: string) => {
        setType(t)
        if (!editing) {
            setAction(t === "whitelist" ? "allow" : "block")
            setMatchField(t === "sensitive_word" ? "content" : "from")
            setMatchMode(t === "sensitive_word" ? "keyword" : "glob")
            setPriority(t === "whitelist" ? 10 : 100)
        }
    }

    const submit = async () => {
        if (!value.trim()) {
            toast.error("规则内容不能为空")
            return
        }
        setSaving(true)
        try {
            await emailApi.safetySave({
                entry: {
                    ...(editing ? { id: editing.id } : {}),
                    type,
                    value: value.trim(),
                    action,
                    match_field: matchField,
                    match_mode: matchMode,
                    priority: Number(priority),
                    enabled: true,
                    note: note.trim(),
                },
                auth,
            })
            toast.success(editing ? "安全规则已更新" : "安全规则已创建")
            onSaved()
        } catch (e: any) {
            toast.error(`保存失败: ${e?.message || ""}`)
        } finally {
            setSaving(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={(v) => { if (!v) onClose() }}>
            <DialogContent className="max-h-[90dvh] overflow-y-auto max-w-md">
                <DialogHeader>
                    <DialogTitle>{editing ? "编辑安全规则" : "新增安全规则"}</DialogTitle>
                    <DialogDescription>保存后会立即刷新 NW 邮箱规则缓存并触发后台重算。</DialogDescription>
                </DialogHeader>
                <div className="space-y-3">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                            <Label>分组</Label>
                            <select
                                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                value={type}
                                onChange={(e) => onTypeChange(e.target.value)}
                            >
                                <option value="blacklist">黑名单</option>
                                <option value="whitelist">白名单</option>
                                <option value="sensitive_word">敏感词</option>
                            </select>
                        </div>
                        <div className="space-y-1">
                            <Label>动作</Label>
                            <select
                                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                value={action}
                                onChange={(e) => setAction(e.target.value)}
                            >
                                <option value="block">拦截 (block)</option>
                                <option value="allow">放行 (allow)</option>
                            </select>
                        </div>
                    </div>
                    <div className="space-y-1">
                        <Label>规则内容 *</Label>
                        <Input value={value} onChange={(e) => setValue(e.target.value)} placeholder="如：*@spam.com 或 敏感关键词" />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                        <div className="space-y-1">
                            <Label>匹配字段</Label>
                            <select
                                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                value={matchField}
                                onChange={(e) => setMatchField(e.target.value)}
                            >
                                <option value="from">发件人</option>
                                <option value="to">收件人</option>
                                <option value="subject">主题</option>
                                <option value="content">正文</option>
                                <option value="any">任意</option>
                            </select>
                        </div>
                        <div className="space-y-1">
                            <Label>匹配方式</Label>
                            <select
                                className="h-9 w-full rounded-md border bg-background px-2 text-xs"
                                value={matchMode}
                                onChange={(e) => setMatchMode(e.target.value)}
                            >
                                <option value="glob">通配符</option>
                                <option value="keyword">关键词</option>
                                <option value="regex">正则</option>
                                <option value="exact">精确</option>
                            </select>
                        </div>
                        <div className="space-y-1">
                            <Label>优先级</Label>
                            <Input type="number" value={priority} onChange={(e) => setPriority(Number(e.target.value))} />
                        </div>
                    </div>
                    <div className="space-y-1">
                        <Label>备注</Label>
                        <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="可选说明" />
                    </div>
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
