/** bridge HTTP 路由（:9010，仅容器内网访问）。 */
import { bridgeConfig } from "../config.js";
import { readJsonBody, sendJson } from "../lib/http.js";
import { log } from "../lib/logger.js";
import { napcatPluginLogout } from "./openauth.js";
import {
  cancelSession,
  createMiniappSession,
  getSession,
  publicSession,
  sessionCount
} from "./sessions.js";

export async function route(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const method = request.method || "GET";
  log.debug("[bridge] req", method, url.pathname);

  try {
    if (method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Content-Type,Authorization",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
      });
      response.end();
      return;
    }

    // 健康检查先于鉴权，方便容器 healthcheck 不带 token。
    if (url.pathname === "/health" && method === "GET") {
      sendJson(response, 200, {
        ok: true,
        provider: "napcat-openauth-plugin",
        napcatApiUrl: bridgeConfig.napcatApiUrl,
        napcatPluginUrl: bridgeConfig.napcatPluginUrl,
        napcatPluginConfigured: Boolean(bridgeConfig.napcatPluginUrl),
        activeTasks: sessionCount()
      });
      return;
    }

    if (bridgeConfig.token && request.headers.authorization !== `Bearer ${bridgeConfig.token}`) {
      sendJson(response, 401, { ok: false, error: "Unauthorized" });
      return;
    }

    if (url.pathname === "/api/miniapp/login/start" && method === "POST") {
      const body = await readJsonBody(request);
      const session = createMiniappSession(body.appId);
      sendJson(response, 200, {
        ok: true,
        taskId: session.id,
        status: session.status,
        appId: session.appId,
        expiresAt: session.expiresAt
      });
      return;
    }

    if (url.pathname === "/api/qq/logout" && method === "POST") {
      const result = await napcatPluginLogout();
      sendJson(response, 200, result);
      return;
    }

    const cancelMatch = url.pathname.match(/^\/api\/miniapp\/login\/cancel\/([^/]+)$/);
    if (cancelMatch && method === "POST") {
      const session = getSession(cancelMatch[1]);
      if (!session) {
        sendJson(response, 404, { ok: false, error: "Mini-app login task not found" });
        return;
      }
      cancelSession(session);
      sendJson(response, 200, { ok: true, ...publicSession(session), cancelled: true });
      return;
    }

    const statusMatch = url.pathname.match(/^\/api\/miniapp\/login\/status\/([^/]+)$/);
    if (statusMatch && method === "GET") {
      const session = getSession(statusMatch[1]);
      if (!session) {
        sendJson(response, 404, { ok: false, error: "Mini-app login task not found" });
        return;
      }
      if (session.status === "pending" && Date.now() >= session.expiresAt) {
        session.status = "expired";
        session.error = "授权任务已过期";
      }
      sendJson(response, 200, { ok: true, ...publicSession(session) });
      return;
    }

    sendJson(response, 404, { ok: false, error: "Not found" });
  } catch (error) {
    const status = Number.isInteger(error.status) ? error.status : 502;
    sendJson(response, status, { ok: false, error: error.message, details: error.payload });
  }
}

