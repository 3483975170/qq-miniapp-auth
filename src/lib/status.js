import { firstResultField } from "./result.js";

/** 上游状态字符串 → 内部状态机（兼容 data/result 嵌套）。 */
export function mapStatus(result) {
  const status = String(
    firstResultField(result, ["status", "state", "loginStatus", "login_state"]) || "pending"
  )
    .trim()
    .toLowerCase();
  if (["ok", "success", "succeeded", "logged_in", "connected"].includes(status)) return "success";
  if (["login_required", "not_logged_in", "unauthenticated"].includes(status)) return "login_required";
  if (["failed", "error", "rejected"].includes(status)) return "failed";
  if (["cancelled", "canceled"].includes(status)) return "cancelled";
  if (["expired", "timeout"].includes(status)) return "expired";
  return "pending";
}
