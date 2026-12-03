/** 通用的环境变量解析工具。 */

/** 读取正整数型环境变量，非法/<=0 时返回 fallback。 */
export function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** 去掉 URL 结尾的斜杠，避免拼接出 `//path`。 */
export function trimSlash(value) {
  return String(value || "").replace(/\/+$/, "");
}

/** 解析 MINIAPP_SECRETS 这类 JSON 对象，解析失败一律降级为空对象。 */
export function parseSecrets(value) {
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 宽松布尔解析：true/1/yes/on 视为真，其余为假。 */
export function parseBool(value, fallback = false) {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(String(value).trim().toLowerCase());
}
