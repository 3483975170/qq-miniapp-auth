/**
 * bridge 侧的小程序授权会话。
 *
 * OpenAuth 一次要几秒，所以 start 接口立刻返回 taskId，真正授权在后台跑，
 * 调用方轮询 status 拿结果。会话只存在内存里，TTL 两分钟。
 */
import crypto from "node:crypto";
import { bridgeConfig } from "../config.js";
import { httpError } from "../lib/errors.js";
import { log } from "../lib/logger.js";
import { napcatCall } from "./upstream.js";
import { napcatPluginCall } from "./openauth.js";

const sessions = new Map();

export function getSession(id) {
  return sessions.get(id);
}

export function sessionCount() {
  return sessions.size;
}

export function allSessions() {
  return [...sessions.values()];
}

function makeId() {
  return crypto.randomBytes(18).toString("hex");
}

function scheduleSessionExpiry(session) {
  const delay = Math.max(1, session.expiresAt - Date.now() + 5);
  session.expirationTimer = setTimeout(() => {
    if (session.status === "pending") {
      session.status = "expired";
      session.error = "授权任务已超过 2 分钟，已自动取消";
    }
  }, delay);
  session.expirationTimer.unref?.();
}

export function validAppId(appId) {
  return typeof appId === "string" && /^[A-Za-z0-9_-]{3,128}$/.test(appId);
}

function extractLoginProfile(payload) {
  const data = payload?.data && typeof payload.data === "object" ? payload.data : payload;
  return {
    uin: String(data?.user_id || data?.uin || data?.qq || "").trim(),
    nickname: String(data?.nickname || data?.nick || "").trim()
  };
}

export function createMiniappSession(appId) {
  if (!validAppId(appId)) {
    throw httpError("appId must be 3-128 ASCII letters, numbers, '_' or '-'", 400);
  }
  const session = {
    id: makeId(),
    appId,
    status: "pending",
    createdAt: Date.now(),
    expiresAt: Date.now() + bridgeConfig.sessionTtlMs,
    code: undefined,
    openId: undefined,
    uin: undefined,
    nickname: undefined,
    action: undefined,
    cancelled: false,
    error: undefined
  };
  sessions.set(session.id, session);
  scheduleSessionExpiry(session);
  // 不阻塞 HTTP 响应：调用方靠 status 轮询结果。
  void authorizeMiniappSession(session);
  return session;
}

export async function authorizeMiniappSession(session) {
  if (session.status !== "pending") return session;
  if (Date.now() >= session.expiresAt) {
    session.status = "expired";
    session.error = "授权任务已过期";
    return session;
  }

  try {
    const profilePayload = await napcatCall("get_login_info", {}, { timeoutMs: 15_000 });
    const profile = extractLoginProfile(profilePayload);
    if (!profile.uin) {
      throw httpError("NapCat 当前未登录 QQ，请先完成上方 QQ 扫码登录", 409);
    }

    const authorization = await napcatPluginCall(session.appId);
    log.info(`[bridge] opauth code length=${String(authorization.code || "").length}`);
    if (session.status !== "pending") return session;
    if (Date.now() >= session.expiresAt) {
      session.status = "expired";
      session.error = "授权任务已过期";
      return session;
    }

    session.code = authorization.code;
    session.openId = authorization.openId || undefined;
    session.uin = profile.uin;
    session.nickname = profile.nickname || undefined;
    session.action = authorization.action;
    session.status = "success";
    if (session.expirationTimer) clearTimeout(session.expirationTimer);
    return session;
  } catch (error) {
    log.error("[bridge] authorize failed:", error.status || 500, error.message);
    if (Date.now() >= session.expiresAt) {
      session.status = "expired";
      session.error = "授权任务已过期";
    } else {
      session.status = error.status === 409 ? "login_required" : "failed";
      session.error = error.message;
    }
    return session;
  }
}

export function cancelSession(session) {
  if (["pending", "login_required"].includes(session.status)) {
    session.status = "cancelled";
    session.cancelled = true;
    session.error = "任务已取消";
    if (session.expirationTimer) clearTimeout(session.expirationTimer);
  }
  return session;
}

export function publicSession(session) {
  return {
    id: session.id,
    appId: session.appId,
    status: session.status,
    code: session.code,
    openId: session.openId,
    uin: session.uin,
    nickname: session.nickname,
    error: session.error,
    cancelled: Boolean(session.cancelled),
    expiresAt: session.expiresAt
  };
}

/** 清理过期会话。 */
export function cleanupSessions() {
  const cutoff = Date.now() - bridgeConfig.sessionTtlMs - 60_000;
  for (const [id, session] of sessions) {
    if (session.createdAt < cutoff) {
      if (session.expirationTimer) clearTimeout(session.expirationTimer);
      sessions.delete(id);
    }
  }
}
