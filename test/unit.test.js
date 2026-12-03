/** 单元测试：纯函数与状态机边界。 */
import test from "node:test";
import assert from "node:assert/strict";

process.env.API_SIGNING_SECRET = "unit-secret";
process.env.LOG_LEVEL = "silent";

const { numberEnv, trimSlash, parseSecrets, parseBool } = await import("../src/lib/env.js");
const { mapStatus } = await import("../src/lib/status.js");
const { firstResultField, normalizeBridgeResult } = await import("../src/lib/result.js");
const { verifyApiSignature } = await import("../src/http/signature.js");
const { extractOpenAuthCode } = await import("../src/bridge/openauth.js");
const { validAppId } = await import("../src/services/miniapp.js");
const workflow = await import("../src/store/workflow.js");
const { expireTaskIfNeeded } = await import("../src/services/release.js");

test("numberEnv: 非正数/NaN 回退默认值", () => {
  assert.equal(numberEnv("NOT_EXIST_ENV_XYZ", 42), 42);
  process.env.TMP_NUM = "0";
  assert.equal(numberEnv("TMP_NUM", 7), 7);
  process.env.TMP_NUM = "1500";
  assert.equal(numberEnv("TMP_NUM", 7), 1500);
});

test("trimSlash: 去掉尾部斜杠", () => {
  assert.equal(trimSlash("http://a.b///"), "http://a.b");
  assert.equal(trimSlash(undefined), "");
});

test("parseSecrets: 非法 JSON 降级为空对象", () => {
  assert.deepEqual(parseSecrets("{bad"), {});
  assert.deepEqual(parseSecrets("[]"), {});
  assert.deepEqual(parseSecrets('{"a":"b"}'), { a: "b" });
});

test("parseBool", () => {
  assert.equal(parseBool("1"), true);
  assert.equal(parseBool("off"), false);
  assert.equal(parseBool(undefined, true), true);
});

test("签名校验：缺失 / 错误 / 正确", () => {
  const req = (value) => ({ headers: value === undefined ? {} : { "x-api-signature": value } });
  assert.equal(verifyApiSignature(req()).code, "SIGNATURE_REQUIRED");
  assert.equal(verifyApiSignature(req("wrong")).code, "INVALID_SIGNATURE");
  assert.equal(verifyApiSignature(req("unit-secret")).ok, true);
  // 长度不同的签名不应抛异常
  assert.equal(verifyApiSignature(req("x".repeat(200))).ok, false);
});

test("mapStatus: 上游状态归一化", () => {
  assert.equal(mapStatus({ status: "logged_in" }), "success");
  assert.equal(mapStatus({ data: { status: "not_logged_in" } }), "login_required");
  assert.equal(mapStatus({ result: { state: "timeout" } }), "expired");
  assert.equal(mapStatus({}), "pending");
});

test("firstResultField / normalizeBridgeResult: 展平嵌套", () => {
  const payload = { code: 0, data: { code: "ABC", user: { user_id: 1 } } };
  assert.equal(firstResultField(payload, ["code"]), 0);
  assert.equal(firstResultField(payload.data, ["code"]), "ABC");
  assert.equal(normalizeBridgeResult({ ok: true, data: { taskId: "t1" } }).taskId, "t1");
});

test("extractOpenAuthCode: 兼容多种返回形态", () => {
  assert.equal(extractOpenAuthCode({ code: "direct" }).code, "direct");
  assert.equal(extractOpenAuthCode({ data: { result: { code: "nested" } } }).code, "nested");
  assert.equal(extractOpenAuthCode({ data: { result: "raw-string" } }).code, "raw-string");
  assert.equal(extractOpenAuthCode({ data: { result: { authorizationCode: "auth" } } }).code, "auth");
  assert.equal(extractOpenAuthCode({ data: { result: { errorCode: 100 } } }).resultCode, 100);
});

test("validAppId: 长度与字符集", () => {
  assert.equal(validAppId("wx1234567890"), true);
  assert.equal(validAppId("ab"), false);
  assert.equal(validAppId("有中文"), false);
  assert.equal(validAppId(123), false);
});

test("workflow: 同一时刻只允许一个 owner", () => {
  workflow.resetWorkflow();
  const lease = workflow.acquireWorkflow("owner-a");
  assert.equal(lease.ownerKey, "owner-a");
  assert.throws(() => workflow.acquireWorkflow("owner-b"), (error) => error.code === "WORKFLOW_BUSY");
  assert.throws(() => workflow.requireWorkflowOwner("owner-b"), (error) => error.status === 409);
  workflow.releaseWorkflow("owner-b"); // 非持有者不能释放
  assert.equal(workflow.getWorkflow()?.ownerKey, "owner-a");
  workflow.releaseWorkflow("owner-a");
  assert.equal(workflow.getWorkflow(), null);
});

test("workflow: 到期自动释放", () => {
  workflow.resetWorkflow();
  const lease = workflow.acquireWorkflow("owner-a");
  lease.expiresAt = Date.now() - 1;
  assert.equal(workflow.expireWorkflowIfNeeded(), null);
});

test("任务到期后状态变 expired 并被移出缓存", async () => {
  const task = {
    id: "task-for-expiry",
    kind: "napcat-login",
    status: "pending",
    ownerKey: "owner-x",
    expiresAt: Date.now() - 1,
    createdAt: Date.now() - 1000
  };
  await expireTaskIfNeeded(task);
  assert.equal(task.status, "expired");
  assert.equal(task.cancelled, true);
  assert.equal(task.logoutStatus, "not_required");
});
