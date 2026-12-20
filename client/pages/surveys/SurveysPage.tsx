import { useEffect, useState } from "react"
import { ArrowLeft, Copy, ExternalLink, FileSpreadsheet, List, MessageSquareText, Plus, RefreshCw, Search, Settings2, Trash2 } from "lucide-react"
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
import { surveyApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"
import type {
    SurveyFieldEntity,
    SurveyFieldType,
    SurveyFormBrief,
    SurveyGroupedRecord,
} from "../../../shared/modules/survey/survey.entity"

const FIELD_TYPES: { value: SurveyFieldType; label: string }[] = [
    { value: "text", label: "单行文本" },
    { value: "textarea", label: "多行文本" },
    { value: "date", label: "日期" },
    { value: "number", label: "数字" },
    { value: "email", label: "邮箱" },
    { value: "radio", label: "单选" },
    { value: "select", label: "下拉选择" },
    { value: "checkboxgroup", label: "多选框组" },
    { value: "checkbox", label: "单项勾选" },
    { value: "file", label: "文件上传" },
    { value: "notice", label: "说明文字" },
    { value: "divider", label: "分隔线" },
]

const PRIORITY_NAME_KEYS = ["中文姓名", "姓名", "名字", "Name", "FullName", "FirstName"]

function pickPriorityField(fields: SurveyFieldEntity[]): SurveyFieldEntity | null {
    const enabled = fields.filter((f) => !f.disabled && f.field_type !== "notice" && f.field_type !== "divider")
    for (const key of PRIORITY_NAME_KEYS) {
        const hit = enabled.find((f) => f.field_name.toLowerCase().includes(key.toLowerCase()))
        if (hit) return hit
    }
    return enabled.find((f) => f.field_type !== "checkbox") || enabled[0] || null
}

function fmtTime(ts: number): string {
    if (!ts) return "—"
    return new Date(ts).toLocaleString("zh-CN", { hour12: false })
}

export function SurveysPage() {
    const auth = getAuth()
    const [forms, setForms] = useState<SurveyFormBrief[]>([])
    const [selectedForm, setSelectedForm] = useState<string>("")
    const [mobileFormOpen, setMobileFormOpen] = useState(false)
    const [tab, setTab] = useState<"records" | "fields">("records")
    const [loadingForms, setLoadingForms] = useState(true)

    const [fields, setFields] = useState<SurveyFieldEntity[]>([])
    const [displayFieldId, setDisplayFieldId] = useState<string>("")
    const [loadingFields, setLoadingFields] = useState(false)

    const [records, setRecords] = useState<SurveyGroupedRecord[]>([])
    const [recordTotal, setRecordTotal] = useState(0)
    const [recordPage, setRecordPage] = useState(1)
    const [recordSearch, setRecordSearch] = useState("")
    const [globalHits, setGlobalHits] = useState<Array<{ form_name: string; total: number }>>([])
    const [loadingRecords, setLoadingRecords] = useState(false)
    const [viewRecord, setViewRecord] = useState<SurveyGroupedRecord | null>(null)
    const [noteDraft, setNoteDraft] = useState("")
    const [savingNote, setSavingNote] = useState(false)

    const [newFormOpen, setNewFormOpen] = useState(false)
    const [newFormName, setNewFormName] = useState("")
    const [newFieldOpen, setNewFieldOpen] = useState(false)
    const [newFieldName, setNewFieldName] = useState("")
    const [newFieldType, setNewFieldType] = useState<SurveyFieldType>("text")
    const [newFieldRequired, setNewFieldRequired] = useState(true)
    const [newFieldComment, setNewFieldComment] = useState("")
    const [newFieldPlaceholder, setNewFieldPlaceholder] = useState("")
    const [radioDrafts, setRadioDrafts] = useState<Record<string, string>>({})

    const loadForms = async (keepSelection = true) => {
        setLoadingForms(true)
        try {
            const res: any = await surveyApi.formList({ auth })
            const list = (res?.data?.list as SurveyFormBrief[]) || []
            setForms(list)
            if (list.length > 0 && (!keepSelection || !list.some((f) => f.form_name === selectedForm))) {
                setSelectedForm(list[0].form_name)
            } else if (list.length === 0) {
                setSelectedForm("")
            }
        } catch (e: any) {
            toast.error(`加载表单列表失败: ${e?.message || ""}`)
        } finally {
            setLoadingForms(false)
        }
    }

    const loadFields = async (formName = selectedForm) => {
        if (!formName) {
            setFields([])
            return
        }
        setLoadingFields(true)
        try {
            const res: any = await surveyApi.fieldList({ form_name: formName, auth })
            const list = (res?.data?.list as SurveyFieldEntity[]) || []
            setFields(list)
            setDisplayFieldId((prev) => {
                if (prev && list.some((f) => f.id === prev && !f.disabled)) return prev
                return pickPriorityField(list)?.id || ""
            })
        } catch (e: any) {
            toast.error(`加载字段失败: ${e?.message || ""}`)
        } finally {
            setLoadingFields(false)
        }
    }

    const loadRecords = async (p = 1, formName = selectedForm) => {
        if (!formName) {
            setRecords([])
            setRecordTotal(0)
            return
        }
        setLoadingRecords(true)
        try {
            const q = recordSearch.trim()
            const [res, hits]: any[] = await Promise.all([
                surveyApi.recordList({
                    form_name: formName,
                    page: p,
                    page_size: 10,
                    search: q || undefined,
                    auth,
                }),
                // 同时看看别的表单有没有，避免为了一个人名逐个表单点过去
                q ? surveyApi.globalSearch({ q, auth }) : Promise.resolve(null),
            ])
            setRecords((res?.data?.records as SurveyGroupedRecord[]) || [])
            setRecordTotal(Number(res?.data?.total || 0))
            setRecordPage(p)
            setGlobalHits((hits?.data?.groups as Array<{ form_name: string; total: number }>) || [])
        } catch (e: any) {
            toast.error(`加载提交记录失败: ${e?.message || ""}`)
        } finally {
            setLoadingRecords(false)
        }
    }

    useEffect(() => {
        loadForms(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        if (!selectedForm) return
        loadFields(selectedForm)
        loadRecords(1, selectedForm)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedForm])

    const doCreateForm = async () => {
        if (!newFormName.trim()) return
        try {
            const res: any = await surveyApi.formCreate({ form_name: newFormName.trim(), auth })
            if (res?.success === false) return toast.error(res?.message || "创建失败")
            toast.success("表单已创建")
            const createdName = newFormName.trim()
            setNewFormOpen(false)
            setNewFormName("")
            await loadForms(true)
            setSelectedForm(createdName)
        } catch (e: any) {
            toast.error(e?.message || "创建失败")
        }
    }

    const doDeleteForm = async (name: string) => {
        if (!window.confirm(`确认删除表单「${name}」及其全部字段与记录？`)) return
        try {
            await surveyApi.formDelete({ form_name: name, auth })
            toast.success("已删除")
            await loadForms(false)
        } catch (e: any) {
            toast.error(e?.message || "删除失败")
        }
    }

    const doCreateField = async () => {
        if (!selectedForm || !newFieldName.trim()) return
        try {
            const res: any = await surveyApi.fieldCreate({
                form_name: selectedForm,
                field_name: newFieldName.trim(),
                field_type: newFieldType,
                required: newFieldRequired,
                comment: newFieldComment.trim(),
                placeholder: newFieldPlaceholder.trim(),
                auth,
            })
            if (res?.success === false) return toast.error(res?.message || "新增字段失败")
            toast.success("字段已添加")
            setNewFieldOpen(false)
            setNewFieldName("")
            setNewFieldComment("")
            setNewFieldPlaceholder("")
            await loadFields()
            await loadForms(true)
        } catch (e: any) {
            toast.error(e?.message || "新增字段失败")
        }
    }

    const toggleField = async (f: SurveyFieldEntity, patch: Partial<SurveyFieldEntity>) => {
        try {
            await surveyApi.fieldUpdate({ id: f.id, ...patch, auth })
            await loadFields()
        } catch (e: any) {
            toast.error(e?.message || "更新失败")
        }
    }

    const doDeleteField = async (f: SurveyFieldEntity) => {
        if (!window.confirm(`确认删除字段「${f.field_name}」？`)) return
        try {
            await surveyApi.fieldDelete({ id: f.id, auth })
            await loadFields()
            await loadForms(true)
        } catch (e: any) {
            toast.error(e?.message || "删除失败")
        }
    }

    const doAddRadio = async (fieldId: string) => {
        const name = (radioDrafts[fieldId] || "").trim()
        if (!name) return
        try {
            await surveyApi.radioCreate({ field_id: fieldId, radio_name: name, auth })
            setRadioDrafts((prev) => ({ ...prev, [fieldId]: "" }))
            await loadFields()
        } catch (e: any) {
            toast.error(e?.message || "添加选项失败")
        }
    }

    const doDeleteRadio = async (radioId: string) => {
        try {
            await surveyApi.radioDelete({ id: radioId, auth })
            await loadFields()
        } catch (e: any) {
            toast.error(e?.message || "删除选项失败")
        }
    }

    const doDeleteRecord = async (itemId: string) => {
        if (!window.confirm(`确认删除提交记录 ${itemId}？`)) return
        try {
            await surveyApi.recordDelete({ item_id: itemId, auth })
            toast.success("已删除")
            await loadRecords(recordPage)
            await loadForms(true)
        } catch (e: any) {
            toast.error(e?.message || "删除失败")
        }
    }

    const doAddNote = async () => {
        if (!viewRecord || !noteDraft.trim()) return
        setSavingNote(true)
        try {
            const res: any = await surveyApi.recordNoteAdd({
                item_id: viewRecord.item_id,
                content: noteDraft.trim(),
                auth,
            })
            const nextNotes = res?.data?.notes || []
            setViewRecord((prev) => (prev ? { ...prev, notes: nextNotes, note: nextNotes[0]?.content || "" } : null))
            setRecords((prev) =>
                prev.map((r) => (r.item_id === viewRecord.item_id ? { ...r, notes: nextNotes, note: nextNotes[0]?.content || "" } : r)),
            )
            setNoteDraft("")
            toast.success("备注已添加")
        } catch (e: any) {
            toast.error(e?.message || "添加备注失败")
        } finally {
            setSavingNote(false)
        }
    }

    const doDeleteNote = async (noteId: string) => {
        if (!viewRecord) return
        try {
            const res: any = await surveyApi.recordNoteDelete({
                item_id: viewRecord.item_id,
                note_id: noteId,
                auth,
            })
            const nextNotes = res?.data?.notes || []
            setViewRecord((prev) => (prev ? { ...prev, notes: nextNotes, note: nextNotes[0]?.content || "" } : null))
            setRecords((prev) =>
                prev.map((r) => (r.item_id === viewRecord.item_id ? { ...r, notes: nextNotes, note: nextNotes[0]?.content || "" } : r)),
            )
            toast.success("已删除备注")
        } catch (e: any) {
            toast.error(e?.message || "删除备注失败")
        }
    }

    const copyText = async (text: string, label: string) => {
        try {
            await navigator.clipboard.writeText(text)
            toast.success(`${label}已复制`)
        } catch {
            toast.error("复制失败")
        }
    }

    const activeForm = forms.find((f) => f.form_name === selectedForm) || null
    const radioLookup = new Map<string, string>()
    for (const f of fields) {
        for (const r of f.radios || []) radioLookup.set(r.id, r.radio_name)
    }

    const resolveRecordDisplay = (field: SurveyFieldEntity, raw: unknown): string => {
        const s = String(raw ?? "")
        if (!s) return "—"
        if (field.field_type === "radio") {
            const sep = s.indexOf("::")
            if (sep >= 0) {
                const rid = s.slice(0, sep)
                const extra = s.slice(sep + 2)
                return `${radioLookup.get(rid) || rid}${extra ? `：${extra}` : ""}`
            }
            return radioLookup.get(s) || s
        }
        if (field.field_type === "mulselect" || field.field_type === "checkboxgroup") {
            return s
                .split(",")
                .filter(Boolean)
                .map((id) => radioLookup.get(id) || id)
                .join("、")
        }
        if ((field.field_type === "select" || field.field_type === "checkbox") && radioLookup.has(s)) {
            return radioLookup.get(s) || s
        }
        return s
    }

    const enabledInputFields = fields.filter(
        (f) => !f.disabled && f.field_type !== "notice" && f.field_type !== "divider",
    )
    const primaryField =
        enabledInputFields.find((f) => f.id === displayFieldId) || pickPriorityField(fields)

    const getPrimaryDisplay = (rec: SurveyGroupedRecord): string => {
        if (!primaryField) return ""
        const cell = rec.data.find((d) => d.field_id === primaryField.id)
        const text = resolveRecordDisplay(primaryField, cell?.field_value)
        return text === "—" ? "" : text
    }

    const totalPages = Math.max(1, Math.ceil(recordTotal / 10))
    const showMobileForm = mobileFormOpen && Boolean(activeForm)

    return (
        <div className="grid min-w-0 gap-4 lg:grid-cols-4">
            <Card className={showMobileForm ? "hidden lg:col-span-1 lg:flex" : "lg:col-span-1"}>
                <CardHeader>
                    <div className="flex items-center justify-between gap-2">
                        <CardTitle className="flex items-center gap-2 text-base">
                            <FileSpreadsheet className="size-4" />
                            表单列表
                        </CardTitle>
                        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => setNewFormOpen(true)}>
                            <Plus className="mr-1 size-3" /> 新建
                        </Button>
                    </div>
                    <CardDescription>内置表单系统，支持公开填写页 /fill?t=...</CardDescription>
                </CardHeader>
                <CardContent className="space-y-1.5">
                    {loadingForms && <p className="text-muted-foreground text-xs">加载中…</p>}
                    {!loadingForms && forms.length === 0 && (
                        <p className="text-muted-foreground text-xs">暂无表单，可点击新建或同步导入。</p>
                    )}
                    {forms.map((f) => {
                        const active = f.form_name === selectedForm
                        return (
                            <div
                                key={f.form_name}
                                className={`flex items-center gap-1.5 rounded-md border px-2.5 py-2 text-xs transition ${
                                    active ? "border-primary bg-primary/10 font-medium" : "hover:bg-accent"
                                }`}
                            >
                                <button
                                    type="button"
                                    onClick={() => { setSelectedForm(f.form_name); setMobileFormOpen(true) }}
                                    className="min-w-0 flex-1 text-left"
                                >
                                    <div className="truncate">{f.form_name}</div>
                                    <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-[11px]">
                                        <span>{f.field_count} 字段 · {f.records_num} 条提交</span>
                                        {(f.noted_num || 0) > 0 && (
                                            <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/15 px-1 text-[10px] font-medium text-sky-600">
                                                <MessageSquareText className="size-2.5" />
                                                {f.noted_num}
                                            </span>
                                        )}
                                    </div>
                                </button>
                                <button
                                    type="button"
                                    title="删除表单"
                                    onClick={() => doDeleteForm(f.form_name)}
                                    className="text-muted-foreground hover:text-destructive shrink-0 p-1"
                                >
                                    <Trash2 className="size-3.5" />
                                </button>
                            </div>
                        )
                    })}
                </CardContent>
            </Card>

            <Card className={showMobileForm ? "lg:col-span-3" : "hidden lg:col-span-3 lg:flex"}>
                <CardHeader>
                    <Button size="sm" variant="ghost" className="mb-1 justify-self-start lg:hidden"
                        onClick={() => setMobileFormOpen(false)}>
                        <ArrowLeft className="size-4" /> 表单列表
                    </Button>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle className="break-words text-base">{selectedForm || "请选择左侧表单"}</CardTitle>
                            {activeForm && (
                                <CardDescription>
                                    共 {activeForm.field_count} 个字段 · {activeForm.records_num} 条提交
                                    {activeForm.last_submit > 0 ? ` · 最近提交 ${fmtTime(activeForm.last_submit)}` : ""}
                                </CardDescription>
                            )}
                        </div>
                        {activeForm?.first_field_id && (
                            <div className="flex flex-wrap items-center gap-1.5">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2.5 text-xs"
                                    onClick={() =>
                                        copyText(`${window.location.origin}/fill?t=${activeForm.first_field_id}`, "公开填表链接")
                                    }
                                >
                                    <Copy className="mr-1 size-3" /> 复制填写链接
                                </Button>
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-7 px-2.5 text-xs"
                                    onClick={() => window.open(`/fill?t=${activeForm.first_field_id}`, "_blank", "noopener")}
                                >
                                    <ExternalLink className="mr-1 size-3" /> 预览填表页
                                </Button>
                            </div>
                        )}
                    </div>

                    {selectedForm && (
                        <div className="flex flex-wrap items-center gap-2 pt-2">
                            <Button
                                size="sm"
                                variant={tab === "records" ? "default" : "outline"}
                                className="h-7 px-2.5 text-xs"
                                onClick={() => setTab("records")}
                            >
                                <List className="mr-1 size-3" /> 提交记录（{recordTotal}）
                            </Button>
                            <Button
                                size="sm"
                                variant={tab === "fields" ? "default" : "outline"}
                                className="h-7 px-2.5 text-xs"
                                onClick={() => setTab("fields")}
                            >
                                <Settings2 className="mr-1 size-3" /> 字段管理（{fields.length}）
                            </Button>
                            {tab === "fields" && (
                                <Button size="sm" className="ml-auto h-7 px-2.5 text-xs" onClick={() => setNewFieldOpen(true)}>
                                    <Plus className="mr-1 size-3" /> 新增字段
                                </Button>
                            )}
                            {tab === "records" && (
                                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                                    {enabledInputFields.length > 0 && (
                                        <select
                                            value={primaryField?.id || ""}
                                            onChange={(e) => setDisplayFieldId(e.target.value)}
                                            title="主显示字段"
                                            className="border-input bg-background h-7 max-w-[160px] rounded-md border px-2 text-xs"
                                        >
                                            {enabledInputFields.map((f) => (
                                                <option key={f.id} value={f.id}>
                                                    {f.field_name}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                    <Input
                                        value={recordSearch}
                                        onChange={(e) => setRecordSearch(e.target.value)}
                                        onKeyDown={(e) => e.key === "Enter" && loadRecords(1)}
                                        placeholder="搜索姓名、内容或 item_id"
                                        className="h-7 w-48 text-xs"
                                    />
                                    <Button size="sm" variant="outline" className="h-7 px-2" onClick={() => loadRecords(1)}>
                                        <Search className="size-3.5" />
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-7 px-2"
                                        onClick={() => loadRecords(recordPage)}
                                    >
                                        <RefreshCw className={`size-3.5 ${loadingRecords ? "animate-spin" : ""}`} />
                                    </Button>
                                    {globalHits.some((h) => h.form_name !== selectedForm) && (
                                        <span className="flex flex-wrap items-center gap-1 text-[11px]">
                                            <span className="text-muted-foreground">其他表单命中：</span>
                                            {globalHits
                                                .filter((h) => h.form_name !== selectedForm)
                                                .map((h) => (
                                                    <button
                                                        key={h.form_name}
                                                        type="button"
                                                        className="hover:bg-accent rounded border px-1.5 py-0.5"
                                                        onClick={() => setSelectedForm(h.form_name)}
                                                    >
                                                        {h.form_name} · {h.total}
                                                    </button>
                                                ))}
                                        </span>
                                    )}
                                </div>
                            )}
                        </div>
                    )}
                </CardHeader>

                <CardContent>
                    {!selectedForm && <p className="text-muted-foreground py-8 text-center text-sm">请先选择或新建一个表单</p>}

                    {selectedForm && tab === "fields" && (
                        <div className="space-y-2">
                            {loadingFields && <p className="text-muted-foreground text-sm">加载中…</p>}
                            {!loadingFields &&
                                fields.map((f, idx) => {
                                    const hasOptions = ["radio", "select", "mulselect", "checkboxgroup", "checkbox"].includes(
                                        f.field_type,
                                    )
                                    return (
                                        <div key={f.id} className="space-y-2 rounded-md border px-3 py-2.5 text-xs">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="text-muted-foreground font-mono">#{idx + 1}</span>
                                                <span className={`font-medium ${f.disabled ? "line-through opacity-50" : ""}`}>
                                                    {f.field_name}
                                                </span>
                                                <Badge variant="outline" className="text-[10px]">
                                                    {FIELD_TYPES.find((t) => t.value === f.field_type)?.label || f.field_type}
                                                </Badge>
                                                {f.required && (
                                                    <Badge variant="secondary" className="text-[10px]">
                                                        必填
                                                    </Badge>
                                                )}
                                                <div className="ml-auto flex items-center gap-1">
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="h-6 px-2 text-[11px]"
                                                        onClick={() => toggleField(f, { required: !f.required })}
                                                    >
                                                        {f.required ? "设为选填" : "设为必填"}
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="h-6 px-2 text-[11px]"
                                                        onClick={() => toggleField(f, { disabled: !f.disabled })}
                                                    >
                                                        {f.disabled ? "启用" : "停用"}
                                                    </Button>
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        className="text-muted-foreground hover:text-destructive h-6 px-1.5"
                                                        onClick={() => doDeleteField(f)}
                                                    >
                                                        <Trash2 className="size-3" />
                                                    </Button>
                                                </div>
                                            </div>
                                            {f.comment && <p className="text-muted-foreground whitespace-pre-line">{f.comment}</p>}
                                            {hasOptions && (
                                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                                    {(f.radios || []).map((r) => (
                                                        <span
                                                            key={r.id}
                                                            className="bg-muted inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px]"
                                                        >
                                                            {r.radio_name}
                                                            <button
                                                                type="button"
                                                                onClick={() => doDeleteRadio(r.id)}
                                                                className="text-muted-foreground hover:text-destructive"
                                                            >
                                                                ×
                                                            </button>
                                                        </span>
                                                    ))}
                                                    <div className="inline-flex items-center gap-1">
                                                        <Input
                                                            value={radioDrafts[f.id] || ""}
                                                            onChange={(e) =>
                                                                setRadioDrafts((prev) => ({ ...prev, [f.id]: e.target.value }))
                                                            }
                                                            onKeyDown={(e) => e.key === "Enter" && doAddRadio(f.id)}
                                                            placeholder="新选项…"
                                                            className="h-6 w-28 text-[11px]"
                                                        />
                                                        <Button
                                                            size="sm"
                                                            variant="outline"
                                                            className="h-6 px-2 text-[11px]"
                                                            onClick={() => doAddRadio(f.id)}
                                                        >
                                                            加选项
                                                        </Button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    )
                                })}
                        </div>
                    )}

                    {selectedForm && tab === "records" && (
                        <div className="space-y-2">
                            {loadingRecords && <p className="text-muted-foreground text-sm">加载中…</p>}
                            {!loadingRecords && records.length === 0 && (
                                <p className="text-muted-foreground py-8 text-center text-sm">暂无提交记录</p>
                            )}
                            {records.map((rec) => {
                                const primaryVal = getPrimaryDisplay(rec)
                                const preview = enabledInputFields
                                    .filter(
                                        (f) =>
                                            f.id !== primaryField?.id &&
                                            f.field_type !== "checkbox" &&
                                            f.field_name.length <= 24,
                                    )
                                    .map((f) => {
                                        const cell = rec.data.find((d) => d.field_id === f.id)
                                        const val = resolveRecordDisplay(f, cell?.field_value)
                                        return val !== "—" ? `${f.field_name.split("\n")[0]}: ${val}` : ""
                                    })
                                    .filter(Boolean)
                                    .slice(0, 3)
                                    .join(" · ")
                                return (
                                    <div key={rec.item_id} className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 text-xs">
                                        <span
                                            className="w-24 shrink-0 truncate font-semibold text-sm"
                                            title={primaryVal || "（未填写）"}
                                        >
                                            {primaryVal || "（未填写）"}
                                        </span>
                                        <Badge variant="secondary" className="w-10 shrink-0 justify-center px-1.5 py-0 text-[10px]">
                                            {rec.item_id.startsWith("mk_") ? "麦客" : "表单"}
                                        </Badge>
                                        <span className="inline-flex w-10 shrink-0 items-center justify-center">
                                            {rec.notes && rec.notes.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => setViewRecord(rec)}
                                                    title={rec.notes.map((n) => n.content).join("\n")}
                                                    className="inline-flex cursor-pointer items-center gap-0.5 rounded bg-sky-500 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs transition hover:bg-sky-600"
                                                >
                                                    <MessageSquareText className="size-3" />
                                                    <span>{rec.notes.length}</span>
                                                </button>
                                            )}
                                        </span>
                                        <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                                            {rec.item_id}
                                        </Badge>
                                        <span className="text-muted-foreground">{fmtTime(rec.submit_time)}</span>
                                        {preview && (
                                            <span className="text-muted-foreground min-w-0 flex-1 truncate">{preview}</span>
                                        )}
                                        {!preview && <span className="flex-1" />}
                                        <div className="flex items-center gap-1">
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-6 px-2 text-[11px]"
                                                onClick={() => setViewRecord(rec)}
                                            >
                                                查看
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-6 px-2 text-[11px]"
                                                onClick={() =>
                                                    copyText(
                                                        `${window.location.origin}/fill?t=${rec.item_id}#code:${rec.code}`,
                                                        "专属修改链接",
                                                    )
                                                }
                                            >
                                                <Copy className="mr-1 size-3" /> 链接
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="text-muted-foreground hover:text-destructive h-6 px-1.5"
                                                onClick={() => doDeleteRecord(rec.item_id)}
                                            >
                                                <Trash2 className="size-3" />
                                            </Button>
                                        </div>
                                    </div>
                                )
                            })}
                            {recordTotal > 10 && (
                                <div className="flex items-center justify-between pt-2 text-xs">
                                    <span className="text-muted-foreground">
                                        共 {recordTotal} 条 · 第 {recordPage}/{totalPages} 页
                                    </span>
                                    <div className="flex gap-1.5">
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-7 px-2 text-xs"
                                            disabled={recordPage <= 1}
                                            onClick={() => loadRecords(recordPage - 1)}
                                        >
                                            上一页
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            className="h-7 px-2 text-xs"
                                            disabled={recordPage >= totalPages}
                                            onClick={() => loadRecords(recordPage + 1)}
                                        >
                                            下一页
                                        </Button>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>

            <Dialog open={newFormOpen} onOpenChange={setNewFormOpen}>
                <DialogContent className="max-w-sm">
                    <DialogHeader>
                        <DialogTitle>新建表单</DialogTitle>
                        <DialogDescription>创建后默认附带一个「中文姓名」字段，可在右侧继续添加字段。</DialogDescription>
                    </DialogHeader>
                    <Input
                        value={newFormName}
                        onChange={(e) => setNewFormName(e.target.value)}
                        onKeyDown={(e) => e.key === "Enter" && doCreateForm()}
                        placeholder="表单名称"
                    />
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setNewFormOpen(false)}>
                            取消
                        </Button>
                        <Button onClick={doCreateForm}>创建</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={newFieldOpen} onOpenChange={setNewFieldOpen}>
                <DialogContent className="max-w-md">
                    <DialogHeader>
                        <DialogTitle>新增字段</DialogTitle>
                    </DialogHeader>
                    <div className="space-y-3 text-xs">
                        <div className="space-y-1">
                            <Label className="text-xs">字段名</Label>
                            <Input value={newFieldName} onChange={(e) => setNewFieldName(e.target.value)} />
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                                <Label className="text-xs">类型</Label>
                                <select
                                    value={newFieldType}
                                    onChange={(e) => setNewFieldType(e.target.value as SurveyFieldType)}
                                    className="border-input bg-background h-9 w-full rounded-md border px-2 text-xs"
                                >
                                    {FIELD_TYPES.map((t) => (
                                        <option key={t.value} value={t.value}>
                                            {t.label}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div className="flex items-end pb-2">
                                <label className="flex items-center gap-2">
                                    <input
                                        type="checkbox"
                                        checked={newFieldRequired}
                                        onChange={(e) => setNewFieldRequired(e.target.checked)}
                                    />
                                    <span>必填项</span>
                                </label>
                            </div>
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">填写说明（可选）</Label>
                            <Input value={newFieldComment} onChange={(e) => setNewFieldComment(e.target.value)} />
                        </div>
                        <div className="space-y-1">
                            <Label className="text-xs">占位提示（可选）</Label>
                            <Input value={newFieldPlaceholder} onChange={(e) => setNewFieldPlaceholder(e.target.value)} />
                        </div>
                    </div>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setNewFieldOpen(false)}>
                            取消
                        </Button>
                        <Button onClick={doCreateField}>添加</Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            <Dialog open={!!viewRecord} onOpenChange={(o) => { if (!o) { setViewRecord(null); setNoteDraft("") } }}>
                <DialogContent className="flex max-h-[90vh] w-[92vw] max-w-[92vw] flex-col sm:max-w-5xl">
                    <DialogHeader>
                        <DialogTitle>
                            提交详情 · {viewRecord && getPrimaryDisplay(viewRecord) ? `${getPrimaryDisplay(viewRecord)} (${viewRecord.item_id})` : viewRecord?.item_id}
                        </DialogTitle>
                        <DialogDescription>最近更新：{fmtTime(viewRecord?.submit_time || 0)}</DialogDescription>
                    </DialogHeader>
                    {viewRecord && (
                        <div className="space-y-4">
                            <div className="max-h-[48vh] space-y-2 overflow-y-auto pr-1 text-xs">
                                {fields
                                    .filter((f) => f.field_type !== "notice" && f.field_type !== "divider")
                                    .map((f) => {
                                        const cell = viewRecord.data.find((d) => d.field_id === f.id)
                                        return (
                                            <div key={f.id} className="grid min-w-0 gap-2 border-b pb-1.5 sm:grid-cols-3">
                                                <span className="text-muted-foreground">{f.field_name}</span>
                                                <span className="col-span-2 break-all whitespace-pre-wrap">
                                                    {resolveRecordDisplay(f, cell?.field_value)}
                                                </span>
                                            </div>
                                        )
                                    })}
                            </div>

                            <div className="space-y-2 border-t pt-3">
                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                    <MessageSquareText className="size-3.5 text-sky-500" />
                                    <span>备注记录（{viewRecord.notes?.length || 0}）</span>
                                </div>
                                {viewRecord.notes && viewRecord.notes.length > 0 ? (
                                    <div className="max-h-36 space-y-1.5 overflow-y-auto pr-1">
                                        {viewRecord.notes.map((n) => (
                                            <div key={n.id} className="bg-muted/50 rounded-md border px-2.5 py-1.5 text-xs">
                                                <div className="text-muted-foreground flex items-center justify-between text-[11px]">
                                                    <span>
                                                        <strong className="text-foreground font-medium">{n.author || "备注"}</strong>
                                                        {n.create_time ? ` · ${fmtTime(n.create_time)}` : ""}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="hover:text-destructive"
                                                        onClick={() => doDeleteNote(n.id)}
                                                        title="删除备注"
                                                    >
                                                        <Trash2 className="size-3" />
                                                    </button>
                                                </div>
                                                <div className="mt-0.5 break-all whitespace-pre-wrap">{n.content}</div>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <p className="text-muted-foreground text-xs">暂无备注</p>
                                )}
                                <div className="flex flex-wrap items-end gap-2">
                                    <Textarea
                                        rows={2}
                                        value={noteDraft}
                                        onChange={(e) => setNoteDraft(e.target.value)}
                                        placeholder="添加跟进备注…"
                                        className="min-h-[52px] text-xs"
                                    />
                                    <Button size="sm" onClick={doAddNote} disabled={savingNote || !noteDraft.trim()}>
                                        添加备注
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
        </div>
    )
}
