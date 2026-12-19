import { config } from "dotenv";
import { fileURLToPath } from "url";
import path from "path";
import { initialize } from "./initialize";

config();

const staticPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist");

import { mounthttp, mountstatic } from "../lib/mount";
import { authMount } from "../modules/auth/auth.controller";
import { accountMount } from "../modules/account/account.controller";
import { chatMount } from "../modules/chat/chat.controller";
import { conversationMount } from "../modules/conversation/conversation.controller";
import { orderMount } from "../modules/order/order.controller";
import { caseMount } from "../modules/case/case.controller";
import { confirmationMount } from "../modules/confirmation/confirmation.controller";
import { contractMount } from "../modules/contract/contract.controller";
import { surveyMount } from "../modules/survey/survey.controller";
import { automationMount } from "../modules/automation/automation.controller";
import { startAutomationEngine } from "../modules/automation/automation.service";
import { accountPoolMount } from "../modules/account-pool/account-pool.controller";
import { robotTaskMount } from "../modules/robot-task/robot-task.controller";
import { formMount } from "../modules/form/form.controller";
import { customerMount } from "../modules/customer/customer.controller";
import { fileMount } from "../modules/file/file.controller";
import { materialMount } from "../modules/material/material.controller";
import { metricMount } from "../modules/metric/metric.controller";
import { intentMount } from "../modules/intent/intent.controller";
import { workbenchMount } from "../modules/workbench/workbench.controller";
import { configMount } from "../modules/config/config.controller";
import { integrationMount } from "../modules/config/integration.controller";
import { syncMount } from "../modules/sync/sync.controller";
import { exemptionMount } from "../modules/exemption/exemption.controller";
import { emailMount } from "../modules/email/email.controller";
import { backupMount } from "../modules/backup/backup.controller";
import { jobMount } from "../modules/job/job.controller";
import { startPoller } from "../modules/sync/sync.service";
import { startMetricsJob } from "../modules/metric/metric.service";
import { startMikeIngest } from "../modules/form/mike-ingest";
import { startEmailLinkJob } from "../modules/email/email.service";
import { startVisaStatusJob } from "../modules/account-pool/visa-status.service";
import { startConfirmationSyncJob } from "../modules/confirmation/confirmation.service";
import { startMaterialDeliveryRetry } from "../modules/visago/visago-materials";
import { startJobScheduler } from "../modules/job/job.service";
import { startVisagoSync } from "../modules/visago/visago-sync";
import { isWxConfigured } from "../lib/wx";
import { isWecomSeeded, seedFromWecomDb } from "../lib/seed-wecom";
import { ensureIntegrationSettings, getIntegration } from "../lib/integration-settings";
import { verifyToken } from "../lib/auth-guard";

function readCookie(req: Request, name: string): string {
    const raw = req.headers.get("cookie") || "";
    for (const part of raw.split(";")) {
        const idx = part.indexOf("=");
        if (idx < 0) continue;
        if (part.slice(0, idx).trim() === name) {
            try {
                return decodeURIComponent(part.slice(idx + 1).trim());
            } catch {
                return part.slice(idx + 1).trim();
            }
        }
    }
    return "";
}

function requireAuth(req: Request): string | null {
    const url = new URL(req.url);
    const token =
        req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ||
        req.headers.get("token") ||
        req.headers.get("x-api-key") ||
        url.searchParams.get("token") ||
        readCookie(req, "nw_token") ||
        "";
    return verifyToken(token);
}

const PORT = parseInt(process.env.SERVER_PORT || process.env.PORT || "2900");
await initialize();

await ensureIntegrationSettings();

if (process.env.WECOM_DB_PATH && !isWecomSeeded()) {
    await seedFromWecomDb(process.env.WECOM_DB_PATH);
}

const seeded = isWecomSeeded();
const sdk = getIntegration("sdk");
const hasLiveSdk = sdk.host !== "http://127.0.0.1:8899";
if (!sdk.pollerEnabled) {
    console.log("[boot] 会话轮询未启用 — ingestion disabled");
} else if (sdk.source === "qixioma" || isWxConfigured() || hasLiveSdk || !seeded) {
    startPoller().catch((e) => console.error("[boot] poller failed", e));
} else {
    console.log("[boot] data seeded from WeCom DB — poller disabled");
}

startMetricsJob();
startMikeIngest();
startAutomationEngine();
startEmailLinkJob();
startVisaStatusJob();
startConfirmationSyncJob();
startJobScheduler();
startMaterialDeliveryRetry();
startVisagoSync();

// @ts-ignore
Bun.serve({
    port: PORT,
    idleTimeout: 255,
    async fetch(req: Request) {
        const url = new URL(req.url);
        const pathName = url.pathname;

        if (pathName.startsWith("/uploads/") && req.method === "GET") {
            const { serveSurveyUpload } = await import("../modules/survey/survey.service");
            const filename = decodeURIComponent(pathName.replace("/uploads/", ""));
            const file = serveSurveyUpload(filename);
            if (file) {
                return new Response(new Uint8Array(file.buffer), {
                    headers: {
                        "Content-Type": file.contentType,
                        "Cache-Control": "public, max-age=86400",
                    },
                });
            }
            return new Response("Not Found", { status: 404 });
        }

        if (pathName.startsWith("/api/media/") && req.method === "GET") {
            if (!requireAuth(req)) {
                return new Response("Unauthorized", { status: 401 });
            }
            const { serveCachedMedia, isInlineViewable } = await import("../lib/media");
            const filename = pathName.replace("/api/media/", "");
            if (filename && !filename.includes("..")) {
                const file = serveCachedMedia(filename);
                if (file) {
                    const headers: Record<string, string> = {
                        "Content-Type": file.contentType,
                        "Cache-Control": "public, max-age=86400",
                    };
                    if (url.searchParams.get("download") === "1" || !isInlineViewable(filename)) {
                        const dl = url.searchParams.get("name") || filename;
                        headers["Content-Disposition"] = `attachment; filename*=UTF-8''${encodeURIComponent(dl)}`;
                    }
                    return new Response(new Uint8Array(file.buffer), { headers });
                }
            }
            return new Response("Not Found", { status: 404 });
        }

        if (pathName === "/api/file/upload" && req.method === "POST") {
            if (!requireAuth(req)) {
                return new Response(JSON.stringify({ success: false, message: "Authorization failed", data: null }), {
                    status: 401,
                    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
                });
            }
            return fileMount.uploadMultipart(req);
        }

        if (pathName === "/api/order/upload-material-file" && req.method === "POST") {
            if (!requireAuth(req)) {
                return new Response(JSON.stringify({ success: false, message: "Authorization failed", data: null }), {
                    status: 401,
                    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
                });
            }
            return fileMount.uploadMultipart(req);
        }

        if (pathName === "/docs" || pathName === "/api/docs" || pathName === "/api/docs.json") {
            if (!requireAuth(req)) {
                return new Response(
                    pathName === "/api/docs.json"
                        ? JSON.stringify({ success: false, message: "Authorization failed", data: null })
                        : "Unauthorized — 请先登录系统后再访问接口文档",
                    {
                        status: 401,
                        headers: {
                            "Content-Type":
                                pathName === "/api/docs.json"
                                    ? "application/json; charset=utf-8"
                                    : "text/plain; charset=utf-8",
                        },
                    },
                );
            }
            const { collectApiRoutes, collectPluginActions, renderApiDocs, apiDocsJson } = await import("./api-docs");
            const serverMounts = [
                authMount,
                accountMount,
                chatMount,
                conversationMount,
                caseMount,
                confirmationMount,
                contractMount,
                surveyMount,
    automationMount,
                accountPoolMount,
                robotTaskMount,
                formMount,
                orderMount,
                customerMount,
                fileMount,
                materialMount,
                metricMount,
                intentMount,
                workbenchMount,
                configMount,
                integrationMount,
                syncMount,
                exemptionMount,
                emailMount,
                backupMount,
                jobMount,
            ];
            const routes = collectApiRoutes(serverMounts);
            if (pathName === "/api/docs.json") {
                const pluginActions = await collectPluginActions();
                return new Response(apiDocsJson(routes, pluginActions), {
                    headers: { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": "*" },
                });
            }
            const pluginActions = await collectPluginActions();
            return new Response(renderApiDocs(routes, pluginActions), {
                headers: { "Content-Type": "text/html; charset=utf-8" },
            });
        }

        const apiResponse = await mounthttp(req, [
            authMount,
            accountMount,
            chatMount,
            conversationMount,
            caseMount,
            confirmationMount,
            contractMount,
            surveyMount,
    automationMount,
            accountPoolMount,
            robotTaskMount,
            formMount,
            orderMount,
            customerMount,
            fileMount,
            materialMount,
            metricMount,
            intentMount,
            workbenchMount,
            configMount,
            integrationMount,
            syncMount,
            exemptionMount,
            emailMount,
            backupMount,
            jobMount,
        ]);
        if (apiResponse) return apiResponse;

        const staticResponse = await mountstatic(staticPath, pathName);
        if (staticResponse) return staticResponse;

        return new Response("Not Found", { status: 404 });
    },
});

console.log(`\nServer is running at http://localhost:${PORT}`);
