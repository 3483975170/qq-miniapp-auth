# 部署

两种方式，按有没有 Docker 选：

| 方式 | 适用 | 优点 |
|---|---|---|
| Docker（推荐） | 有 Docker 的机器 | NapCat 与本服务一起管，重建不丢数据 |
| systemd 原生 | 不方便用容器 | 少一层开销，依赖宿主机装好 QQNT |

---

## 一、Docker 一体化部署

`deploy/docker/` 里是一套能直接跑的 compose：NapCat + qq-miniapp-auth。

### 1. 准备

```bash
cd deploy/docker
cp .env.example .env
mkdir -p data/{qq,config,plugins,trigger}
cp -r napcat/plugin data/plugins/qq-miniapp-openauth
```

生成三个随机串填进 `.env`：

```bash
openssl rand -hex 16   # WEBUI_TOKEN，同时填给 NAPCAT_WEBUI_TOKEN
openssl rand -hex 16   # NAPCAT_OPEN_AUTH_PLUGIN_TOKEN
openssl rand -hex 32   # API_SIGNING_SECRET（面板调用本服务要用同一个值）
```

`.env` 同时承担两个角色：compose 的变量替换（`WEBUI_TOKEN`、`BOT_NETWORK`）和容器的 `env_file`。所以只需要维护这一个文件。

`BOT_NETWORK` 填农场面板所在 Docker 网络的真实名称，面板才能用容器名 `qq-miniapp-auth:8787` 访问：

```bash
docker network ls | grep farm
```

### 2. NapCat 配置

首次启动会在 `data/config/` 生成默认配置，需要改两处：

`data/config/onebot11.json` —— 打开 HTTP 服务：

```json
{
  "network": {
    "httpServers": [
      { "name": "onebot-http", "enable": true, "host": "0.0.0.0", "port": 3000, "token": "<NAPCAT_TOKEN>" }
    ]
  }
}
```

`data/config/webui.json` —— **把 `loginRate` 改成 0**：

```json
{ "port": 6099, "token": "<WEBUI_TOKEN>", "loginRate": 0 }
```

> `loginRate` 默认 3。本服务重启后需要用 token 重新换凭证，短时间多次请求会撞限流返回 `login rate limit`，被误判成「WebUI 无响应」而反复重启内核。WebUI 只绑 `127.0.0.1` 且有 32 位 token，放开限流没有额外暴露面。

### 3. 启动

```bash
docker compose up -d --build
docker compose ps          # 两个容器都应是 Up
docker logs -f napcat      # 看到 QQ 进程启动、6099 监听
```

验证：

```bash
curl -s 127.0.0.1:8787/api/health | jq
# {"ok":true,"napCatConfigured":true,"webUiConfigured":true,...}
```

再取一张二维码：

```bash
curl -s -X POST 127.0.0.1:8787/api/qq/login/qrcode \
  -H "X-API-Signature: $API_SIGNING_SECRET" | jq '.task.status, (.task.qrImage|length)'
# "waiting_scan"
# 3500 左右
```

### 4. 面板对接

面板里填：

| 项 | 值 |
|---|---|
| 扫码服务地址 | `http://qq-miniapp-auth:8787` |
| 签名 | 与 `API_SIGNING_SECRET` 相同 |

---

## 二、systemd 原生部署

依赖：Node.js 20+、QQNT 装在 `/opt/QQ`、Xvfb。

```bash
# 1. 服务本体
git clone <repo> /opt/qq-miniapp-auth
cd /opt/qq-miniapp-auth && npm ci --omit=dev
cp .env.example .env && vi .env

# 2. NapCat 启动脚本与单元
cp deploy/systemd/start-napcat.sh /opt/qq-napcat/
cp deploy/systemd/napcat.service /etc/systemd/system/
cp deploy/systemd/qq-miniapp-auth.service /etc/systemd/system/

# 3. 自愈看门狗
cp deploy/systemd/qr-watchdog.sh /opt/qq-napcat/
chmod +x /opt/qq-napcat/*.sh
cp deploy/systemd/napcat-watchdog.service /etc/systemd/system/

# 4. 启用
systemctl daemon-reload
systemctl enable --now napcat qq-miniapp-auth napcat-watchdog
```

原生版的 `napcat-watchdog.service` 要改两行（Docker 版默认是 `docker stop/start`）：

```ini
Environment=STOP_CMD=systemctl stop napcat
Environment=START_CMD=systemctl start napcat
```

并把 `After=docker.service` / `Requires=docker.service` 换成 `After=napcat.service`。

---

## 三、自愈机制

NapCat 有两种「看起来还活着但扫不了码」的状态，靠看门狗处理：

| 状态 | 判定 | 动作 |
|---|---|---|
| `offline` | 登录服务掉了 | 连续 2 次后清库重启 |
| `waiting_qrcode` 但无二维码 | 二维码生成失败 | 同上 |
| 其他 | 正常 | 清零计数 |

触发来源两路：

1. **被动**：本服务发现 `QQ Is Logined` 残留，写 `<NAPCAT_TRIGGER_DIR>/revive`；
2. **主动**：看门狗自己巡检，连续 2 次异常且过了冷却期就动手。

revive 做的事：停 NapCat → `data/qq` 挪成 `qq_trash_*` → 建空目录 → 启动 → 等 WebUI 回来（最多 40 秒）→ 清理 2 天前的备份。

> 本服务容器内没有 Docker 权限，所以只能写触发文件。**必须**把触发目录挂进容器（compose 已配 `./data/trigger:/trigger`），否则自愈请求会被静默丢弃。

可调参数（环境变量）：

| 变量 | 默认 | 说明 |
|---|---|---|
| `INTERVAL` | 10 | 巡检间隔（秒） |
| `THRESHOLD` | 2 | 连续几次异常触发 |
| `COOLDOWN` | 180 | 主动 revive 冷却 |
| `TRIGGER_COOLDOWN` | 30 | 被动触发冷却 |

调试：

```bash
/opt/qq-napcat/qr-watchdog.sh --check        # 打印 ok / bad / active / unknown
/opt/qq-napcat/qr-watchdog.sh --revive-once  # 手动清一次
```

---

## 四、安全边界

| 端口 | 绑定 | 说明 |
|---|---|---|
| 8787 | `127.0.0.1` | 扫码 API，只给同机/内网容器访问 |
| 9010 | `127.0.0.1` | bridge，仅本机 |
| 6099 | `127.0.0.1` | NapCat WebUI |
| 3000 | 仅容器内网 | OneBot，不发布 |

如果要跨机器调用 8787，用反向代理加 TLS，不要直接把端口开到公网。
