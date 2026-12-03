/**
 * 任务存储（内存 Map）与任务投影。
 *
 * 两类任务：
 *   - napcat-login   一次 QQ 扫码登录（对应一张二维码）
 *   - miniapp-login  一次小程序授权取 code（挂在某个登录任务下）
 *
 * 这里只管「存 / 查 / 过期调度 / 对外投影」，真正带副作用的取消逻辑在
 * services/release.js，通过 setTaskExpireHandler 注入，避免循环依赖。
 */
import crypto from "node:crypto";
import { config } from "../config.js";

const tasks = new Map();

/** 过期回调，由 services/release.js 注册。 */
let expireHandler = null;

export function setTaskExpireHandler(fn) {
  expireHandler = fn;
}

export function makeId() {
  return crypto.randomBytes(18).toString("hex");
}

export function getTask(id) {
  return tasks.get(id);
}

export function allTasks() {
  return [...tasks.values()];
}

export function taskCount() {
  return tasks.size;
}

export function createTask(kind, values = {}, ownerKey) {
  const task = {
    id: makeId(),
    kind,
    status: "pending",
    createdAt: Date.now(),
    expiresAt: Date.now() + config.taskTtlMs,
    ownerKey,
    ...values
  };
  tasks.set(task.id, task);
  scheduleTaskExpiry(task);
  return task;
}

export function scheduleTaskExpiry(task) {
  if (task.expirationTimer) clearTimeout(task.expirationTimer);
  const delay = Math.max(1, task.expiresAt - Date.now() + 5);
  task.expirationTimer = setTimeout(() => {
    void expireHandler?.(task);
  }, delay);
  task.expirationTimer.unref?.();
}

export function removeTaskFromCache(task) {
  if (!task) return;
  if (task.expirationTimer) clearTimeout(task.expirationTimer);
  task.expirationTimer = undefined;
  if (tasks.get(task.id) === task) tasks.delete(task.id);
}

/** 删除任务并连带清理互相引用的另一侧任务。 */
export function removeTaskAndLinks(task) {
  if (!task) return;
  removeTaskFromCache(task);
  if (task.kind === "napcat-login") {
    for (const candidate of tasks.values()) {
      if (candidate.kind === "miniapp-login" && candidate.loginTaskId === task.id) {
        removeTaskFromCache(candidate);
      }
    }
  } else if (task.kind === "miniapp-login" && task.loginTaskId) {
    removeTaskFromCache(tasks.get(task.loginTaskId));
  }
}

/** 找到某登录任务关联的小程序任务。 */
export function findLinkedMiniappTask(loginTaskId) {
  return allTasks().find((task) => task.kind === "miniapp-login" && task.loginTaskId === loginTaskId);
}

/** 登录任务对外状态：把内部 status 映射成前端认识的状态机。 */
export function loginState(task) {
  if (!task) return "unknown";
  if (task.status === "success") return "confirmed";
  if (task.status === "scanned") return "scanned";
  if (task.status === "cancelled") return "cancelled";
  if (task.status === "expired") return "expired";
  if (task.status === "failed") return "failed";
  return "waiting_scan";
}

/**
 * 对外投影。
 * 注意 code 只在「任务成功且 NapCat 已注销」时下发，保证同一时刻只有一个
 * 用户持有可用 code（详见 services/miniapp.js）。
 */
export function publicTask(task) {
  if (!task) return null;
  const login = task.kind === "napcat-login";
  return {
    id: task.id,
    type: login ? "qq-login" : "miniapp-code",
    appId: task.appId,
    loginTaskId: task.loginTaskId,
    status: login ? loginState(task) : task.status,
    qrUrl: task.qrUrl,
    qrImage: task.qrImage,
    code: !login && task.status === "success" && task.logoutStatus === "success" ? task.code : undefined,
    scanned: task.scanned,
    confirmed: task.confirmed,
    cancelled: task.cancelled,
    logoutStatus: task.logoutStatus,
    logoutMethod: task.logoutMethod,
    logoutError: task.logoutError,
    released: task.released === true,
    error: task.error,
    expiresAt: task.expiresAt
  };
}

/** 任务不存在/已过期时返回的占位投影。 */
export function expiredTaskPayload(taskId, type) {
  return {
    id: typeof taskId === "string" && taskId.trim() ? taskId : undefined,
    type,
    status: "expired",
    cancelled: true,
    released: true,
    error: "Task not found or expired",
    expiresAt: Date.now()
  };
}

export function taskResponseOk(task) {
  return Boolean(task) && !["expired", "failed", "login_required"].includes(task.status);
}
