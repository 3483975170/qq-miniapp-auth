/**
 * NapCat WebUI 客户端（:6099/api）。
 *
 * 用途：取二维码、查登录态、注销等待。WebUI 不是无鉴权的 —— 要先用
 * webui.json 里的 token 换一个短期 Credential，再带 Bearer 调业务接口。
 * Credential 会被 NapCat 在重新登录/刷新 token 后作废，所以这里做了
 * 「401 → 丢缓存 → 重试一次」的处理。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";
import { httpError } from "../lib/errors.js";
import { requestJson, joinUrl } from "../lib/http.js";
import { normalizeWebUiResult } from "../lib/result.js";
import { log } from "../lib/logger.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let credential = config.napcatWebUiCredential;
let credentialPromise = null;

/** WebUI 会作废旧凭证；登出/重登后主动清空。 */
export function resetWebUiCredential() {
  credential = "";
}

/** 已知的 webui.json 位置（Windows 客户端 / Linux / 仓库内 config）。 */
function webUiConfigCandidates() {
  const candidates = [];
  const add = (value) => {
    const file = String(value || "").trim();
    if (file && !candidates.includes(file)) candidates.push(file);
  };
  add(config.napcatWebUiConfig);
  add(process.env.NAPCAT_WEBUI_CONFIG);
  for (const root of [process.env.APPDATA, process.env.LOCALAPPDATA]) {
    add(root && path.join(root, "NapCat", "config", "webui.json"));
    add(root && path.join(root, "Tencent", "QQ", "NapCat", "config", "webui.json"));
  }
  add(path.join(os.homedir(), ".config", "napcat", "webui.json"));
  add(path.join(__dirname, "..", "..", "config", "webui.json"));
  return candidates;
}

/** 解析 WebUI token：显式配置优先，其次扫已知路径。 */
export function discoverWebUiToken() {
  if (config.napcatWebUiToken) return config.napcatWebUiToken;
  for (const file of webUiConfigCandidates()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      const token = String(parsed?.token || parsed?.Token || "").trim();
      if (token) return token;
    } catch {
      // 文件可能不存在，继续下一个候选路径。
    }
  }
  return "";
}

export function isWebUiConfigured() {
  return Boolean(config.napcatWebUiApiUrl && (credential || discoverWebUiToken()));
}

/**
 * 用 token 换 Credential（NapCat 约定：sha256(token + ".napcat")）。
 * 并发调用共用同一个 Promise，避免同时打两次 /auth/login 撞限流。
 */
export async function ensureWebUiCredential() {
  if (credential) return credential;
  if (credentialPromise) return credentialPromise;

  credentialPromise = (async () => {
    const token = discoverWebUiToken();
    if (!token) {
      throw httpError(
        "NapCat WebUI token not found. Set NAPCAT_WEBUI_TOKEN or NAPCAT_WEBUI_CONFIG to config/webui.json",
        502
      );
    }
    const hash = crypto.createHash("sha256").update(`${token}.napcat`, "utf8").digest("hex");
    const payload = await requestJson(joinUrl(config.napcatWebUiApiUrl, "/auth/login"), {
      method: "POST",
      body: { hash }
    });
    if (payload?.code !== undefined && payload.code !== 0) {
      throw httpError(payload.message || "NapCat WebUI login failed", 502, { payload });
    }
    if (!payload?.data?.Credential) {
      throw httpError("NapCat WebUI did not return a credential (2FA may be enabled)", 502, { payload });
    }
    credential = payload.data.Credential;
    return credential;
  })().finally(() => {
    credentialPromise = null;
  });

  return credentialPromise;
}

/** 调 WebUI 业务接口，失败时归一化 code 并压平 data/result。 */
export async function webUiCall(action, params = {}) {
  const invoke = async () => {
    const token = await ensureWebUiCredential();
    const payload = await requestJson(joinUrl(config.napcatWebUiApiUrl, action), {
      method: "POST",
      body: params,
      token
    });
    if (payload?.code !== undefined && payload.code !== 0) {
      throw httpError(payload.message || "NapCat WebUI request failed", 502, { payload });
    }
    return normalizeWebUiResult(payload);
  };

  try {
    return await invoke();
  } catch (error) {
    const unauthorized = /unauthorized|credential|凭证|认证/i.test(
      `${error.message} ${error.payload?.message || ""}`
    );
    if (!unauthorized || !(config.napcatWebUiToken || discoverWebUiToken())) throw error;
    // 凭证被 NapCat 作废：清缓存重登一次。仍失败则把错误抛给上层。
    log.warn("[webui] credential rejected, re-authenticating once");
    resetWebUiCredential();
    return invoke();
  }
}
