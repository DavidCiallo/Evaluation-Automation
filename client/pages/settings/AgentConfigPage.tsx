import { useEffect, useRef, useState } from "react"
import { RotateCcw, Save } from "lucide-react"
import { toast } from "@/client/components/ui/sonner"

import {
    Card,
    CardHeader,
    CardTitle,
    CardDescription,
    CardContent,
} from "@/client/components/ui/card"
import { Button } from "@/client/components/ui/button"
import { Textarea } from "@/client/components/ui/textarea"
import { configApi } from "@/client/api/instance"
import { getAuth } from "@/client/methods/auth"

type PromptKey = "intent_prompt" | "summary_prompt"

export function AgentConfigPage() {
    const auth = getAuth()
    const [intentPrompt, setIntentPrompt] = useState("")
    const [summaryPrompt, setSummaryPrompt] = useState("")

    const draftVersion = useRef<Record<PromptKey, number>>({ intent_prompt: 0, summary_prompt: 0 })
    const savedVersion = useRef({ ...draftVersion.current })
    const loadRequest = useRef(0)

    const load = async () => {
        const request = ++loadRequest.current
        const res: any = await configApi.get({ auth })
        const b = res?.data
        if (request !== loadRequest.current || !b) return
        if (draftVersion.current.intent_prompt === savedVersion.current.intent_prompt) setIntentPrompt(b.intent_prompt)
        if (draftVersion.current.summary_prompt === savedVersion.current.summary_prompt) setSummaryPrompt(b.summary_prompt)
    }

    useEffect(() => {
        void load().catch(() => toast.error("提示词加载失败"))
        return () => { loadRequest.current++ }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const save = async (key: PromptKey, value: string, label: string) => {
        const version = draftVersion.current[key]
        try {
            const res = await configApi.update({ key, value, auth })
            if (res?.success === false) throw new Error(res.message || "保存失败")
            loadRequest.current++
            savedVersion.current[key] = version
            toast.success(`${label} 已保存`)
        } catch (e: any) {
            toast.error(`${label} 保存失败: ${e?.message || ""}`)
        }
    }

    const reset = async (key: PromptKey, label: string) => {
        const version = draftVersion.current[key]
        try {
            const res: any = await configApi.reset({ key, auth })
            if (res?.success === false) throw new Error(res.message || "恢复默认失败")
            loadRequest.current++
            const b = res?.data
            if (b && draftVersion.current[key] === version) {
                savedVersion.current[key] = version
                if (key === "intent_prompt") setIntentPrompt(b.intent_prompt)
                if (key === "summary_prompt") setSummaryPrompt(b.summary_prompt)
            }
            toast.success(`${label} 已恢复默认`)
        } catch (e: any) {
            toast.error(`${label} 重置失败: ${e?.message || ""}`)
        }
    }

    return (
        <div className="mx-auto max-w-4xl space-y-6">
            <Card>
                <CardHeader>
                    <CardTitle>AI 提示词 · 意图提取</CardTitle>
                    <CardDescription>影响 AI 自动建单的字段抽取质量</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                    <Textarea
                        rows={10}
                        value={intentPrompt}
                        onChange={(e) => { draftVersion.current.intent_prompt++; setIntentPrompt(e.target.value) }}
                        className="font-mono text-xs"
                    />
                    <div className="flex gap-2">
                        <Button size="sm" onClick={() => save("intent_prompt", intentPrompt, "意图 Prompt")}>
                            <Save className="mr-1 size-3" /> 保存
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => reset("intent_prompt", "意图 Prompt")}>
                            <RotateCcw className="mr-1 size-3" /> 恢复默认
                        </Button>
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>AI 提示词 · 会话小结</CardTitle>
                    <CardDescription>影响工作台"AI 总结"输出风格</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                    <Textarea
                        rows={6}
                        value={summaryPrompt}
                        onChange={(e) => { draftVersion.current.summary_prompt++; setSummaryPrompt(e.target.value) }}
                        className="font-mono text-xs"
                    />
                    <div className="flex gap-2">
                        <Button size="sm" onClick={() => save("summary_prompt", summaryPrompt, "小结 Prompt")}>
                            <Save className="mr-1 size-3" /> 保存
                        </Button>
                        <Button size="sm" variant="outline" onClick={() => reset("summary_prompt", "小结 Prompt")}>
                            <RotateCcw className="mr-1 size-3" /> 恢复默认
                        </Button>
                    </div>
                </CardContent>
            </Card>
        </div>
    )
}
