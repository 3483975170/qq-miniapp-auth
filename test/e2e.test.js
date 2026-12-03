/**
 * 端到端链路测试：扫码 → 确认 → 取 code → 自动注销。
 * 上游 NapCat / OpenAuth 插件全部用本地 mock，不依赖真实 QQ。
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const API_SECRET = "test-signing-secret";
const BRIDGE_TOKEN = "test-bridge-token";

/** 模拟 NapCat（WebUI + OneBot）与 openauth 插件。 */
function createMockUpstream() {
  const state = { scanned: false, loggedIn: false, qrValue: "https://qr.example/abc", calls: [] };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    let body = "";
    for await (const chunk of req) body += chunk;
    let json = {};
    try {
      json = body ? JSON.parse(body) : {};
    } catch {
      json = {};
    }
    state.calls.push({ path: url.pathname, body: json });

    const reply = (payload) => {
      const text = JSON.stringify(payload);
      res.writeHead(200, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
      res.end(text);
    };

    switch (url.pathname) {
      case "/api/auth/login":
        return reply({ code: 0, data: { Credential: "cred-1" } });
      case "/api/QQLogin/RefreshQRcode":
        return reply({ code: 0, data: {} });
      case "/api/QQLogin/GetQQLoginQrcode":
        return reply({ code: 0, data: { qrcode: state.qrValue } });
      case "/api/QQLogin/CheckLoginStatus":
        return reply({
          code: 0,
          data: {
            loginPhase: state.loggedIn ? "online" : "waiting_qrcode",
            isLogin: state.loggedIn,
            qrcodeurl: state.qrValue
          }
        });
      case "/api/QQLogin/GetQQLoginInfo":
        return reply({ code: 0, data: { user_id: 10001, nickname: "测试号" } });
      case "/api/QQLogin/CancelLogin":
        return reply({ code: 0 });
      case "/plugin/api/miniapp":
        assert.equal(json.appId, "wx-test-app");
        return reply({ ok: true, code: "CODE-FROM-QQ", openId: "openid-1" });
      case "/plugin/api/logout":
        state.loggedIn = false;
        return reply({ ok: true, loggedOut: true });
      case "/get_login_info":
        return state.loggedIn
          ? reply({ status: "ok", retcode: 0, data: { user_id: 10001, nickname: "测试号" } })
          : reply({ status: "failed", retcode: 1404, data: null });
      default:
        return reply({ code: 0 });
    }
  });

  return { server, state };
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function post(base, pathname, body, { signature = API_SECRET, token } = {}) {
  const headers = { "content-type": "application/json" };
  if (signature) headers["x-api-signature"] = signature;
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(base + pathname, {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { status: response.status, body: await response.json() };
}

test("完整扫码取码链路（含自动注销）", async (t) => {
  const mock = createMockUpstream();
  const mockPort = await listen(mock.server);
  const triggerDir = fs.mkdtempSync(path.join(os.tmpdir(), "qma-trigger-"));

  // config 在模块加载时读取 env，必须在 import 之前设置。
  process.env.API_SIGNING_SECRET = API_SECRET;
  process.env.NAPCAT_WEBUI_API_URL = `http://127.0.0.1:${mockPort}/api`;
  process.env.NAPCAT_WEBUI_TOKEN = "webui-token";
  process.env.NAPCAT_API_URL = `http://127.0.0.1:${mockPort}`;
  process.env.NAPCAT_TOKEN = "onebot-token";
  process.env.NAPCAT_OPEN_AUTH_PLUGIN_URL = `http://127.0.0.1:${mockPort}/plugin/api`;
  process.env.BRIDGE_TOKEN = BRIDGE_TOKEN;
  process.env.BRIDGE_URL = "";
  process.env.NAPCAT_TRIGGER_DIR = triggerDir;
  process.env.LOG_LEVEL = "silent";

  const { createServer } = await import("../src/server.js");
  const { createBridgeServer } = await import("../src/bridge/server.js");

  const bridgeServer = createBridgeServer();
  const bridgePort = await listen(bridgeServer);
  // web 侧要到 bridge 的真实端口，重新走一次 config（module 已加载，直接改导出对象）。
  const { config } = await import("../src/config.js");
  config.bridgeUrl = `http://127.0.0.1:${bridgePort}`;

  const webServer = createServer();
  const webPort = await listen(webServer);
  const base = `http://127.0.0.1:${webPort}`;

  t.after(() => {
    webServer.close();
    bridgeServer.close();
    mock.server.close();
    fs.rmSync(triggerDir, { recursive: true, force: true });
  });

  await t.test("健康检查可用", async () => {
    const response = await fetch(`${base}/api/health`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.bridgeConfigured, true);
    assert.equal(body.webUiConfigured, true);
  });

  await t.test("无签名被拒绝，且仍是 HTTP 200（旧契约）", async () => {
    const { status, body } = await post(base, "/api/qq/login/qrcode", undefined, { signature: "" });
    assert.equal(status, 200);
    assert.equal(body.ok, false);
    assert.equal(body.code, "SIGNATURE_REQUIRED");
  });

  let taskId;

  await t.test("获取二维码", async () => {
    const { status, body } = await post(base, "/api/qq/login/qrcode");
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.task.status, "waiting_scan");
    assert.match(body.task.qrImage, /^data:image\/png;base64,/);
    taskId = body.task.id;
  });

  await t.test("未扫码时状态仍是 waiting_scan", async () => {
    const { body } = await post(base, "/api/qq/login/status", { taskId });
    assert.equal(body.task.status, "waiting_scan");
  });

  await t.test("扫码确认后状态变为 confirmed", async () => {
    mock.state.loggedIn = true;
    const { body } = await post(base, "/api/qq/login/status", { taskId });
    assert.equal(body.task.status, "confirmed");
    assert.equal(body.ok, true);
  });

  await t.test("取 code 成功且 code 唯一", async () => {
    const { body } = await post(base, "/api/qq/miniapp/code", { appId: "wx-test-app", taskId });
    assert.equal(body.ok, true);
    assert.equal(body.code, "CODE-FROM-QQ");
    assert.equal(body.nickname, "测试号");
    // 取码后必须自动注销
    assert.equal(mock.state.loggedIn, false);
    assert.ok(mock.state.calls.some((call) => call.path === "/plugin/api/logout"));
    // 注销后要求宿主机看门狗做一次清库重启
    assert.ok(fs.existsSync(path.join(triggerDir, "revive")));
  });

  await t.test("注销后工作流已释放，可以开始下一位用户", async () => {
    const { body } = await post(base, "/api/qq/login/qrcode");
    assert.equal(body.ok, true);
    assert.equal(body.task.status, "waiting_scan");
  });
});
