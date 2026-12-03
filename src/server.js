/**
 * 扫码 API 服务入口（默认 :8787）。
 *
 * 进程结构：
 *   start-all.js 同时拉起 bridge.js(:9010) 与本文件(:8787)。
 *   bridge 只做 OpenAuth 转发，本文件负责登录状态机与任务生命周期。
 */
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config, warnInsecureDefaults } from "./config.js";
import { log } from "./lib/logger.js";
import { route } from "./http/api-routes.js";
import { allTasks, removeTaskFromCache } from "./store/tasks.js";
import { expireWorkflowIfNeeded } from "./store/workflow.js";
import { expireTaskIfNeeded, installTaskLifecycle } from "./services/release.js";

// 把过期回调注入任务存储（取消任务需要注销 QQ，逻辑在 services/release.js）。
installTaskLifecycle();

export function createServer() {
  return http.createServer((request, response) => {
    void route(request, response);
  });
}

/** 每分钟清理过期任务与残留工作流。 */
function startCleanupTimer() {
  const timer = setInterval(() => {
    for (const task of allTasks()) {
      if (task.expiresAt <= Date.now() && ["pending", "scanned", "success"].includes(task.status)) {
        void expireTaskIfNeeded(task);
      }
    }
    expireWorkflowIfNeeded();
    const cutoff = Date.now() - 10 * 60 * 1000;
    for (const task of allTasks()) {
      if (task.expiresAt < cutoff || task.createdAt < cutoff) removeTaskFromCache(task);
    }
  }, 60_000);
  timer.unref();
  return timer;
}

function isMain() {
  return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
}

if (isMain()) {
  warnInsecureDefaults(log);
  startCleanupTimer();
  const server = createServer();
  server.listen(config.port, config.host, () => {
    log.info(`qq-miniapp-auth listening at http://${config.host}:${config.port}`);
    log.info(`NapCat API: ${config.napcatApiUrl}`);
    log.info(`Bridge: ${config.bridgeUrl || "not configured"}`);
  });

  const shutdown = (signal) => {
    log.info(`[auth] ${signal} received, closing server`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

export { config };
export { validAppId } from "./services/miniapp.js";
export { normalizeBridgeResult } from "./lib/result.js";
