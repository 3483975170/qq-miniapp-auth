/**
 * bridge 访问上游的统一出口。
 *
 * 与 web 侧的 http.js 分开，是因为 bridge 的错误语义不同：
 * 任何网络/超时/NapCat 非 2xx 都要包装成 502，并带上是哪个 host 挂了，
 * 方便面板直接展示「内核重启中」之类的提示。
 */
import { bridgeConfig } from "../config.js";
import { httpError } from "../lib/errors.js";
import { log } from "../lib/logger.js";

export async function requestJson(url, { method = "GET", body, timeoutMs = bridgeConfig.napcatTimeoutMs, headers: extraHeaders } = {}) {
  log.debug("[bridge] ->", method, url);
  const headers = { Accept: "application/json", ...(extraHeaders || {}) };
  if (bridgeConfig.napcatToken && !headers.Authorization) headers.Authorization = `Bearer ${bridgeConfig.napcatToken}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    const networkCode = error?.cause?.code || error?.cause?.cause?.code;
    const reason =
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? `timeout after ${timeoutMs}ms`
        : [networkCode, error?.message || "network error"].filter(Boolean).join(": ");
    log.error("[bridge] !!", url, reason);
    throw httpError(`NapCat request failed (${new URL(url).host}): ${reason}`, 502, { cause: error });
  }

  const raw = await response.text();
  log.debug("[bridge] <-", response.status, raw.slice(0, 400));
  let payload;
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw };
  }
  if (!response.ok) {
    throw httpError(`NapCat returned HTTP ${response.status}`, 502, { payload });
  }
  return payload;
}

/** OneBot action 调用；retcode != 0 视为失败。 */
export async function napcatCall(action, body = {}, options = {}) {
  const payload = await requestJson(`${bridgeConfig.napcatApiUrl}/${action}`, { method: "POST", body, ...options });
  const retcode = Number(payload?.retcode);
  if (Number.isFinite(retcode) && retcode !== 0) {
    throw httpError(payload.message || payload.wording || `NapCat action ${action} failed`, 502, { payload });
  }
  return payload;
}
