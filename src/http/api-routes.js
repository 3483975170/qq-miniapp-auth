/**
 * HTTP 路由。
 *
 * 契约提醒（面板侧已对接，改动需同步农场项目）：
 *   - 所有 /api/* 的错误也返回 HTTP 200，靠 body.ok / body.code 判断；
 *   - 签名失败返回 200 + `{ok:false,code:"SIGNATURE_REQUIRED"|"INVALID_SIGNATURE"}`。
 */
import { config } from "../config.js";
import { readJsonBody, sendJson } from "../lib/http.js";
import { log } from "../lib/logger.js";
import { requiresApiSignature, verifyApiSignature } from "./signature.js";
import {
  apiTaskPayload,
  logoutOperationPayload,
  miniappOperationPayload,
  operationErrorPayload,
  taskForRequest
} from "./payloads.js";
import { getTask, removeTaskAndLinks, removeTaskFromCache } from "../store/tasks.js";
import { expireWorkflowIfNeeded } from "../store/workflow.js";
import { isWebUiConfigured } from "../napcat/webui.js";
import { readNapcatQrImage } from "../napcat/qr-image.js";
import { isLogoutRecoveryRequired } from "../services/release.js";
import { loginStart, loginStatus, refreshLogin } from "../services/login.js";
import { miniappStart, miniappStatus, waitForMiniappTask } from "../services/miniapp.js";
import { cancelTask } from "../services/release.js";

/** 轮询接口太吵，不打请求日志。 */
const QUIET_PATHS = new Set(["/api/qq/login/status", "/api/qq/login/status/", "/api/health"]);

const CORS_HEADERS = {
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-API-Signature",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
};

function healthPayload() {
  const workflow = expireWorkflowIfNeeded();
  return {
    ok: true,
    napcatConfigured: Boolean(config.napcatApiUrl),
    webUiConfigured: isWebUiConfigured(),
    qrFileConfigured: Boolean(readNapcatQrImage()),
    bridgeConfigured: Boolean(config.bridgeUrl),
    workflowBusy: Boolean(workflow),
    workflowPhase: workflow?.phase,
    workflowExpiresAt: workflow?.expiresAt,
    logoutRecoveryRequired: isLogoutRecoveryRequired()
  };
}

export async function route(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const method = request.method || "GET";
  if (!QUIET_PATHS.has(url.pathname)) log.info("[auth] req", method, url.pathname);

  try {
    if (method === "OPTIONS") {
      const headers = { ...CORS_HEADERS };
      if (config.corsOrigin && config.corsOrigin !== "same-origin") {
        headers["Access-Control-Allow-Origin"] = config.corsOrigin;
        headers["Access-Control-Allow-Credentials"] = "true";
      }
      response.writeHead(200, headers);
      response.end();
      return;
    }

    if (requiresApiSignature(url.pathname)) {
      const auth = verifyApiSignature(request);
      if (!auth.ok) {
        sendJson(response, 200, auth);
        return;
      }
    }

    if (url.pathname === "/api/health" && method === "GET") {
      sendJson(response, 200, healthPayload());
      return;
    }

    if (url.pathname === "/api/qq/login/qrcode" && method === "POST") {
      sendJson(response, 200, apiTaskPayload(await loginStart()));
      return;
    }

    if (["/api/qq/login/status", "/api/qq/login/status/"].includes(url.pathname) && method === "POST") {
      const body = await readJsonBody(request);
      const task = taskForRequest(body.taskId, "napcat-login");
      const refresh = body.refresh === true || body.refresh === "true";
      const result = refresh ? await refreshLogin(task) : await loginStatus(task);
      sendJson(response, 200, apiTaskPayload(result));
      return;
    }

    if (url.pathname === "/api/qq/miniapp/code" && method === "POST") {
      const body = await readJsonBody(request);
      const taskId = body.taskId || body.loginTaskId;
      const existing = getTask(taskId);
      const task = existing?.kind === "miniapp-login" ? await miniappStatus(existing) : await miniappStart(body.appId, taskId);
      await waitForMiniappTask(task);
      const payload = miniappOperationPayload(task);
      log.info("[auth] miniapp/code ->", JSON.stringify(payload).slice(0, 300));
      if (["success", "expired", "failed", "cancelled", "login_required"].includes(task.status)) {
        removeTaskAndLinks(task);
      }
      sendJson(response, 200, payload);
      return;
    }

    if (url.pathname === "/api/qq/logout" && method === "POST") {
      const body = await readJsonBody(request);
      const taskId = body.taskId || body.loginTaskId;
      const task = taskForRequest(taskId);
      if (task.status === "expired") removeTaskFromCache(task);
      else await cancelTask(task, "QQ 已注销，任务已释放");
      sendJson(response, 200, logoutOperationPayload(task));
      return;
    }

    sendJson(response, url.pathname.startsWith("/api/") ? 200 : 404, { ok: false, error: "Not found" });
  } catch (error) {
    log.error("[auth] !!", url.pathname, error.status || 500, error.message);
    if (url.pathname === "/api/qq/miniapp/code" || url.pathname === "/api/qq/logout") {
      sendJson(response, 200, operationErrorPayload(error));
      return;
    }
    const payload = { ok: false, error: error.message || "Request failed" };
    if (error.code) payload.code = error.code;
    if (error.task) payload.task = error.task;
    sendJson(response, url.pathname.startsWith("/api/") ? 200 : Number.isInteger(error.status) ? error.status : 502, payload);
  }
}

