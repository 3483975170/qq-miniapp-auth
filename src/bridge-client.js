/** 内部 bridge 客户端（:9010）。bridge 负责把小程序 OpenAuth 插件包一层任务接口。 */
import { config } from "./config.js";
import { joinUrl, requestJson } from "./lib/http.js";
import { normalizeBridgeResult } from "./lib/result.js";

export async function bridgeCall(requestPath, options = {}) {
  if (!config.bridgeUrl) throw new Error("BRIDGE_URL is not configured");
  const payload = await requestJson(joinUrl(config.bridgeUrl, requestPath), {
    ...options,
    token: config.bridgeToken
  });
  return normalizeBridgeResult(payload);
}
