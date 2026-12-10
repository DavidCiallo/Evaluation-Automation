import { useEffect, useState } from "react"
import { FileImage, Mail, Smartphone, Upload, User, X } from "lucide-react"
import { Input } from "@/client/components/ui/input"
import { Label } from "@/client/components/ui/label"
import { Textarea } from "@/client/components/ui/textarea"
import { Button } from "@/client/components/ui/button"
import { surveyApi } from "@/client/api/instance"
import type {
    SurveyFieldEntity,
    SurveyRadioEntity,
    SurveyRecordEntity,
} from "../../../shared/modules/survey/survey.entity"
import { DatePickerInput } from "./DatePickerInput"

export interface RenderControlOptions {
    classic?: boolean
    questionNumber?: number
    themeColor?: string
    titleColor?: string
    descColor?: string
    inRowGroup?: boolean
    error?: string
}

export const RADIO_INLINE_SEP = "::"

export function parseRadioValue(
    rawValue: string | number | boolean | undefined,
    radios?: SurveyRadioEntity[],
): { selectedId: string; inlineText: string } {
    const str = rawValue === undefined || rawValue === null ? "" : String(rawValue)
    if (!str) {
        const def = radios?.find((r) => r.useful !== false && r.default_checked)
        return { selectedId: def ? def.id : "", inlineText: "" }
    }
    const sepIdx = str.indexOf(RADIO_INLINE_SEP)
    if (sepIdx !== -1) {
        return {
            selectedId: str.slice(0, sepIdx),
            inlineText: str.slice(sepIdx + RADIO_INLINE_SEP.length),
        }
    }
    return { selectedId: str, inlineText: "" }
}

function getWidthClass(width?: string, inRowGroup?: boolean): string {
    if (inRowGroup || !width || width === "100%") return "w-full"
    if (width === "80%") return "w-full md:w-[80%]"
    if (width === "50%") return "w-full md:w-[50%]"
    return "w-full"
}

function PrefixIcon({ icon, classic, themeColor }: { icon?: string; classic?: boolean; themeColor: string }) {
    if (!icon) return null
    const style = classic ? { color: `${themeColor}B8` } : undefined
    const cls = "pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground"
    if (icon === "user") return <User className={cls} style={style} />
    if (icon === "phone") return <Smartphone className={cls} style={style} />
    if (icon === "mail") return <Mail className={cls} style={style} />
    return null
}

function RadioControl({
    field,
    rawValue,
    classic,
    themeColor,
    submitRecord,
}: {
    field: SurveyFieldEntity
    rawValue: string | number | boolean | undefined
    classic?: boolean
    themeColor: string
    submitRecord: (field_id: string, field_value: number | string, immediate?: boolean) => void
}) {
    const activeRadios = (field.radios || []).filter((r) => r.useful !== false)
    const parsed = parseRadioValue(rawValue, activeRadios)
    const [selectedId, setSelectedId] = useState(parsed.selectedId)
    const [inlineText, setInlineText] = useState(parsed.inlineText)

    useEffect(() => {
        const next = parseRadioValue(rawValue, activeRadios)
        setSelectedId(next.selectedId)
        setInlineText(next.inlineText)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rawValue, field.id])

    function handleSelect(radio: SurveyRadioEntity) {
        const nextInline = radio.id === selectedId ? inlineText : ""
        setSelectedId(radio.id)
        setInlineText(nextInline)
        if (radio.has_input) {
            submitRecord(field.id, `${radio.id}${RADIO_INLINE_SEP}${nextInline}`, true)
        } else {
            submitRecord(field.id, radio.id, true)
        }
    }

    function handleInlineChange(radio: SurveyRadioEntity, text: string) {
        setSelectedId(radio.id)
        setInlineText(text)
        submitRecord(field.id, `${radio.id}${RADIO_INLINE_SEP}${text}`, false)
    }

    return (
        <div className="flex flex-col gap-1 pt-0.5">
            {activeRadios.map((radio) => {
                const isSelected = selectedId === radio.id
                return (
                    <div
                        key={radio.id}
                        role="radio"
                        aria-checked={isSelected}
                        tabIndex={0}
                        onClick={() => handleSelect(radio)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault()
                                handleSelect(radio)
                            }
                        }}
                        className={
                            classic
                                ? "group/opt -mx-2 flex cursor-pointer flex-wrap items-center gap-x-2.5 gap-y-2 rounded-[2px] border-l-2 border-transparent px-2 py-1.5 transition-colors hover:border-[#C69C57]/45 hover:bg-[#C69C57]/[0.10]"
                                : "-mx-2 flex cursor-pointer flex-wrap items-center gap-x-2.5 gap-y-2 rounded-md px-2 py-1.5 transition-colors hover:bg-accent"
                        }
                    >
                        <span
                            className="flex size-[18px] shrink-0 items-center justify-center rounded-full border bg-white transition-colors"
                            style={{ borderColor: isSelected ? themeColor : "#C4C0BA" }}
                        >
                            {isSelected && (
                                <span
                                    className="size-[10px] rounded-full"
                                    style={{ backgroundColor: themeColor }}
                                />
                            )}
                        </span>
                        <span className={classic ? "text-[14px] leading-snug text-[#1F1F1F]" : "text-sm leading-snug"}>
                            {radio.radio_name}
                        </span>

                        {radio.has_input && isSelected && (
                            <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                {radio.input_required && <span className="font-bold text-[#C0392B]">*</span>}
                                <input
                                    type="text"
                                    value={inlineText}
                                    placeholder={radio.input_placeholder || ""}
                                    onChange={(e) => handleInlineChange(radio, e.target.value)}
                                    className={
                                        classic
                                            ? "h-[32px] w-52 sm:w-60 rounded-[2px] border border-[#CCCCCC] bg-white px-2.5 text-[13.5px] text-black outline-none transition-colors hover:border-[#C69C57] focus:border-[#C69C57]"
                                            : "border-input bg-background h-8 w-52 rounded-md border px-2.5 text-sm outline-none focus-visible:ring-1"
                                    }
                                />
                            </div>
                        )}
                    </div>
                )
            })}
        </div>
    )
}

export function renderControl(
    records: SurveyRecordEntity[],
    field: SurveyFieldEntity,
    submitRecord: (field_id: string, field_value: number | string, immediate?: boolean) => void,
    options?: RenderControlOptions,
) {
    const classic = !!options?.classic
    const themeColor = options?.themeColor || "#C69C57"
    const titleColor = options?.titleColor || "#C0392B"
    const descColor = options?.descColor || "#666666"
    const widthClass = getWidthClass(field.width, options?.inRowGroup)

    if (field.field_type === "notice") {
        return (
            <div
                className={
                    classic
                        ? "whitespace-pre-line text-[14px] leading-[1.75] text-[#333333]"
                        : "text-muted-foreground whitespace-pre-line text-sm leading-relaxed"
                }
            >
                {field.comment || field.field_name}
            </div>
        )
    }

    if (field.field_type === "divider") {
        const isSolid = field.separator_style === "solid"
        return (
            <hr
                className={`my-2 border-0 border-t ${isSolid ? "border-solid" : "border-dashed"} ${
                    classic ? "border-[#D6D1CB]" : "border-border"
                }`}
            />
        )
    }

    const record = records.find((r) => r.field_id === field.id)
    const field_value = record?.field_value ?? ""
    let render_value = String(field_value)
    let choose_value = String(field_value)
    let choose_keys: string[] = []
    if (field.field_type === "mulselect" || field.field_type === "checkboxgroup") {
        const ids = String(field_value).split(",").filter(Boolean)
        choose_keys = ids.filter((id) => field.radios?.some((r) => r.id === id))
        choose_value = choose_keys[0] || String(field_value)
        render_value = choose_keys
            .map((id) => field.radios?.find((r) => r.id === id)?.radio_name || id)
            .join(", ")
    } else if (field.radios?.find((i) => i.id == field_value)) {
        choose_value = String(field_value)
        render_value = String(field.radios?.find((i) => i.id == field_value)?.radio_name)
    }

    const classicInputClass =
        "h-[38px] w-full rounded-[2px] border border-[#D4D4D4] bg-white px-3 text-[14px] text-black placeholder:text-black/45 transition-colors outline-none hover:border-[#C69C57] focus:border-[#C69C57]"
    const classicTextareaClass =
        "min-h-[108px] w-full rounded-[2px] border border-[#D4D4D4] bg-white px-3 py-2.5 text-[14px] text-black placeholder:text-black/45 transition-colors outline-none hover:border-[#C69C57] focus:border-[#C69C57] resize-y"

    const fieldLabel = classic ? (
        <div className="mb-2 flex flex-col">
            <div
                className="whitespace-pre-line text-[15.5px] sm:text-[16px] font-bold leading-[1.45]"
                style={{ color: titleColor }}
            >
                {options?.questionNumber !== undefined ? `${options.questionNumber}) ` : ""}
                {field.field_name}
                {field.required && <span className="ml-1 font-bold text-[#D93025]">*</span>}
            </div>
            {field.comment && (
                <div className="mt-1 whitespace-pre-line text-[13.5px] leading-[1.6]" style={{ color: descColor }}>
                    {field.comment}
                </div>
            )}
        </div>
    ) : (
        <div className="flex flex-col">
            <Label className="pb-1">
                <span>{field.field_name}</span>
                {field.required && <span className="text-destructive ml-1">*</span>}
            </Label>
            {field.comment && (
                <span className="text-muted-foreground pb-1 text-xs whitespace-pre-line">{field.comment}</span>
            )}
        </div>
    )

    const errorBanner = options?.error ? (
        <p className="mt-1.5 text-xs font-medium text-[#D93025]">{options.error}</p>
    ) : null

    switch (field.field_type) {
        case "text":
        case "email":
        case "password": {
            const hasIcon = !!field.icon
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className={`relative ${widthClass}`}>
                        <PrefixIcon icon={field.icon} classic={classic} themeColor={themeColor} />
                        {classic ? (
                            <input
                                type={field.field_type}
                                required={field.required}
                                placeholder={field.placeholder || ""}
                                defaultValue={render_value}
                                onChange={(e) => submitRecord(field.id, e.target.value, false)}
                                autoComplete="off"
                                className={`${classicInputClass} ${hasIcon ? "pl-9" : ""}`}
                            />
                        ) : (
                            <Input
                                type={field.field_type}
                                required={field.required}
                                placeholder={field.placeholder || " "}
                                defaultValue={render_value}
                                onChange={(e) => submitRecord(field.id, e.target.value, false)}
                                autoComplete="off"
                                className={hasIcon ? "pl-9" : undefined}
                            />
                        )}
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "textarea": {
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className={widthClass}>
                        {classic ? (
                            <textarea
                                placeholder={field.placeholder}
                                required={field.required}
                                defaultValue={render_value}
                                onChange={(e) => submitRecord(field.id, e.target.value, false)}
                                className={classicTextareaClass}
                            />
                        ) : (
                            <Textarea
                                placeholder={field.placeholder}
                                required={field.required}
                                defaultValue={render_value}
                                onChange={(e) => submitRecord(field.id, e.target.value, false)}
                                className="min-h-[80px]"
                            />
                        )}
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "number": {
            const initVal = !field_value && field_value !== 0 ? "" : isNaN(Number(render_value)) ? "" : String(render_value)
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className={widthClass}>
                        {classic ? (
                            <input
                                type="number"
                                required={field.required}
                                placeholder={field.placeholder}
                                defaultValue={initVal}
                                onChange={(e) => submitRecord(field.id, e.target.value, false)}
                                className={classicInputClass}
                            />
                        ) : (
                            <Input
                                type="number"
                                required={field.required}
                                placeholder={field.placeholder}
                                defaultValue={initVal}
                                onChange={(e) => submitRecord(field.id, e.target.value, false)}
                            />
                        )}
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "date": {
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className={widthClass}>
                        <DatePickerInput
                            value={render_value}
                            placeholder={field.placeholder || "YYYY-MM-DD"}
                            required={field.required}
                            icon={field.icon}
                            classic={classic}
                            themeColor={themeColor}
                            onChange={(val) => submitRecord(field.id, val, false)}
                        />
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "month":
        case "time":
        case "color": {
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className={widthClass}>
                        <Input
                            type={field.field_type}
                            required={field.required}
                            defaultValue={render_value}
                            onChange={(e) => submitRecord(field.id, e.target.value, true)}
                        />
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "radio": {
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <RadioControl
                        field={field}
                        rawValue={record?.field_value}
                        classic={classic}
                        themeColor={themeColor}
                        submitRecord={submitRecord}
                    />
                    {errorBanner}
                </div>
            )
        }
        case "select": {
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className={widthClass}>
                        <select
                            value={choose_value}
                            onChange={(e) => submitRecord(field.id, e.target.value, true)}
                            className={
                                classic
                                    ? `${classicInputClass} cursor-pointer`
                                    : "border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
                            }
                        >
                            <option value="">{field.placeholder || "请选择"}</option>
                            {(field.radios || [])
                                .filter((r) => r.useful !== false)
                                .map((radio) => (
                                    <option key={radio.id} value={radio.id}>
                                        {radio.radio_name}
                                    </option>
                                ))}
                        </select>
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "mulselect":
        case "checkboxgroup": {
            const radios = (field.radios || []).filter((r) => r.useful !== false)
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    <div className="flex flex-wrap gap-x-6 gap-y-2 pt-1">
                        {radios.map((radio) => (
                            <label key={radio.id} className="flex cursor-pointer items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    checked={choose_keys.includes(radio.id)}
                                    onChange={(e) => {
                                        const next = new Set(choose_keys)
                                        if (e.target.checked) next.add(radio.id)
                                        else next.delete(radio.id)
                                        submitRecord(field.id, Array.from(next).join(","), true)
                                    }}
                                    className="size-4 rounded border"
                                />
                                <span>{radio.radio_name}</span>
                            </label>
                        ))}
                    </div>
                    {errorBanner}
                </div>
            )
        }
        case "checkbox": {
            const first = (field.radios || []).find((r) => r.useful !== false)
            if (!first) return <div />
            return (
                <div className="flex flex-col">
                    {fieldLabel}
                    <label className="flex cursor-pointer items-center gap-2 pb-1 text-sm">
                        <input
                            type="checkbox"
                            checked={first.id === choose_value}
                            onChange={(e) => submitRecord(field.id, e.target.checked ? first.id : "", true)}
                            className="size-4 rounded border"
                        />
                        <span>{first.radio_name}</span>
                    </label>
                    {errorBanner}
                </div>
            )
        }
        case "file": {
            const isImage = /\.(jpg|jpeg|png|gif|webp|bmp)$/i.test(render_value)
            const fileInput = (
                <input
                    type="file"
                    className="hidden"
                    accept="image/*,.pdf,.doc,.docx,.xls,.xlsx"
                    onChange={(e) => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        e.target.value = ""
                        const reader = new FileReader()
                        reader.onload = async () => {
                            const base64 = String(reader.result || "").split(",")[1] || ""
                            const res: any = await surveyApi.upload({ filename: file.name, data: base64 })
                            if (res?.success && res?.data?.url) {
                                submitRecord(field.id, res.data.url, true)
                            }
                        }
                        reader.readAsDataURL(file)
                    }}
                />
            )
            return (
                <div className="flex w-full flex-col">
                    {fieldLabel}
                    {render_value ? (
                        <div className="flex items-center gap-3">
                            {isImage ? (
                                <img
                                    src={render_value}
                                    alt="uploaded"
                                    className="h-20 w-20 rounded-md border object-cover"
                                />
                            ) : (
                                <FileImage className="text-muted-foreground size-8" />
                            )}
                            <label className="hover:bg-accent cursor-pointer rounded-md border px-3 py-1.5 text-sm transition-colors">
                                重新上传
                                {fileInput}
                            </label>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-7"
                                onClick={() => submitRecord(field.id, "", true)}
                            >
                                <X className="size-3" />
                            </Button>
                        </div>
                    ) : (
                        <label className="border-input hover:bg-accent flex cursor-pointer items-center gap-2 rounded-md border border-dashed px-4 py-3 text-sm transition-colors">
                            <Upload className="text-muted-foreground size-4" />
                            <span className="text-muted-foreground">{field.placeholder || "点击上传文件"}</span>
                            {fileInput}
                        </label>
                    )}
                    {errorBanner}
                </div>
            )
        }
    }

    return null
}
