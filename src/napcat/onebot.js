/**
 * NapCat OneBot HTTP 客户端（:3000）。
 * 只用于查当前登录账号信息，不承载业务状态。
 */
import { config } from "../config.js";
import { httpError } from "../lib/errors.js";
import { requestJson, joinUrl } from "../lib/http.js";
import { firstResultField } from "../lib/result.js";

export async function napcatCall(action, params = {}) {
  const payload = await requestJson(joinUrl(config.napcatApiUrl, `/${action}`), {
    method: "POST",
    body: params,
    token: config.napcatToken
  });
  if (payload && typeof payload === "object" && payload.retcode !== undefined && payload.retcode !== 0) {
    throw httpError(payload.message || payload.wording || `NapCat retcode ${payload.retcode}`, 502, { payload });
  }
  return payload?.data ?? payload;
}

/** 判断 OneBot 返回的账号信息是否代表"已登录"。 */
export function hasLoggedInUser(user) {
  const id = user?.user_id ?? user?.uin ?? user?.qq ?? user?.id;
  return id !== undefined && id !== null && String(id).trim() !== "" && String(id) !== "0";
}

export function extractUserNickname(user) {
  if (user === undefined || user === null) return undefined;
  const nickname = firstResultField(user, ["nickname", "nick", "nickName"]);
  if (nickname === undefined || nickname === null) return undefined;
  const value = String(nickname).trim();
  return value || undefined;
}
