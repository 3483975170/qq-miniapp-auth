/**
 * qq-miniapp-openauth 插件客户端。
 *
 * 插件把 QQNT 的小程序 OpenAuth 能力暴露成本地 NapCat 路由：
 *   POST {NAPCAT_OPEN_AUTH_PLUGIN_URL}/miniapp  -> 取 authorization code
 *   POST {NAPCAT_OPEN_AUTH_PLUGIN_URL}/logout   -> 注销当前 QQ
 *
 * QQNT 返回结构随版本变化较大，extractOpenAuthCode 负责在常见形态里找 code。
 */
import { bridgeConfig } from "../config.js";
import { httpError } from "../lib/errors.js";
import { requestJson } from "./upstream.js";

/** 从插件/QQNT 的多层返回里提取 authorization code / openId / errorCode。 */
export function extractOpenAuthCode(payload) {
  const outer = payload?.data?.result ?? payload?.result ?? payload?.data ?? payload ?? {};
  const inner = outer && typeof outer === "object" && "result" in outer ? outer.result : outer;

  let code = "";
  // 优先取 provider 显式暴露的 code：loginWithAppId 会把授权值放在
  // 方法特有的 result 字段里。
  if (typeof payload?.code === "string") {
    code = payload.code.trim();
  } else if (typeof payload?.authorizationCode === "string") {
    code = payload.authorizationCode.trim();
  } else if (typeof payload?.authorization?.code === "string") {
    code = payload.authorization.code.trim();
  } else if (typeof inner === "string") {
    code = inner.trim();
  } else if (inner && typeof inner === "object") {
    code = String(
      inner.code ||
        inner.authorizationCode ||
        inner.authorization_code ||
        inner.openCode ||
        inner.authCode ||
        inner.auth_code ||
        inner.accessToken ||
        inner.token ||
        inner.openAuthCode ||
        ""
    ).trim();
  }

  const source = inner && typeof inner === "object" ? inner : outer;
  const openId = String(source?.openId || source?.openID || source?.openid || "").trim();
  const resultCode = Number(
    source?.errorCode ??
      source?.errCode ??
      outer?.errorCode ??
      outer?.errCode ??
      payload?.errorCode ??
      payload?.errCode ??
      0
  );
  return { code, openId, resultCode: Number.isFinite(resultCode) ? resultCode : 0, raw: payload };
}

function pluginHeaders() {
  const headers = {};
  if (bridgeConfig.napcatPluginToken) headers.Authorization = `Bearer ${bridgeConfig.napcatPluginToken}`;
  return headers;
}

function formatActionFailure(action, pathName, payload) {
  let raw = "";
  try {
    raw = JSON.stringify({
      retcode: payload?.retcode,
      status: payload?.status,
      message: payload?.message ?? payload?.wording ?? "",
      data: payload?.data
    }).slice(0, 500);
  } catch {
    raw = String(payload).slice(0, 500);
  }
  return httpError(`NapCat ${action} (${pathName}) returned no usable Code (raw: ${raw})`, 502, { payload });
}

/** 调插件取 code。 */
export async function napcatPluginCall(appId) {
  if (!bridgeConfig.napcatPluginUrl) throw httpError("NapCat OpenAuth plugin URL is not configured", 503);

  const payload = await requestJson(`${bridgeConfig.napcatPluginUrl}/miniapp`, {
    method: "POST",
    body: { appId, interactive: true },
    headers: pluginHeaders(),
    timeoutMs: bridgeConfig.napcatTimeoutMs
  });

  if (payload?.ok === false) {
    throw httpError(payload.error || payload.message || "NapCat OpenAuth plugin failed", 502, { payload });
  }

  const result = extractOpenAuthCode(payload);
  if (result.resultCode === 0 && result.code) {
    return { ...result, operation: "plugin", action: "napcat-plugin:qq-miniapp-openauth" };
  }
  throw formatActionFailure("NapCat OpenAuth plugin", "/miniapp", payload);
}

/** 调插件注销 QQ。 */
export async function napcatPluginLogout() {
  if (!bridgeConfig.napcatPluginUrl) throw httpError("NapCat OpenAuth plugin URL is not configured", 503);

  const payload = await requestJson(`${bridgeConfig.napcatPluginUrl}/logout`, {
    method: "POST",
    body: {},
    headers: pluginHeaders(),
    timeoutMs: 15_000
  });

  if (payload?.ok !== true || payload?.loggedOut !== true) {
    throw httpError(payload?.error || "NapCat logout did not complete", 502, { payload });
  }
  return payload;
}
