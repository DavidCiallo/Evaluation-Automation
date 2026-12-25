export type LlmContentPart =
    | { type: "text"; text: string }
    | { type: "image_url"; image_url: { url: string; detail?: "low" | "high" | "auto" } };

export interface LlmMessage {
    role: "system" | "user" | "assistant";
    content: string | LlmContentPart[];
}

export function isLlmConfigured(): boolean {
    return !!(process.env.LLM_API_KEY && process.env.LLM_BASE_URL && process.env.LLM_MODEL);
}

export async function llmChat(messages: LlmMessage[], opts?: { temperature?: number; maxTokens?: number }): Promise<string> {
    const base = process.env.LLM_BASE_URL!;
    const key = process.env.LLM_API_KEY!;
    const model = process.env.LLM_MODEL!;
    const url = base.endsWith("/") ? `${base}chat/completions` : `${base}/chat/completions`;
    const body: Record<string, any> = {
        model,
        messages,
        temperature: opts?.temperature ?? 0.2,
    };
    // 兼容推理/思考模型（如 deepseek/gemini thinking）：过小的 max_tokens 会被思考过程耗尽导致 content 为空
    if (opts?.maxTokens) body.max_tokens = Math.max(opts.maxTokens, 1024);

    const res = await fetch(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`LLM HTTP ${res.status}: ${text.slice(0, 200)}`);
    }
    const data: any = await res.json();
    return data?.choices?.[0]?.message?.content || "";
}

export function extractJson(content: string): any | null {
    if (!content) return null;
    let txt = content.trim();
    const fence = txt.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) txt = fence[1].trim();
    const first = txt.indexOf("{");
    const last = txt.lastIndexOf("}");
    if (first === -1 || last === -1 || last <= first) return null;
    try {
        return JSON.parse(txt.slice(first, last + 1));
    } catch {
        return null;
    }
}
