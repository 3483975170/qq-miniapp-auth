/**
 * HTTP 基础能力：请求上游 JSON、读取请求体、输出 JSON 响应。
 * 只放无业务语义的东西，业务错误在各自 service 里包装。
 */
import { config } from "../config.js";
import { httpError } from "./errors.js";

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * 发一个请求并把响应体解析成 JSON。
 * 不抛 HTTP 状态错误，交由调用方决定语义（各上游错误码约定不同）。
 *
 * @returns {Promise<{ok:boolean,status:number,payload:any,raw:string}>}
 */
export async function fetchJson(url, { method = "GET", body, token, headers: extraHeaders, timeoutMs } = {}) {
  const headers = { Accept: "application/json", ...(extraHeaders || {}) };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs || config.requestTimeoutMs)
  });

  const raw = await response.text();
  let payload;
  try {
    payload = raw ? JSON.parse(raw) : {};
  } catch {
    payload = { raw };
  }
  return { ok: response.ok, status: response.status, payload, raw };
}

/** 请求上游 JSON；HTTP 非 2xx 直接抛带 status/payload 的错误。 */
export async function requestJson(url, options = {}) {
  const { ok, status, payload } = await fetchJson(url, options);
  if (!ok) {
    throw httpError(`Upstream returned HTTP ${status}`, status, { payload });
  }
  return payload;
}

/** 拼接 base 与 path，绝对 URL 原样返回。 */
export function joinUrl(base, requestPath) {
  if (/^https?:\/\//i.test(requestPath)) return requestPath;
  return `${base}${requestPath.startsWith("/") ? "" : "/"}${requestPath}`;
}

/** 读取 JSON 请求体，限制 1MB。 */
export async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw httpError("Request body too large", 413);
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(raw);
  } catch {
    throw httpError("Request body must be valid JSON", 400);
  }
}

/** 输出 JSON 响应（按需附加 CORS 头）。 */
export function sendJson(response, status, payload, { cors = config.corsOrigin } = {}) {
  const body = JSON.stringify(payload);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  };
  if (cors && cors !== "same-origin") {
    headers["Access-Control-Allow-Origin"] = cors;
    headers["Access-Control-Allow-Credentials"] = "true";
    headers.Vary = "Origin";
  }
  response.writeHead(status, headers);
  response.end(body);
}
