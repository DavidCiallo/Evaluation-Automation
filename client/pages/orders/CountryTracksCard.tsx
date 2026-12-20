import { useEffect, useState } from "react"
import { ArrowRightLeft, CheckCircle2, Archive, Plus, Sparkles, Lock } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/client/components/ui/card"
import { Button } from "@/client/components/ui/button"
import { Badge } from "@/client/components/ui/badge"
import { Input } from "@/client/components/ui/input"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/client/components/ui/dialog"
import { CountryFlag } from "@/client/components/CountryFlag"
import { orderApi, accountPoolApi } from "@/client/api/instance"
import type { OrderDTO } from "../../../shared/modules/order/order.entity"
import type { PoolAccountDTO } from "../../../shared/modules/account-pool/account-pool.entity"
import {
    STANDARD_PLUGIN_ID,
    type CountryTrack,
    type StandardPluginData,
} from "../../../shared/modules/order/plugins/standard.manifest"

interface CountryPreset {
    country: string
    flag: string
    visa_type: string
    platforms: string[]
    platformText: string
}

const COUNTRY_PRESETS: CountryPreset[] = [
    { country: "法国", flag: "🇫🇷", visa_type: "fr", platforms: ["fv", "tls"], platformText: "FV + TLS" },
    { country: "西班牙", flag: "🇪🇸", visa_type: "es", platforms: ["bls"], platformText: "BLS" },
    { country: "冰岛", flag: "🇮🇸", visa_type: "schengen", platforms: ["vfs"], platformText: "VFS" },
    { country: "意大利", flag: "🇮🇹", visa_type: "schengen", platforms: ["vfs"], platformText: "VFS" },
    { country: "德国", flag: "🇩🇪", visa_type: "schengen", platforms: ["tls"], platformText: "TLS" },
    { country: "瑞士", flag: "🇨🇭", visa_type: "schengen", platforms: ["tls"], platformText: "TLS" },
    { country: "荷兰", flag: "🇳🇱", visa_type: "schengen", platforms: ["vfs"], platformText: "VFS" },
    { country: "希腊", flag: "🇬🇷", visa_type: "schengen", platforms: ["vfs"], platformText: "VFS" },
    { country: "挪威", flag: "🇳🇴", visa_type: "schengen", platforms: ["vfs"], platformText: "VFS" },
    { country: "葡萄牙", flag: "🇵🇹", visa_type: "schengen", platforms: ["vfs"], platformText: "VFS" },
]

function flagOf(country: string): string {
    const hit = COUNTRY_PRESETS.find((p) => country.includes(p.country))
    if (hit) return hit.flag
    if (/英|UK/i.test(country)) return "🇬🇧"
    if (/日/i.test(country)) return "🇯🇵"
    if (/美/i.test(country)) return "🇺🇸"
    return "🇪🇺"
}

function deriveTracks(order: OrderDTO): CountryTrack[] {
    const std = (order.data?.[STANDARD_PLUGIN_ID] || {}) as StandardPluginData
    if (Array.isArray(std.country_tracks) && std.country_tracks.length > 0) {
        return std.country_tracks
    }
    const customers = std.draft?.customers || std.confirmed?.customers || []
    const dest = customers[0]?.destination || (order.visa_type === "fr" ? "法国" : order.visa_type === "es" ? "西班牙" : "")
    if (!dest) return []
    const preset = COUNTRY_PRESETS.find((p) => dest.includes(p.country))
    return [
        {
            id: "virtual-primary",
            country: dest,
            visa_type: order.visa_type || preset?.visa_type || "schengen",
            platforms: preset?.platforms || (order.visa_type === "fr" ? ["fv", "tls"] : order.visa_type === "es" ? ["bls"] : ["vfs"]),
            status: "primary",
            created_time: order.create_time || Date.now(),
        },
    ]
}

export function CountryTracksCard({
    order,
    auth,
    reload,
    refreshKey,
}: {
    order: OrderDTO
    auth: string
    reload: () => Promise<void> | void
    refreshKey?: number
}) {
    const [accounts, setAccounts] = useState<PoolAccountDTO[]>([])
    const [modalOpen, setModalOpen] = useState(false)
    const [mode, setMode] = useState<"parallel" | "switch">("parallel")
    const [selectedCountry, setSelectedCountry] = useState("西班牙")
    const [note, setNote] = useState("")
    const [revokeConf, setRevokeConf] = useState(false)
    const [submitting, setSubmitting] = useState(false)
    const [committing, setCommitting] = useState("")
    const [showArchived, setShowArchived] = useState(false)

    const tracks = deriveTracks(order)
    const activeTracks = tracks.filter((t) => t.status !== "archived")
    const archivedTracks = tracks.filter((t) => t.status === "archived")
    const isParallel = activeTracks.length > 1

    const loadAccounts = async () => {
        try {
            const res: any = await accountPoolApi.list({ order_id: order.id, auth })
            setAccounts((res?.data?.list as PoolAccountDTO[]) || [])
        } catch {
            // ignore
        }
    }

    useEffect(() => {
        loadAccounts()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [order.id, order.version, refreshKey])

    const accountsForTrack = (track: CountryTrack) => {
        const active = accounts.filter((a) => !a.archived)
        return active.filter((a) => {
            const d = (a.destination || "").trim()
            if (d) return d === track.country
            // 历史旧账号未写 destination 时按平台推断
            if (track.country === "法国") return a.platforms.some((p) => p === "fv" || p === "tls")
            if (track.country === "西班牙") return a.platforms.some((p) => p === "bls" || p === "es")
            return false
        })
    }

    const trackLiveStatus = (track: CountryTrack) => {
        if (track.status === "archived") return { label: "已归档", tone: "muted" as const, detail: track.note || "备选/转签前留档" }
        const list = accountsForTrack(track)
        const booked = list.find((a) => String(a.actual_place || "").trim())
        if (booked) {
            return {
                label: track.status === "committed" ? "已锁定递签" : "已出号 · 可锁定",
                tone: "green" as const,
                detail: `已约：${booked.actual_place}`,
            }
        }
        if (track.status === "committed") {
            return { label: "已锁定递签", tone: "green" as const, detail: "预约未录入，可在「预约位置」补录。" }
        }
        if (list.length === 0) {
            return { label: "待分配账号", tone: "slate" as const, detail: "点击下方账号池分配邮箱" }
        }
        const registered = list.every((a) => a.email && a.has_password && a.outputs_ready)
        if (registered) {
            return {
                label: track.status === "parallel" ? "并行刷位中" : "排号/刷位中",
                tone: "amber" as const,
                detail: `${list.length} 个账号已就绪，等待出号`,
            }
        }
        return {
            label: "待注册填表",
            tone: "blue" as const,
            detail: `${list.length} 个账号待补全邮箱/注册信息`,
        }
    }

    const openModal = (m: "parallel" | "switch") => {
        setMode(m)
        const used = new Set(activeTracks.map((t) => t.country))
        const firstAvail = COUNTRY_PRESETS.find((p) => !used.has(p.country))?.country || "西班牙"
        setSelectedCountry(firstAvail)
        setNote("")
        setRevokeConf(false)
        setModalOpen(true)
    }

    const submitModal = async () => {
        const preset = COUNTRY_PRESETS.find((p) => p.country === selectedCountry)
        setSubmitting(true)
        try {
            const action = mode === "parallel" ? "add-parallel-country" : "switch-country"
            const res: any = await orderApi.pluginAction({
                id: order.id,
                plugin_id: STANDARD_PLUGIN_ID,
                action,
                payload: {
                    country: selectedCountry,
                    visa_type: preset?.visa_type,
                    platforms: preset?.platforms,
                    note: note.trim(),
                    revoke_confirmation: mode === "switch" ? revokeConf : false,
                    create_account: true,
                },
                auth,
            })
            if (res?.success === false) {
                toast.error(res?.message || "操作失败")
                return
            }
            toast.success(
                mode === "parallel"
                    ? `已加入 ${selectedCountry} 并行刷位（原国家继续排号）`
                    : `已转签至 ${selectedCountry}（旧国账号已归档，通用表单已复用）`,
            )
            setModalOpen(false)
            await reload()
            await loadAccounts()
        } catch (e: any) {
            toast.error(e?.message || "操作失败")
        } finally {
            setSubmitting(false)
        }
    }

    const commitCountry = async (track: CountryTrack) => {
        const { country } = track
        const booked = accountsForTrack(track).some((account) => account.actual_place?.trim())
        const confirmText = booked ? "" : "预约尚未录入，锁定后可在「预约位置」补录。"
        if (!window.confirm(`锁定 ${country} 后，其余并行路线及账号将归档。${confirmText}确定继续？`)) return
        setCommitting(track.id)
        try {
            const res: any = await orderApi.pluginAction({
                id: order.id,
                plugin_id: STANDARD_PLUGIN_ID,
                action: "commit-country",
                payload: { country, track_id: track.id },
                auth,
            })
            if (res?.success === false) {
                toast.error(res?.message || "锁定失败")
                return
            }
            toast.success(`已锁定 ${country} 为最终递签国，其余备选路线已自动归档`)
            await reload()
            await loadAccounts()
        } catch (e: any) {
            toast.error(e?.message || "锁定失败")
        } finally {
            setCommitting("")
        }
    }

    return (
        <>
            <Card className={isParallel ? "border-amber-300/80 bg-amber-50/20" : ""}>
                <CardHeader className="pb-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                            <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                                <Sparkles className="size-4 text-amber-600" />
                                申请国家轨道
                                {isParallel && (
                                    <Badge className="bg-amber-100 text-amber-800 hover:bg-amber-100">
                                        多国并行竞速中 · 任一国出号即推进
                                    </Badge>
                                )}
                            </CardTitle>
                            <CardDescription className="mt-0.5 text-xs">
                                通用表单与客户档案全局共享；支持保留原国排号并加入第二国同时刷位，或直接彻底转签
                            </CardDescription>
                        </div>
                        {!order.cancelled_at && (
                            <div className="flex flex-wrap items-center gap-2">
                                <Button variant="outline" size="sm" onClick={() => openModal("parallel")}>
                                    <Plus className="mr-1 size-3.5" />
                                    并行加刷国家
                                </Button>
                                <Button variant="outline" size="sm" onClick={() => openModal("switch")}>
                                    <ArrowRightLeft className="mr-1 size-3.5" />
                                    彻底转签
                                </Button>
                            </div>
                        )}
                    </div>
                </CardHeader>
                <CardContent className="space-y-3">
                    {activeTracks.length === 0 ? (
                        <p className="text-muted-foreground text-xs">暂未识别目标国家，可点击右上角「并行加刷国家」或编辑订单信息。</p>
                    ) : (
                        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                            {activeTracks.map((t) => {
                                const st = trackLiveStatus(t)
                                const toneCls =
                                    st.tone === "green"
                                        ? "border-emerald-300 bg-emerald-50/50"
                                        : st.tone === "amber"
                                          ? "border-amber-300/80 bg-white"
                                          : st.tone === "blue"
                                            ? "border-sky-200 bg-white"
                                            : "border-border bg-white"
                                const pillCls =
                                    st.tone === "green"
                                        ? "bg-emerald-100 text-emerald-800"
                                        : st.tone === "amber"
                                          ? "bg-amber-100 text-amber-800"
                                          : st.tone === "blue"
                                            ? "bg-sky-100 text-sky-800"
                                            : "bg-muted text-muted-foreground"
                                return (
                                    <div key={t.id} className={`rounded-xl border p-3.5 transition ${toneCls}`}>
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex items-center gap-2.5">
                                                <CountryFlag place={t.country} size="lg" />
                                                <div>
                                                    <div className="flex items-center gap-1.5">
                                                        <span className="text-sm font-semibold">{t.country}</span>
                                                        <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                                            {(t.platforms || []).map((p) => p.toUpperCase()).join(" + ")}
                                                        </span>
                                                    </div>
                                                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                                                        {t.status === "committed"
                                                            ? "最终递签国"
                                                            : t.status === "parallel"
                                                              ? "备选 · 并行加刷"
                                                              : "首选国家"}
                                                    </div>
                                                </div>
                                            </div>
                                            <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${pillCls}`}>
                                                {st.label}
                                            </span>
                                        </div>

                                        <p className="mt-2.5 text-xs text-muted-foreground">{st.detail}</p>
                                        {t.note && <p className="mt-1 text-[11px] text-amber-700/90">备注：{t.note}</p>}

                                        {t.status !== "committed" && !order.cancelled_at && (
                                            <div className="mt-3 flex justify-end border-t pt-2.5">
                                                <Button
                                                    size="sm"
                                                    variant={st.tone === "green" ? "default" : "outline"}
                                                    className="h-7 text-xs"
                                                    disabled={Boolean(committing)}
                                                    onClick={() => commitCountry(t)}
                                                >
                                                    <Lock className="mr-1 size-3" />
                                                    {committing === t.id ? "锁定中…" : `锁定 ${t.country} 递签`}
                                                </Button>
                                            </div>
                                        )}
                                    </div>
                                )
                            })}
                        </div>
                    )}

                    {archivedTracks.length > 0 && (
                        <div className="border-t pt-2">
                            <button
                                type="button"
                                className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => setShowArchived((v) => !v)}
                            >
                                <Archive className="size-3.5" />
                                {showArchived ? "收起" : "查看"}历史/备选归档路线（{archivedTracks.length}）
                            </button>
                            {showArchived && (
                                <div className="mt-2 flex flex-wrap gap-2">
                                    {archivedTracks.map((t) => (
                                        <div
                                            key={t.id}
                                            className="flex items-center gap-1.5 rounded-lg border border-dashed bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground"
                                        >
                                            <CountryFlag place={t.country} size="xs" />
                                            <span className="font-medium">{t.country}</span>
                                            <span>({(t.platforms || []).map((p) => p.toUpperCase()).join("+")})</span>
                                            {t.note && <span>· {t.note}</span>}
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </CardContent>
            </Card>

            <Dialog open={modalOpen} onOpenChange={setModalOpen}>
                <DialogContent className="sm:max-w-xl">
                    <DialogHeader>
                        <DialogTitle>{mode === "parallel" ? "并行加刷国家（保留原国继续排号）" : "彻底转签换国（归档原国路线）"}</DialogTitle>
                        <DialogDescription>
                            {mode === "parallel"
                                ? "不关闭原国家排号，同时新增一个目标国平台账号并行刷位；任一国出号后主进度自动推进，并可一键锁定最终递签国。"
                                : "把原国家账号归档留痕（不再参与阶段校验），切换主签证类型与目的地，自动复用现有 95% 通用申根表单并覆盖申请国家字段。"}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-4 py-2">
                        <div className="flex gap-2 rounded-lg bg-muted p-1">
                            <button
                                type="button"
                                onClick={() => setMode("parallel")}
                                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                                    mode === "parallel" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground"
                                }`}
                            >
                                并行加刷（两边同刷）
                            </button>
                            <button
                                type="button"
                                onClick={() => setMode("switch")}
                                className={`flex-1 rounded-md px-3 py-1.5 text-xs font-medium transition ${
                                    mode === "switch" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground"
                                }`}
                            >
                                彻底转签（放弃原国）
                            </button>
                        </div>

                        <div>
                            <p className="mb-2 text-xs font-medium text-muted-foreground">选择目标国家</p>
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                                {COUNTRY_PRESETS.map((p) => {
                                    const active = selectedCountry === p.country
                                    const alreadyIn = mode === "parallel" && activeTracks.some((t) => t.country === p.country)
                                    return (
                                        <button
                                            key={p.country}
                                            type="button"
                                            disabled={alreadyIn}
                                            onClick={() => setSelectedCountry(p.country)}
                                            className={`flex items-center gap-2 rounded-lg border p-2.5 text-left transition ${
                                                alreadyIn
                                                    ? "cursor-not-allowed opacity-45"
                                                    : active
                                                      ? "border-primary bg-primary/5 ring-2 ring-primary/15"
                                                      : "hover:border-primary/40"
                                            }`}
                                        >
                                            <CountryFlag place={p.country} size="md" />
                                            <div className="min-w-0">
                                                <div className="text-xs font-semibold">{p.country}</div>
                                                <div className="text-[10px] text-muted-foreground">
                                                    {alreadyIn ? "已在刷位中" : p.platformText}
                                                </div>
                                            </div>
                                            {active && <CheckCircle2 className="ml-auto size-4 shrink-0 text-primary" />}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>

                        <div>
                            <p className="mb-1.5 text-xs font-medium text-muted-foreground">原因 / 备注（可选，写入订单时间线）</p>
                            <Input
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder={mode === "parallel" ? "例如：法签伦敦排号较久，并行加刷西班牙 BLS" : "例如：客户决定放弃法签，改办西班牙"}
                            />
                        </div>

                        {mode === "switch" && (
                            <label className="flex items-center gap-2 rounded-lg border bg-muted/30 p-2.5 text-xs">
                                <input
                                    type="checkbox"
                                    checked={revokeConf}
                                    onChange={(e) => setRevokeConf(e.target.checked)}
                                />
                                <span>同时作废旧确认单（勾选后订单将要求重新签发新国家确认单；不勾选则保留现有确认状态）</span>
                            </label>
                        )}
                    </div>

                    <DialogFooter>
                        <Button variant="outline" onClick={() => setModalOpen(false)} disabled={submitting}>
                            取消
                        </Button>
                        <Button onClick={submitModal} disabled={submitting || !selectedCountry}>
                            {submitting
                                ? "处理中…"
                                : mode === "parallel"
                                  ? `确认加入 ${selectedCountry} 并行刷位`
                                  : `确认转签至 ${selectedCountry}`}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    )
}
