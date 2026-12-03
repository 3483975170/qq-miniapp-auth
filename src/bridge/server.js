/**
 * OpenAuth bridge 入口（默认 :9010）。
 * 只允许容器内网访问：不对外发布端口，靠 BRIDGE_TOKEN 做一层校验。
 */
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bridgeConfig } from "../config.js";
import { log } from "../lib/logger.js";
import { route } from "./routes.js";
import { cleanupSessions } from "./sessions.js";

export function createBridgeServer() {
  return http.createServer((request, response) => {
    void route(request, response);
  });
}

export function listenBridgeServer(server, callback) {
  server.listen(bridgeConfig.port, bridgeConfig.host, callback);
  return server;
}

function isMain() {
  return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
}

if (isMain()) {
  const timer = setInterval(cleanupSessions, 60_000);
  timer.unref();

  const server = listenBridgeServer(createBridgeServer(), () => {
    log.info(`NapCat OpenAuth bridge listening at http://${bridgeConfig.host}:${bridgeConfig.port}`);
    log.info(`NapCat OneBot API: ${bridgeConfig.napcatApiUrl}`);
  });

  const shutdown = (signal) => {
    log.info(`[bridge] ${signal} received, closing server`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5_000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

export { bridgeConfig };
