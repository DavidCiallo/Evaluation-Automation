import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CheckCircle2, Copy } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Button } from "@/client/components/ui/button"
import { surveyApi } from "@/client/api/instance"
import type {
    SurveyFieldEntity,
    SurveyRecordEntity,
    SurveyTheme,
} from "../../../shared/modules/survey/survey.entity"
import { CheckModal } from "./CheckModal"
import { parseRadioValue, renderControl } from "./Control"

const INPUT_TYPES = ["text", "email", "password", "textarea", "number", "date"]
const DECORATIVE_TYPES = ["notice", "divider"]

function draftStorageKey(entryId: string) {
    return `ts_draft:${entryId}`
}

function readSavedDraft(entryId: string): { item_id?: string; code?: string } {
    try {
        const raw = localStorage.getItem(draftStorageKey(entryId))
        if (raw) {
            const parsed = JSON.parse(raw)
            if (parsed?.item_id && parsed?.code) {
                return { item_id: String(parsed.item_id), code: String(parsed.code) }
            }
        }
    } catch {}
    return {}
}

function writeSavedDraft(entryId: string, item_id: string, code: string) {
    try {
        localStorage.setItem(draftStorageKey(entryId), JSON.stringify({ item_id, code }))
    } catch {}
}

function readHashCode(): string {
    const match = /^#code:([0-9A-Za-z]{4})$/.exec(window.location.hash.trim())
    return match ? match[1] : ""
}

interface FieldRow {
    key: string
    group?: string
    items: Array<{ field: SurveyFieldEntity; questionNumber?: number }>
}

export function FillPage() {
    const [formName, setFormName] = useState("")
    const [formTheme, setFormTheme] = useState<SurveyTheme | null>(null)
    const [fieldList, setFieldList] = useState<SurveyFieldEntity[]>([])
    const [records, setRecords] = useState<SurveyRecordEntity[]>([])
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
    const [highlightFieldId, setHighlightFieldId] = useState<string | null>(null)
    const [submitted, setSubmitted] = useState(false)
    const [pass, setPass] = useState(true)
    const [code, setCode] = useState("")

    const entryIdRef = useRef("")
    const itemIdRef = useRef("")
    const codeRef = useRef("")
    const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
    const pendingValues = useRef<Record<string, number | string | boolean>>({})
    const lastJumpedFieldIdRef = useRef<string | null>(null)

    const loadRecord = async (inputCode: string) => {
        const id = entryIdRef.current
        if (!id) return
        const saved = readSavedDraft(id)
        const effectiveCode = inputCode || saved.code || ""
        const res: any = await surveyApi.history({
            id,
            code: effectiveCode,
            item_id: saved.item_id,
        })
        if (!res?.success || !res?.data) {
            toast.error(res?.message || "加载表单失败或验证码不正确")
            setCode("")
            setPass(false)
            return
        }
        const d = res.data
        itemIdRef.current = d.item_id
        codeRef.current = d.code
        writeSavedDraft(id, d.item_id, d.code)
        setFormName(d.form_name || "")
        setFormTheme(d.form_theme || null)
        setFieldList(d.fields || [])
        setRecords(d.records || [])
        setPass(true)
        if (d.form_name) document.title = d.form_theme?.headline || d.form_name
    }

    const changeCode = (next: string) => {
        if (next.length > 4) return
        setCode(next)
        if (next.length === 4) loadRecord(next)
    }

    const doSubmit = useCallback(async (field_id: string, field_value: number | string | boolean) => {
        const item_id = itemIdRef.current
        if (!item_id) return
        delete pendingValues.current[field_id]
        setRecords((prev) => {
            const exist = prev.find((i) => i.field_id === field_id)
            if (exist) return prev.map((r) => (r.field_id === field_id ? { ...r, field_value } : r))
            return [
                ...prev,
                { id: "", item_id, field_id, field_value, create_time: 0, update_time: 0, delete_time: null },
            ]
        })
        const res: any = await surveyApi.submit({ item_id, field_id, field_value })
        if (!res?.success) {
            toast.error(res?.message || "保存失败")
        }
    }, [])

    const submitRecord = (
        field_id: string,
        field_value: number | string | boolean,
        field_type?: string,
        immediate?: boolean,
    ) => {
        if (!field_id) return
        setFieldErrors((prev) => {
            if (!prev[field_id]) return prev
            const next = { ...prev }
            delete next[field_id]
            return next
        })
        const item_id = itemIdRef.current
        setRecords((prev) => {
            const exist = prev.find((i) => i.field_id === field_id)
            if (exist) return prev.map((r) => (r.field_id === field_id ? { ...r, field_value } : r))
            return [
                ...prev,
                { id: "", item_id, field_id, field_value, create_time: 0, update_time: 0, delete_time: null },
            ]
        })

        if (!immediate && field_type && (INPUT_TYPES.includes(field_type) || field_type === "radio")) {
            pendingValues.current[field_id] = field_value
            if (timers.current[field_id]) clearTimeout(timers.current[field_id])
            timers.current[field_id] = setTimeout(() => {
                doSubmit(field_id, field_value)
            }, 900)
        } else {
            if (timers.current[field_id]) clearTimeout(timers.current[field_id])
            doSubmit(field_id, field_value)
        }
    }

    useEffect(() => {
        const id = new URLSearchParams(window.location.search).get("t") || ""
        if (!id) {
            toast.error("链接缺少表单参数")
            return
        }
        entryIdRef.current = id
        loadRecord(readHashCode())

        const flushPending = () => {
            const item_id = itemIdRef.current
            if (!item_id) return
            for (const [fid, val] of Object.entries(pendingValues.current)) {
                if (timers.current[fid]) clearTimeout(timers.current[fid])
                delete pendingValues.current[fid]
                fetch("/api/survey/submit", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ item_id, field_id: fid, field_value: val }),
                    keepalive: true,
                }).catch(() => {})
            }
        }
        const onVis = () => {
            if (document.visibilityState === "hidden") flushPending()
        }
        window.addEventListener("pagehide", flushPending)
        document.addEventListener("visibilitychange", onVis)
        return () => {
            window.removeEventListener("pagehide", flushPending)
            document.removeEventListener("visibilitychange", onVis)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const enabledFields = useMemo(() => fieldList.filter((f) => !f.disabled), [fieldList])
    const answerableFields = useMemo(
        () => enabledFields.filter((f) => !DECORATIVE_TYPES.includes(f.field_type)),
        [enabledFields],
    )

    const isFieldMissing = useCallback(
        (field: SurveyFieldEntity): string | null => {
            if (DECORATIVE_TYPES.includes(field.field_type)) return null
            const raw = records.find((r) => r.field_id === field.id)?.field_value
            if (field.field_type === "radio") {
                const { selectedId, inlineText } = parseRadioValue(raw, field.radios)
                if (!selectedId) return field.required ? "请选择一个选项" : null
                const selectedRadio = field.radios?.find((r) => r.id === selectedId)
                if (selectedRadio?.has_input && selectedRadio.input_required && !inlineText.trim()) {
                    return "请填写所选选项对应的内容"
                }
                return null
            }
            const empty = raw === undefined || raw === null || String(raw).trim() === ""
            if (empty && field.required) return "此项为必填项"
            return null
        },
        [records],
    )

    const isFilled = useCallback(
        (field: SurveyFieldEntity) => {
            if (DECORATIVE_TYPES.includes(field.field_type)) return true
            const raw = records.find((r) => r.field_id === field.id)?.field_value
            if (field.field_type === "radio") {
                const { selectedId, inlineText } = parseRadioValue(raw, field.radios)
                if (!selectedId) return false
                const selectedRadio = field.radios?.find((r) => r.id === selectedId)
                if (selectedRadio?.has_input && selectedRadio.input_required) return inlineText.trim().length > 0
                return true
            }
            return raw !== undefined && raw !== null && String(raw).trim() !== ""
        },
        [records],
    )

    const filledCount = useMemo(() => answerableFields.filter((f) => isFilled(f)).length, [answerableFields, isFilled])
    const missingRequiredFields = useMemo(
        () => answerableFields.filter((f) => isFieldMissing(f) !== null),
        [answerableFields, isFieldMissing],
    )
    const percent = answerableFields.length ? Math.round((filledCount / answerableFields.length) * 100) : 0

    const fieldRows = useMemo<FieldRow[]>(() => {
        const rows: FieldRow[] = []
        let qNum = 0
        const showNumbers = formTheme?.show_numbers !== false
        for (const field of enabledFields) {
            const isDecorative = DECORATIVE_TYPES.includes(field.field_type)
            const questionNumber = !isDecorative && showNumbers ? ++qNum : undefined
            const group = field.row_group?.trim() || undefined
            const prev = rows[rows.length - 1]
            if (group && prev && prev.group === group) {
                prev.items.push({ field, questionNumber })
            } else {
                rows.push({
                    key: group ? `group-${group}-${field.id}` : `field-${field.id}`,
                    group,
                    items: [{ field, questionNumber }],
                })
            }
        }
        return rows
    }, [enabledFields, formTheme])

    function focusFieldElement(fieldId: string) {
        const el = document.getElementById(`field-${fieldId}`)
        if (!el) return
        el.scrollIntoView({ behavior: "smooth", block: "center" })
        setHighlightFieldId(fieldId)
        setTimeout(() => setHighlightFieldId((cur) => (cur === fieldId ? null : cur)), 1800)
        const focusable = el.querySelector<HTMLElement>("input:not([type='hidden']), textarea, select, [role='radio']")
        focusable?.focus({ preventScroll: true })
    }

    function jumpToNextUnfilled() {
        if (missingRequiredFields.length === 0) {
            toast.success("所有必填项均已填写完成！")
            return
        }
        let targetIdx = 0
        const lastId = lastJumpedFieldIdRef.current
        if (lastId && missingRequiredFields.length > 1) {
            const lastIdx = missingRequiredFields.findIndex((f) => f.id === lastId)
            if (lastIdx >= 0) targetIdx = (lastIdx + 1) % missingRequiredFields.length
        }
        const target = missingRequiredFields[targetIdx]
        lastJumpedFieldIdRef.current = target.id
        focusFieldElement(target.id)
    }

    async function handleFormSubmit(e: React.FormEvent) {
        e.preventDefault()
        const flushJobs: Promise<void>[] = []
        for (const [fid, val] of Object.entries(pendingValues.current)) {
            if (timers.current[fid]) clearTimeout(timers.current[fid])
            flushJobs.push(doSubmit(fid, val))
        }
        for (const f of answerableFields) {
            if (f.field_type === "radio" && !records.find((r) => r.field_id === f.id)) {
                const def = f.radios?.find((r) => r.useful !== false && r.default_checked)
                if (def) flushJobs.push(doSubmit(f.id, def.id))
            }
        }
        if (flushJobs.length > 0) await Promise.all(flushJobs)

        const nextErrors: Record<string, string> = {}
        let firstInvalid: SurveyFieldEntity | null = null
        for (const f of answerableFields) {
            const err = isFieldMissing(f)
            if (err) {
                nextErrors[f.id] = err
                if (!firstInvalid) firstInvalid = f
            }
        }
        if (firstInvalid) {
            setFieldErrors(nextErrors)
            toast.error("还有必填项未填写，请核对")
            lastJumpedFieldIdRef.current = firstInvalid.id
            focusFieldElement(firstInvalid.id)
            return
        }

        setFieldErrors({})
        const itemId = itemIdRef.current
        const itemCode = codeRef.current
        if (itemId && itemCode) {
            const res: any = await surveyApi.complete({ item_id: itemId, code: itemCode })
            if (!res?.success) {
                toast.error(res?.message || "提交失败")
                return
            }
        }
        setSubmitted(true)
        window.scrollTo({ top: 0, behavior: "smooth" })
        toast.success("提交成功，感谢填写！")
    }

    const copyResumeLink = async () => {
        const url = `${window.location.origin}/fill?t=${itemIdRef.current}#code:${codeRef.current}`
        try {
            await navigator.clipboard.writeText(url)
            toast.success("专属修改链接已复制")
        } catch {
            toast.error("复制失败")
        }
    }

    if (!pass) return <CheckModal value={code} change={changeCode} />
    if (!formName) {
        return <div className="text-muted-foreground flex min-h-screen items-center justify-center">加载中…</div>
    }

    const isClassic = formTheme?.style === "classic"
    const themeColor = formTheme?.theme_color || "#C69C57"
    const titleColor = formTheme?.title_color || "#C0392B"
    const descColor = formTheme?.desc_color || "#666666"

    if (isClassic) {
        return (
            <div
                className="min-h-screen w-full pb-14 text-[#222222]"
                style={{
                    backgroundColor: formTheme.body_bg || "#EAE6E3",
                    backgroundImage: formTheme.bg_image_url ? `url(${formTheme.bg_image_url})` : undefined,
                    backgroundRepeat: "repeat-y",
                    backgroundPosition: "right top",
                }}
            >
                <div
                    className="mx-auto w-full max-w-[960px] shadow-[0_1px_6px_rgba(0,0,0,0.06)]"
                    style={{ backgroundColor: formTheme.card_bg || "#FEFEFE" }}
                >
                    <div
                        className="relative flex min-h-[260px] sm:min-h-[380px] flex-col justify-between overflow-hidden px-6 py-8 sm:px-12 sm:py-10"
                        style={{
                            backgroundColor: formTheme.card_bg || "#FEFEFE",
                            backgroundImage: formTheme.banner_url
                                ? `linear-gradient(to bottom, rgba(254,254,254,0.08) 0%, rgba(254,254,254,0.18) 65%, rgba(254,254,254,0.72) 100%), url(${formTheme.banner_url})`
                                : undefined,
                            backgroundSize: "cover",
                            backgroundPosition: "center",
                        }}
                    >
                        <div className="flex flex-1 flex-col justify-between gap-6 sm:flex-row sm:items-end">
                            {formTheme.logo_url ? (
                                <img
                                    src={formTheme.logo_url}
                                    alt={formTheme.headline || formName}
                                    className="h-32 w-32 self-start object-contain sm:h-56 sm:w-56 sm:self-center"
                                />
                            ) : (
                                <div />
                            )}
                            <div className="mt-auto text-right">
                                <h1
                                    className="text-2xl font-bold leading-tight tracking-tight sm:text-[34px]"
                                    style={{ color: formTheme.headline_color || "#3E3D32" }}
                                >
                                    {formTheme.headline || formName}
                                </h1>
                                {formTheme.subtitle && (
                                    <p
                                        className="mt-2.5 text-sm font-bold sm:text-[16px]"
                                        style={{ color: formTheme.subtitle_color || "#3E3D32" }}
                                    >
                                        {formTheme.subtitle}
                                    </p>
                                )}
                            </div>
                        </div>
                    </div>

                    {submitted ? (
                        <div className="flex flex-col items-center justify-center px-6 py-20 text-center">
                            <CheckCircle2 className="mb-4 size-14" style={{ color: themeColor }} />
                            <h2 className="text-xl font-bold">表单已提交成功</h2>
                            <p className="mt-2 max-w-md text-sm text-[#666666]">
                                您的资料已自动同步给签证顾问，后续如需补充修改，可随时使用您的专属链接打开。
                            </p>
                            <div className="mt-6 flex flex-wrap gap-3">
                                <Button variant="outline" onClick={copyResumeLink}>
                                    <Copy className="mr-1.5 size-4" />
                                    复制修改链接
                                </Button>
                                <Button variant="ghost" onClick={() => setSubmitted(false)}>
                                    继续修改
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <form onSubmit={handleFormSubmit} noValidate className="px-6 pb-12 pt-6 sm:px-12">
                            <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded bg-[#F7F4F0] px-4 py-2.5 text-xs text-[#666666]">
                                <span>
                                    已填 {filledCount}/{answerableFields.length} 项（{percent}%）· 内容实时自动保存
                                </span>
                                <div className="flex items-center gap-2">
                                    {missingRequiredFields.length > 0 && (
                                        <button
                                            type="button"
                                            onClick={jumpToNextUnfilled}
                                            className="font-medium underline"
                                            style={{ color: titleColor }}
                                        >
                                            定位未填必填项（{missingRequiredFields.length}）
                                        </button>
                                    )}
                                    <button type="button" onClick={copyResumeLink} className="underline">
                                        复制进度链接
                                    </button>
                                </div>
                            </div>

                            <div className="space-y-6">
                                {fieldRows.map((row) => (
                                    <div
                                        key={row.key}
                                        className={
                                            row.items.length > 1
                                                ? "grid grid-cols-1 gap-5 sm:grid-cols-2"
                                                : "flex flex-col"
                                        }
                                    >
                                        {row.items.map(({ field, questionNumber }) => (
                                            <div
                                                key={field.id}
                                                id={`field-${field.id}`}
                                                className={`rounded p-2 transition-colors ${
                                                    highlightFieldId === field.id ? "bg-[#FFF5E6] ring-2 ring-[#C69C57]" : ""
                                                }`}
                                            >
                                                {renderControl(
                                                    records,
                                                    field,
                                                    (fid, val, imm) => submitRecord(fid, val, field.field_type, imm),
                                                    {
                                                        classic: true,
                                                        questionNumber,
                                                        themeColor,
                                                        titleColor,
                                                        descColor,
                                                        inRowGroup: row.items.length > 1,
                                                        error: fieldErrors[field.id],
                                                    },
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                ))}
                            </div>

                            <div className="mt-10 flex justify-center">
                                <button
                                    type="submit"
                                    className="h-11 min-w-[220px] cursor-pointer rounded-[2px] px-10 text-base font-bold transition-opacity hover:opacity-90"
                                    style={{
                                        backgroundColor: formTheme.submit_bg || "#C16071",
                                        color: formTheme.submit_color || "#FFFFFF",
                                    }}
                                >
                                    {formTheme.submit_text || "提交表单"}
                                </button>
                            </div>
                        </form>
                    )}
                </div>
            </div>
        )
    }

    return (
        <div className="mx-auto min-h-screen w-full max-w-2xl px-4 py-10">
            <div className="mb-6 flex flex-wrap items-center justify-between gap-2 border-b pb-4">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight">{formName}</h1>
                    <p className="text-muted-foreground mt-1 text-xs">
                        已填 {filledCount}/{answerableFields.length} 项（{percent}%）· 内容实时自动保存
                    </p>
                </div>
                <div className="flex flex-wrap gap-2">
                    {missingRequiredFields.length > 0 && (
                        <Button type="button" size="sm" variant="outline" onClick={jumpToNextUnfilled}>
                            未填必填项（{missingRequiredFields.length}）
                        </Button>
                    )}
                    <Button type="button" size="sm" variant="ghost" onClick={copyResumeLink}>
                        <Copy className="mr-1 size-3.5" /> 复制链接
                    </Button>
                </div>
            </div>

            {submitted ? (
                <div className="flex flex-col items-center gap-3 rounded-lg border py-14 text-center">
                    <CheckCircle2 className="size-10 text-emerald-500" />
                    <div className="text-lg font-medium">提交成功</div>
                    <p className="text-muted-foreground text-sm">您的信息已同步保存，可随时通过专属链接回来修改。</p>
                    <div className="mt-2 flex gap-2">
                        <Button variant="outline" onClick={copyResumeLink}>
                            <Copy className="mr-1 size-4" /> 复制修改链接
                        </Button>
                        <Button variant="ghost" onClick={() => setSubmitted(false)}>
                            返回修改
                        </Button>
                    </div>
                </div>
            ) : (
                <form onSubmit={handleFormSubmit} noValidate className="space-y-5">
                    {fieldRows.map((row) => (
                        <div
                            key={row.key}
                            className={row.items.length > 1 ? "grid grid-cols-1 gap-4 sm:grid-cols-2" : "flex flex-col"}
                        >
                            {row.items.map(({ field }) => (
                                <div
                                    key={field.id}
                                    id={`field-${field.id}`}
                                    className={`rounded-md p-1 transition ${
                                        highlightFieldId === field.id ? "ring-primary bg-primary/5 ring-2" : ""
                                    }`}
                                >
                                    {renderControl(
                                        records,
                                        field,
                                        (fid, val, imm) => submitRecord(fid, val, field.field_type, imm),
                                        {
                                            classic: false,
                                            inRowGroup: row.items.length > 1,
                                            error: fieldErrors[field.id],
                                        },
                                    )}
                                </div>
                            ))}
                        </div>
                    ))}

                    <Button type="submit" className="w-full">
                        提交表单
                    </Button>
                </form>
            )}
        </div>
    )
}
