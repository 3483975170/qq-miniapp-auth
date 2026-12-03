# 排障

先看这三条，大多数问题能直接定位：

```bash
curl -s 127.0.0.1:8787/api/health | jq          # 服务自身状态
curl -s 127.0.0.1:9010/health | jq              # bridge → 插件是否配置
docker logs --tail 100 qq-miniapp-auth
```

`/api/health` 字段含义：

| 字段 | false 时说明什么 |
|---|---|
| `napcatConfigured` | `NAPCAT_API_URL` 没配 |
| `webUiConfigured` | 没有 WebUI token，取不到二维码 |
| `bridgeConfigured` | `BRIDGE_URL` 没配，取码会 503 |
| `qrFileConfigured` | 兜底用的 qrcode.png 不存在（正常，多数环境为 false） |
| `workflowBusy` | 有人正占用 NapCat |

---

## 现象速查

### 二维码一直加载不出来

1. 确认 NapCat 起来了：`docker logs napcat` 有没有 QQ 进程输出，`curl 127.0.0.1:6099/webui` 有没有响应。
2. 看 `webui.json` 的 `loginRate` 是不是 0。非 0 会在服务重启后频繁返回 `login rate limit`。
3. 仍不行就清库重启：

   ```bash
   /opt/qq-napcat/qr-watchdog.sh --revive-once
   ```

### 提示「QQ 登录内核尚未就绪」/「正在重启」

NapCat 刚从清库重启，登录服务要 20–40 秒才 ready。等一会儿再取码，**不要连续点**——每次点击都会占用工作流锁。

### `WORKFLOW_BUSY` 一直不消失

上一张码或上一个取码任务没释放。锁的 TTL 是 `WORKFLOW_TTL_MS`（默认 2 分钟），`awaiting_code` 阶段是固定 45 秒窗口，到点自动释放。

如果超过 3 分钟还在 busy，说明有任务卡在 `success` 且注销没完成，查日志里有没有 `logout` 相关报错；重启本服务即可（不影响 QQ 登录态，NapCat 是独立进程）。

### `TASK_EXPIRED`

二维码默认 120 秒有效。重新调 `/api/qq/login/qrcode` 拿一张新的。

### 取 code 返回 `LOGIN_REQUIRED`

QQ 还没扫码确认。先轮询 `/api/qq/login/status` 直到 `confirmed`，再调 `/api/qq/miniapp/code`。

### 取 code 返回 `MINIAPP_FAILED`，日志有 `NapCat ... returned no usable Code`

OpenAuth 插件没拿到 code，常见原因：

- QQ 版本与插件不匹配（插件依赖 QQNT 的 OpenAuth 能力）；
- 插件没在白名单里：`docker logs napcat | grep qq-miniapp-openauth`，没有就去重建镜像（`deploy/docker/napcat/Dockerfile` 里的 sed 补丁）；
- 小程序本身不允许该 appId 授权。

日志里的 `raw:` 会带上插件原始返回，按 `errorCode` 查。

### 取 code 返回 `LOGOUT_FAILED`

取到 code 了但 QQ 没注销掉。服务会把 `logoutRecoveryRequired` 置为 true，之后每个新请求都会先尝试补注销。查：

```bash
curl -s 127.0.0.1:8787/api/health | jq .logoutRecoveryRequired
docker logs qq-miniapp-auth | grep logout
```

插件注销接口报 `OneBot context not available` 是**正常**的（本来就没登录），代码已把这种情况视为成功。真失败了通常是 NapCat 会话卡死，执行一次 `--revive-once`。

### 扫码成功但面板提示没登录上

两个可能：

1. **腾讯侧对新登录短时限流**：表现为扫码后 20 秒左右连接被断开（1006），业务日志正常，通常半小时内自愈。属于平台行为，不是本服务问题。
2. **`started` 回传缺失**：本服务只负责发码和取 code，"扫码后自动启动农场账号"是农场项目自己的逻辑。

判断方法：看本服务日志有没有 `[auth] login success`。有就说明登录成功，问题在面板侧。

### 容器 running 但 6099 无响应

`xvfb-run` 在部分内核上会卡在「等 X server ready」。compose 里已改成显式起 Xvfb：

```yaml
command: ["/bin/bash", "-c", "Xvfb :99 ... & sleep 3; DISPLAY=:99 exec env LD_PRELOAD=... /opt/QQ/qq --no-sandbox"]
```

如果你是自定义启动命令，照抄这段。

### `docker compose up` 报 `env file .env not found`

`deploy/docker/.env` 没创建。`cp .env.example .env` 后再起。

---

## 关键日志

| 日志 | 含义 |
|---|---|
| `[auth] req POST /api/qq/login/qrcode` | 收到取码请求 |
| `[auth] login success {...}` | 扫码登录成功 |
| `[auth] miniapp start <-` | 已请求 bridge 取 code |
| `[auth] miniapp/code ->` | 返回给面板的结果 |
| `[auth] logout skipped: ...` | 本来就没登录，正常 |
| `[auth] logout left stale login flag` | 残留 isLogin，不影响下次取码 |
| `[auth] requested gateway revive` | 已请看门狗清库 |
| `[auth] !! /path 500 xxx` | 接口内部错误 |

调细日志：`LOG_LEVEL=debug`（会打印上游请求）。

---

## 硬重启（不影响农场账号）

本服务和农场 bot 是两个容器，重启本服务不会让在线的农场账号掉线：

```bash
cd deploy/docker
docker compose restart qq-miniapp-auth
```

只有 `docker restart napcat` 会丢掉 NapCat 上的临时登录态——那本来就该丢，NapCat 只是扫码通道。
