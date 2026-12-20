import { useCallback, useEffect, useState } from "react"
import { useNavigate, useSearchParams } from "react-router-dom"
import { AlertTriangle, CheckCircle2, Clock } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Button } from "@/client/components/ui/button"
import { Input } from "@/client/components/ui/input"
import { Label } from "@/client/components/ui/label"
import { Textarea } from "@/client/components/ui/textarea"
import { Badge } from "@/client/components/ui/badge"
import { Card, CardContent } from "@/client/components/ui/card"
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/client/components/ui/dialog"
import { contractApi } from "@/client/api/instance"
import type { ContractEntryView, ContractSignerEntity } from "../../../shared/modules/contract/contract.entity"

function fmtDeadline(ms: number): string {
    if (!ms) return ""
    return new Date(ms).toLocaleString("zh-CN", { hour12: false })
}

export function SignPage() {
    const navigate = useNavigate()
    const [params] = useSearchParams()
    const id = params.get("id") || ""

    const [entry, setEntry] = useState<ContractEntryView | null>(null)
    const [loading, setLoading] = useState(true)
    const [me, setMe] = useState<ContractSignerEntity | null>(null)
    const [choice, setChoice] = useState<"" | "ok" | "wrong">("")
    const [reason, setReason] = useState("")
    const [secret, setSecret] = useState("")
    const [submitting, setSubmitting] = useState(false)

    const load = useCallback(async () => {
        if (!id) {
            toast.error("链接无效或缺少参数")
            setLoading(false)
            return
        }
        setLoading(true)
        try {
            const res: any = await contractApi.entry({ id })
            if (!res?.success || !res?.data) {
                toast.error(res?.message || "确认单不存在或链接已失效")
                setEntry(null)
                return
            }
            const next = res.data as ContractEntryView
            setEntry(next)
            setMe((prev) => {
                if (!prev) return null
                return next.signers.find((s) => s.id === prev.id || s.name === prev.name) || null
            })
        } catch (e: any) {
            toast.error(e?.message || "加载确认单失败")
            setEntry(null)
        } finally {
            setLoading(false)
        }
    }, [id])

    useEffect(() => {
        load()
    }, [load])

    async function submit() {
        if (!entry || !me || !choice) return
        if (choice === "wrong" && !reason.trim()) {
            toast.error("提出异议时请填写具体需要修改的内容")
            return
        }
        if (me.signer_type === "internal" && !secret.trim()) {
            toast.error("内部员工签署请填写身份密钥")
            return
        }
        setSubmitting(true)
        try {
            const res: any = await contractApi.sign({
                id: entry.id,
                name: me.name,
                result: choice,
                reason: choice === "wrong" ? reason.trim() : "",
                secret: me.signer_type === "internal" ? secret.trim() : undefined,
            })
            if (!res?.success) {
                toast.error(res?.message || "提交失败")
                return
            }
            if (choice === "wrong") {
                toast.error("已提交异议，本确认单已作废，请联系顾问重新签发")
            } else {
                toast.success("确认成功，感谢您的配合！")
            }
            await load()
            setChoice("")
            setReason("")
            setSecret("")
        } catch (e: any) {
            toast.error(e?.message || "提交失败")
        } finally {
            setSubmitting(false)
        }
    }

    if (loading) {
        return <div className="text-muted-foreground flex min-h-screen items-center justify-center">加载中…</div>
    }

    if (!entry) {
        return (
            <div className="flex min-h-screen items-center justify-center px-4">
                <Card className="w-full max-w-md">
                    <CardContent className="text-muted-foreground py-10 text-center">
                        链接无效或确认单不存在
                    </CardContent>
                </Card>
            </div>
        )
    }

    if (entry.superseded) {
        return (
            <div className="flex min-h-screen items-center justify-center px-4">
                <Dialog open>
                    <DialogContent className="sm:max-w-md">
                        <DialogHeader>
                            <DialogTitle className="flex items-center gap-2">
                                <Clock className="size-5" />
                                该确认单已更新
                            </DialogTitle>
                            <DialogDescription>
                                此链接为旧版本，已签发了最新的确认单：
                                {entry.latest_title && (
                                    <span className="text-foreground mt-2 block font-medium">「{entry.latest_title}」</span>
                                )}
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter>
                            <Button
                                className="w-full"
                                onClick={() => navigate(`/sign?id=${entry.latest_id}`, { replace: true })}
                            >
                                前往最新确认单
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        )
    }

    if (entry.expired) {
        return (
            <div className="flex min-h-screen items-center justify-center px-4">
                <Card className="w-full max-w-md">
                    <CardContent className="flex flex-col items-center gap-3 py-10 text-center">
                        <Clock className="text-muted-foreground size-8" />
                        <div className="font-medium">该确认单已超过截止时间</div>
                        <p className="text-muted-foreground text-sm">请联系您的签证顾问重新签发确认单。</p>
                    </CardContent>
                </Card>
            </div>
        )
    }

    const signed = me !== null && me.result !== ""
    const voided = entry.status === "voided"
    const confirmed = entry.status === "confirmed"
    const deadlinePassed = entry.deadline > 0 && Date.now() > entry.deadline

    if (!me) {
        return (
            <div className="mx-auto w-full max-w-2xl px-4 py-10">
                <div className="text-muted-foreground text-sm">{entry.title}</div>
                <Dialog open>
                    <DialogContent className="sm:max-w-lg">
                        <DialogHeader>
                            <DialogTitle>请选择您的身份</DialogTitle>
                            <DialogDescription>选择您的姓名后，即可核对确认单内容并提交确认。</DialogDescription>
                        </DialogHeader>
                        <div className="space-y-4">
                            {(
                                [
                                    { type: "external" as const, label: "客户 / 申请人" },
                                    { type: "internal" as const, label: "内部员工" },
                                ] as const
                            ).map(({ type, label }) => {
                                const group = entry.signers.filter((s) => s.signer_type === type)
                                if (group.length === 0) return null
                                return (
                                    <div className="space-y-2" key={type}>
                                        <div className="text-muted-foreground text-sm">{label}</div>
                                        <div className="grid gap-2 sm:grid-cols-2">
                                            {group.map((s) => (
                                                <button
                                                    key={s.id}
                                                    type="button"
                                                    onClick={() => {
                                                        setMe(s)
                                                        setSecret("")
                                                        setChoice("")
                                                        setReason("")
                                                    }}
                                                    className="hover:border-primary hover:bg-accent flex items-center justify-between rounded-md border px-3 py-2 text-left text-sm transition-colors"
                                                >
                                                    <span className="font-medium">{s.name}</span>
                                                    {s.result === "ok" && (
                                                        <Badge variant="outline" className="text-emerald-600">
                                                            已签
                                                        </Badge>
                                                    )}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                        <DialogFooter>
                            <p className="text-muted-foreground text-xs">如名单中没有您的姓名，请联系您的签证顾问。</p>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        )
    }

    return (
        <div className="mx-auto w-full max-w-2xl px-4 py-10">
            <h1 className="text-2xl font-semibold tracking-tight">{entry.title}</h1>

            <div className="mt-2 flex flex-wrap items-center gap-2">
                {voided && (
                    <Badge variant="destructive" className="gap-1">
                        <AlertTriangle className="size-3" />
                        已作废（有异议）
                    </Badge>
                )}
                {confirmed && (
                    <Badge variant="default" className="gap-1">
                        <CheckCircle2 className="size-3" />
                        已确认生效
                    </Badge>
                )}
                {entry.deadline > 0 && (
                    <span className={deadlinePassed ? "text-destructive text-sm" : "text-muted-foreground text-sm"}>
                        {deadlinePassed ? "已截止" : "截止时间"}：{fmtDeadline(entry.deadline)}
                    </span>
                )}
            </div>

            {voided && entry.void_reason && (
                <Card className="border-destructive/30 bg-destructive/10 mt-4">
                    <CardContent className="py-4">
                        <div className="text-destructive text-sm font-medium">异议说明</div>
                        <p className="mt-1 text-sm whitespace-pre-wrap">{entry.void_reason}</p>
                    </CardContent>
                </Card>
            )}

            <Card className="mt-4">
                <CardContent className="py-5">
                    <p className="text-sm leading-relaxed whitespace-pre-wrap">{entry.content}</p>
                </CardContent>
            </Card>

            <div className="mt-6 space-y-4">
                {signed ? (
                    <Card>
                        <CardContent className="flex flex-col items-center gap-2 py-8">
                            <CheckCircle2 className="size-8 text-emerald-500" />
                            <div className="font-medium">您已完成确认</div>
                            <div className="text-muted-foreground text-sm">感谢核对，您的顾问将为您推进后续办签流程。</div>
                            <div className="mt-2">
                                <Badge variant={me.result === "wrong" ? "destructive" : "default"}>
                                    {me.result === "wrong" ? "信息有误" : "信息无误"}
                                </Badge>
                            </div>
                            {me.reason && (
                                <p className="text-muted-foreground mt-2 max-w-md text-center text-sm whitespace-pre-wrap">
                                    {me.reason}
                                </p>
                            )}
                        </CardContent>
                    </Card>
                ) : voided || confirmed || deadlinePassed ? (
                    <Card>
                        <CardContent className="text-muted-foreground py-8 text-center">
                            {voided ? "该确认单已作废" : confirmed ? "该确认单已确认生效" : "该确认单已过截止时间"}
                        </CardContent>
                    </Card>
                ) : (
                    <div className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                            <span>
                                当前签署人：<span className="font-medium">{me.name}</span>
                                <span className="text-muted-foreground ml-2 text-xs">
                                    {me.signer_type === "internal" ? "内部员工" : "客户"}
                                </span>
                            </span>
                            {entry.signers.length > 1 && (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => {
                                        setMe(null)
                                        setSecret("")
                                        setChoice("")
                                        setReason("")
                                    }}
                                >
                                    切换身份
                                </Button>
                            )}
                        </div>

                        {me.signer_type === "internal" && (
                            <div className="space-y-2">
                                <Label htmlFor="secret">员工身份密钥</Label>
                                <Input
                                    id="secret"
                                    type="password"
                                    placeholder="请输入您的专属密钥"
                                    value={secret}
                                    onChange={(e) => setSecret(e.target.value)}
                                />
                            </div>
                        )}

                        <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
                            <Button
                                variant={choice === "ok" ? "default" : "outline"}
                                className="flex-1"
                                onClick={() => setChoice("ok")}
                            >
                                确认信息无误
                            </Button>
                            <Button
                                variant={choice === "wrong" ? "destructive" : "outline"}
                                className="flex-1"
                                onClick={() => setChoice("wrong")}
                            >
                                信息有误，需修改
                            </Button>
                        </div>

                        {choice === "wrong" && (
                            <div className="space-y-2">
                                <Label htmlFor="reason">请说明需要修改的地方</Label>
                                <Textarea
                                    id="reason"
                                    rows={4}
                                    placeholder="例如：护照号写错了，应为 E12345678…"
                                    value={reason}
                                    onChange={(e) => setReason(e.target.value)}
                                />
                            </div>
                        )}

                        {choice !== "" && (
                            <Button className="w-full" disabled={submitting} onClick={submit}>
                                {submitting ? "提交中…" : "提交确认"}
                            </Button>
                        )}
                    </div>
                )}
            </div>
        </div>
    )
}
