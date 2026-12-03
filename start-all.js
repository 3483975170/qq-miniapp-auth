/**
 * 单进程拉起两个服务：bridge(:9010) + web(:8787)。
 * Docker / systemd 都用这个入口，任一子进程异常退出不会拖垮另一个。
 *
 * 子进程会各自加载 src/config.js 中的 dotenv（找 .env），这里不必重复加载。
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };
if (!env.BRIDGE_URL) env.BRIDGE_URL = "http://127.0.0.1:9010";

const children = ["src/bridge/server.js", "src/server.js"].map((file) => {
  const child = spawn(process.execPath, [path.join(root, file)], {
    cwd: root,
    env,
    stdio: "inherit",
    windowsHide: true
  });
  child.on("exit", (code, signal) => {
    if (code && !signal) process.exitCode = code;
  });
  return child;
});

function shutdown(signal) {
  for (const child of children) child.kill(signal);
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
