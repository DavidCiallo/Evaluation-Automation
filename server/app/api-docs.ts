import type { RouteMount } from "../lib/mount";
import { PUBLIC_PATHS } from "../lib/mount";

export interface ApiRouteInfo {
    module: string;
    action: string;
    path: string;
    isPublic: boolean;
}

export interface PluginActionInfo {
    plugin: string;
    action: string;
    stage: string | null;
}

const MODULE_LABELS: Record<string, string> = {
    auth: "认证（Auth）",
    account: "客服账号（Account）",
    "account-pool": "办签账号池与签证进度（Account Pool）",
    automation: "事件总线与自动化引擎（Automation）",
    backup: "数据备份（Backup）",
    case: "会话工单（Case）",
    chat: "企微/企小码会话（Chat）",
    config: "系统配置（Config）",
    confirmation: "3 天电子确认单（Confirmation）",
    contract: "确认单公开签署（Contract）",
    conversation: "对话记录（Conversation）",
    customer: "客户档案（Customer）",
    email: "邮件中心与 Namail（Email）",
    exemption: "免责/豁免项（Exemption）",
    file: "文件上传（File）",
    form: "表单提取与校验（Form）",
    integration: "外围系统集成配置（Integration）",
    intent: "AI 意图识别（Intent）",
    job: "自动化定时/评估任务（Job）",
    material: "材料模板（Material）",
    metric: "运营指标统计（Metric）",
    order: "客户进程 / 订单（Order）",
    "robot-task": "自动填表机器人任务（Robot Task）",
    survey: "内置表单与麦客同步（Survey / Mike）",
    sync: "会话同步状态（Sync）",
    workbench: "客服工作台（Workbench）",
};

const EXTRA_ROUTES: Array<{ method: string; path: string; auth: string; desc: string }> = [
    { method: "GET", path: "/docs", auth: "公开（免鉴权）", desc: "在线交互式接口文档（HTML）" },
    { method: "GET", path: "/api/docs", auth: "公开（免鉴权）", desc: "在线交互式接口文档（HTML 别名）" },
    { method: "GET", path: "/api/docs.md", auth: "公开（免鉴权）", desc: "Markdown 格式接口文档" },
    { method: "GET", path: "/api/docs.json", auth: "公开（免鉴权）", desc: "机器可读 JSON 接口清单" },
    { method: "GET", path: "/api/media/:filename", auth: "公开（免鉴权）", desc: "访问已上传的媒体/PDF/ZIP 附件（支持 ?download=1&name=...）" },
    { method: "POST", path: "/api/file/upload", auth: "需 auth", desc: "Multipart 文件上传" },
    { method: "POST", path: "/api/order/upload-material-file", auth: "需 auth", desc: "订单材料 Multipart 文件上传" },
    { method: "WS", path: "/ws", auth: "可选", desc: "WebSocket 服务端实时推送" },
];

/** 接口表直接从挂载表生成，新增路由不用再改文档 */
export function collectApiRoutes(mounts: RouteMount[]): ApiRouteInfo[] {
    const out: ApiRouteInfo[] = [];
    for (const mount of mounts) {
        const routes = mount.routes as Record<string, any>;
        for (const [action, val] of Object.entries(routes)) {
            if (action === "base" || action === "prefix") continue;
            const routePath = val?.path;
            if (typeof routePath !== "string") continue;
            const fullPath = `${routes.base}${routes.prefix}${routePath}`;
            out.push({
                module: String(routes.prefix || "").replace(/^\//, ""),
                action,
                path: fullPath,
                isPublic: PUBLIC_PATHS.has(fullPath),
            });
        }
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** 订单插件的动作不是独立路由，都走 /api/order/plugin-action */
export async function collectPluginActions(): Promise<PluginActionInfo[]> {
    try {
        const { getEnabledOrderPlugins } = await import("../modules/order/plugin-registry");
        const { ensurePluginsRegistered } = await import("../modules/order/plugins/index");
        await ensurePluginsRegistered();
        const out: PluginActionInfo[] = [];
        for (const plugin of getEnabledOrderPlugins() as any[]) {
            const gates = plugin.actionGates || {};
            for (const action of Object.keys(plugin.actions || {})) {
                out.push({ plugin: plugin.manifest.id, action, stage: gates[action]?.at ?? null });
            }
        }
        return out.sort((a, b) => a.action.localeCompare(b.action));
    } catch {
        return [];
    }
}

const ESC = (s: string) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function apiDocsJson(routes: ApiRouteInfo[], pluginActions: PluginActionInfo[]): string {
    return JSON.stringify(
        {
            base_url: "/api",
            docs_urls: {
                html: "/docs",
                markdown: "/api/docs.md",
                json: "/api/docs.json",
            },
            auth: {
                header: ["token: <token>", "x-api-key: <token>", "Authorization: Bearer <token>"],
                body_field: "auth",
                public_paths: [...PUBLIC_PATHS, "/docs", "/api/docs", "/api/docs.md", "/api/docs.json"],
            },
            envelope: {
                success: { success: true, data: "<任意>" },
                error: { success: false, message: "<错误原因>", data: null },
                http_status: { ok: 200, handler_error: 400, unauthorized: 401 },
            },
            stages: [
                "order_info",
                "form_collection",
                "info_confirmation",
                "account_allocation",
                "registration",
                "appointment",
                "materials",
                "visa_status",
                "completion",
            ],
            extra_routes: EXTRA_ROUTES,
            routes,
            plugin_actions: pluginActions,
        },
        null,
        2,
    );
}

export function renderApiDocsMarkdown(routes: ApiRouteInfo[], pluginActions: PluginActionInfo[]): string {
    const byModule = new Map<string, ApiRouteInfo[]>();
    for (const r of routes) {
        const list = byModule.get(r.module) || [];
        list.push(r);
        byModule.set(r.module, list);
    }

    const lines: string[] = [
        "# Evaluation-Automation API 接口文档",
        "",
        "签证业务自动化中枢对外 HTTP/JSON 接口清单。本文档与服务端路由挂载表保持同步。",
        "",
        "> **免鉴权在线访问地址**：",
        "> - HTML 交互版：`GET /docs` 或 `GET /api/docs`",
        "> - Markdown 原文：`GET /api/docs.md`",
        "> - JSON 机器可读：`GET /api/docs.json`",
        "",
        "---",
        "",
        "## 1. 认证方式",
        "",
        "除标记为 **公开** 的接口外，请求需携带登录 Token（以下四种方式任选其一）：",
        "",
        "```http",
        "token: <token>",
        "x-api-key: <token>",
        "Authorization: Bearer <token>",
        "```",
        "",
        "或放入 JSON Body 中：`{ \"auth\": \"<token>\" }`。",
        "",
        "登录获取 Token：",
        "",
        "```bash",
        "curl -X POST https://your-host/api/auth/login \\",
        "  -H \"Content-Type: application/json\" \\",
        "  -d '{\"identify\":{\"email\":\"you@example.com\",\"password\":\"***\"}}'",
        "```",
        "",
        "---",
        "",
        "## 2. 请求与响应约定",
        "",
        "- 业务接口统一使用 `POST` + JSON Body（URL query 参数也会合并进请求对象）。",
        "- 文件上传走单独的 `multipart/form-data` 接口。",
        "- 响应统一包装结构：",
        "",
        "```json",
        "{ \"success\": true,  \"data\": {} }",
        "{ \"success\": false, \"message\": \"中文错误原因\", \"data\": null }",
        "```",
        "",
        "| HTTP 状态码 | 含义 |",
        "|---|---|",
        "| `200` | 请求已处理（需同时判断 `success` 字段） |",
        "| `400` | 参数校验失败或业务逻辑抛错，`message` 为具体原因 |",
        "| `401` | Token 缺失或已过期 |",
        "",
        "### 订单 9 阶段枚举（`OrderStageId`）",
        "",
        "`order_info` · `form_collection` · `info_confirmation` · `account_allocation` · `registration` · `appointment` · `materials` · `visa_status` · `completion`",
        "",
        "---",
        "",
        "## 3. 常用调用示例",
        "",
        "```bash",
        "# 1) 客户进程列表（按阶段筛选）",
        "curl -X POST https://your-host/api/order/list -H \"token: $TOKEN\" \\",
        "  -H \"Content-Type: application/json\" \\",
        "  -d '{\"page\":1,\"status\":\"active\",\"stages\":[\"materials\"],\"with_stages\":true}'",
        "",
        "# 2) 批量自动化动作（绑表 / 分号 / 初始化材料 / 同步签证邮件 / 打包）",
        "curl -X POST https://your-host/api/order/batch-action -H \"token: $TOKEN\" \\",
        "  -H \"Content-Type: application/json\" \\",
        "  -d '{\"order_ids\":[\"ZGE6YP\"],\"action\":\"auto_init_materials\"}'",
        "",
        "# 3) 智能下一步建议（可选 with_ai: true 生成企微催办话术）",
        "curl -X POST https://your-host/api/order/next-actions -H \"token: $TOKEN\" \\",
        "  -H \"Content-Type: application/json\" \\",
        "  -d '{\"order_id\":\"ZGE6YP\",\"with_ai\":false}'",
        "",
        "# 4) 运营态势总览（SLA 预警 / 瓶颈分布 / 24h 自动化健康度）",
        "curl -X POST https://your-host/api/automation/ops-digest -H \"token: $TOKEN\" \\",
        "  -H \"Content-Type: application/json\" -d '{}'",
        "```",
        "",
        "---",
        "",
        "## 4. 文档、媒体与上传接口",
        "",
        "| 方法 | 路径 | 鉴权 | 说明 |",
        "|---|---|---|---|",
        ...EXTRA_ROUTES.map((r) => `| \`${r.method}\` | \`${r.path}\` | ${r.auth} | ${r.desc} |`),
        "",
        "---",
        "",
        `## 5. 业务接口清单（共 ${routes.length} 个）`,
        "",
    ];

    for (const [mod, list] of byModule.entries()) {
        lines.push(`### ${MODULE_LABELS[mod] || mod}（\`/api/${mod}\`）`);
        lines.push("");
        lines.push("| 方法 | 路径 | Action | 鉴权 |");
        lines.push("|---|---|---|---|");
        for (const r of list) {
            lines.push(`| \`POST\` | \`${r.path}\` | \`${r.action}\` | ${r.isPublic ? "**公开**" : "需 auth"} |`);
        }
        lines.push("");
    }

    if (pluginActions.length > 0) {
        lines.push("---");
        lines.push("");
        lines.push(`## 6. 订单插件动作（共 ${pluginActions.length} 个）`);
        lines.push("");
        lines.push("订单阶段内的具体业务动作统一通过 `POST /api/order/plugin-action` 调用：");
        lines.push("");
        lines.push("```json");
        lines.push("{ \"id\": \"<订单id>\", \"plugin_id\": \"standard\", \"action\": \"<动作名>\", \"payload\": {}, \"auth\": \"<token>\" }");
        lines.push("```");
        lines.push("");
        lines.push("| 动作（`action`） | 插件 | 所属阶段（准入校验） |");
        lines.push("|---|---|---|");
        for (const a of pluginActions) {
            lines.push(`| \`${a.action}\` | \`${a.plugin}\` | ${a.stage ? `\`${a.stage}\`` : "—"} |`);
        }
        lines.push("");
    }

    return lines.join("\n");
}

export function renderApiDocs(routes: ApiRouteInfo[], pluginActions: PluginActionInfo[]): string {
    const byModule = new Map<string, ApiRouteInfo[]>();
    for (const r of routes) {
        const list = byModule.get(r.module) || [];
        list.push(r);
        byModule.set(r.module, list);
    }

    const extraRows = EXTRA_ROUTES.map(
        (r) =>
            `<tr><td><code>${ESC(r.method)}</code></td><td><code>${ESC(r.path)}</code></td>` +
            `<td>${r.auth.includes("公开") ? `<span class="pub">${ESC(r.auth)}</span>` : ESC(r.auth)}</td>` +
            `<td>${ESC(r.desc)}</td></tr>`,
    ).join("");

    const routeRows = [...byModule.entries()]
        .map(
            ([module, list]) =>
                `<tr class="group-row" data-mod="${ESC(module)}"><th colspan="4">${ESC(MODULE_LABELS[module] || module)} <span class="muted">(${list.length})</span></th></tr>` +
                list
                    .map(
                        (r) =>
                            `<tr class="api-row" data-q="${ESC(`${r.module} ${r.action} ${r.path}`).toLowerCase()}"><td><code>POST</code></td><td><code>${ESC(r.path)}</code></td>` +
                            `<td><code>${ESC(r.action)}</code></td>` +
                            `<td>${r.isPublic ? '<span class="pub">公开</span>' : "需 auth"}</td></tr>`,
                    )
                    .join(""),
        )
        .join("");

    const pluginRows = pluginActions
        .map(
            (a) =>
                `<tr class="api-row" data-q="${ESC(`${a.plugin} ${a.action} ${a.stage || ""}`).toLowerCase()}"><td><code>${ESC(a.action)}</code></td><td>${ESC(a.plugin)}</td>` +
                `<td>${a.stage ? `<code>${ESC(a.stage)}</code>` : "—"}</td></tr>`,
        )
        .join("");

    return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evaluation Automation API 文档</title>
<style>
:root{color-scheme:light}
body{margin:0 auto;padding:28px 24px 64px;font:14px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;color:#1f2328;background:#fff;max-width:1120px}
h1{font-size:22px;margin:0 0 6px}h2{font-size:16px;margin:32px 0 10px;padding-bottom:6px;border-bottom:1px solid #d8dee4}
p{margin:6px 0}code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;background:#f6f8fa;padding:1px 5px;border-radius:4px}
pre{background:#f6f8fa;padding:12px 14px;border-radius:6px;overflow-x:auto;font-size:12.5px;line-height:1.5}
pre code{background:none;padding:0}
table{border-collapse:collapse;width:100%;font-size:13px;margin-top:8px}
th,td{text-align:left;padding:6px 10px;border-bottom:1px solid #eaeef2;vertical-align:top}
th{background:#f6f8fa;font-weight:600}
tr.group-row>th{background:#eef2f6;font-size:12.5px;color:#24292f}
.pub{color:#1a7f37;font-weight:600}
.muted{color:#57606a}
.bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin:14px 0 8px}
.bar input{flex:1;min-width:220px;padding:7px 10px;border:1px solid #d0d7de;border-radius:6px;font-size:13px}
.pill{display:inline-block;padding:4px 10px;border:1px solid #d0d7de;border-radius:999px;font-size:12px;color:#0969da;text-decoration:none;background:#f6f8fa}
.pill:hover{background:#eaeef2}
</style></head><body>
<h1>Evaluation Automation API 文档</h1>
<p class="muted">签证业务自动化中枢对外接口（本页免鉴权公开访问，由服务端路由挂载表自动生成）。</p>
<div class="bar">
  <input id="q" type="search" placeholder="搜索接口路径 / 模块 / 动作名（如 order、automation、batch、namail）..." oninput="filterRows(this.value)">
  <a class="pill" href="/api/docs.md">Markdown 原文 (/api/docs.md)</a>
  <a class="pill" href="/api/docs.json">JSON 清单 (/api/docs.json)</a>
</div>

<h2>认证</h2>
<p>除标记为 <span class="pub">公开</span> 的接口外，每个请求需携带 token（以下方式任选其一）：</p>
<pre><code>Header: token: &lt;token&gt;
Header: x-api-key: &lt;token&gt;
Header: Authorization: Bearer &lt;token&gt;

或放在 JSON body 里：{ "auth": "&lt;token&gt;" }</code></pre>
<pre><code>curl -X POST https://your-host/api/auth/login \\
  -H "Content-Type: application/json" \\
  -d '{"identify":{"email":"you@example.com","password":"***"}}'</code></pre>

<h2>请求与响应格式</h2>
<p>业务接口一律使用 <code>POST</code> + JSON Body（query 参数会自动合并）。文件上传走 multipart 接口。</p>
<pre><code>成功：{ "success": true,  "data": &lt;业务数据&gt; }
失败：{ "success": false, "message": "&lt;中文原因&gt;", "data": null }</code></pre>
<p>订单 9 阶段取值：<code>order_info</code> · <code>form_collection</code> · <code>info_confirmation</code> · <code>account_allocation</code> · <code>registration</code> · <code>appointment</code> · <code>materials</code> · <code>visa_status</code> · <code>completion</code>。</p>

<h2>文档、媒体与上传接口</h2>
<table><tr><th style="width:70px">方法</th><th>路径</th><th style="width:120px">鉴权</th><th>说明</th></tr>${extraRows}</table>

<h2>业务接口清单</h2>
<p class="muted">共 ${routes.length} 个业务接口。</p>
<table><tr><th style="width:70px">方法</th><th>路径</th><th style="width:180px">Action</th><th style="width:90px">鉴权</th></tr>${routeRows}</table>

${pluginActions.length > 0 ? `<h2>订单插件动作</h2>
<p>订单阶段内动作统一调 <code>POST /api/order/plugin-action</code>：</p>
<pre><code>{ "id": "&lt;订单id&gt;", "plugin_id": "standard", "action": "&lt;动作名&gt;", "payload": {}, "auth": "&lt;token&gt;" }</code></pre>
<p class="muted">共 ${pluginActions.length} 个动作。</p>
<table><tr><th>动作</th><th style="width:120px">插件</th><th style="width:160px">所属阶段</th></tr>${pluginRows}</table>` : ""}

<script>
function filterRows(val){
  const q=(val||"").trim().toLowerCase();
  document.querySelectorAll("tr.api-row").forEach(tr=>{
    tr.style.display=!q||(tr.dataset.q||"").includes(q)?"":"none";
  });
}
</script>
</body></html>`;
}
