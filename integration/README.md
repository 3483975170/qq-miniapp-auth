# 扫码服务自愈 / 自动重启逻辑

本目录存放 QQ 扫码登录服务的**进程级自愈与自动重启**逻辑（不含农场账号的自动启动逻辑）。
配合根目录的 `qq-miniapp-auth` 服务本体使用，保证扫码链路在异常时能自动恢复。

## 链路回顾

```
农场面板 → qq-miniapp-auth (:8787) → bridge (:9010) → NapCat (:6099) → QQNT
```

任一层进程退出或 NapCat 掉登录态，都需要能自动拉起，否则扫码会卡住/加载不出二维码。

## 三级自愈机制

### 1. 进程级自动重启（systemd `Restart=always`）

`systemd/qq-miniapp-auth.service`

- 以 `start-all.js` 同时拉起 `bridge.js`(:9010) 和 `server.js`(:8787)。
- `Restart=always` + `RestartSec=5`：任一进程异常退出后 5 秒内自动重启。
- `KillMode=control-group`：停止时连带清理两个子进程，避免残留占用端口。

### 2. NapCat 扫码网关自愈看门狗（`qr-watchdog.sh`）

`qr-watchdog.sh` + `systemd/napcat-watchdog.service`（原生进程版）
或 `systemd/napcat-qr-watchdog.service`（Docker 版，按需二选一）。

看门狗每 `INTERVAL`(默认 10s) 巡检一次 NapCat 登录态（`/api/QQLogin/CheckLoginStatus`）：

| 登录态 | 判定 | 动作 |
|---|---|---|
| `waiting_qrcode` 且有二维码 | ok / 健康 | 清零失败计数 |
| 其它正常态 | active / 健康 | 清零失败计数 |
| `offline`，或 `waiting_qrcode` 但无二维码 | bad / 异常 | 连续 `THRESHOLD`(默认 2) 次后触发 revive |

**两种触发方式：**

1. **被动触发**：`qq-miniapp-auth` 检测到异常时写共享触发文件 `/root/napcat/data/trigger/revive`，看门狗读到后立即 revive（带 `TRIGGER_COOLDOWN` 冷却）。
2. **主动巡检**：连续多次 `bad` 自动 revive（带 `COOLDOWN` 冷却，避免反复重启）。

**revive 做什么：**
- 停止 `napcat` → 把 `~/.config/QQ` 数据目录挪到 `qq_trash_*` 备份 → 重建空目录 → 重启 `napcat`；
- 等待最多 40 秒直到 `6099/webui` 恢复；
- 自动清理 2 天前的 `qq_trash_*` 备份。

> 这就是"扫码加载不出二维码 / 扫码网关卡死后自动重启"的核心逻辑。

### 3. 可调参数（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `INTERVAL` | 10 | 巡检间隔（秒） |
| `THRESHOLD` | 2 | 连续异常多少次触发 revive |
| `COOLDOWN` | 180 | 主动 revive 冷却（秒） |
| `TRIGGER_COOLDOWN` | 30 | 被动触发冷却（秒） |

## 安装

以 root 为例（路径按实际环境调整）：

```bash
# 1. 服务本体（根目录 README 已述）
cd /root/qq-miniapp-auth && npm install

# 2. 安装 systemd 单元
cp integration/systemd/qq-miniapp-auth.service /etc/systemd/system/
cp integration/systemd/napcat-watchdog.service /etc/systemd/system/   # 原生进程版
# 或 cp integration/systemd/napcat-qr-watchdog.service /etc/systemd/system/  # Docker 版

# 3. 安装看门狗脚本（路径需与 unit 中 ExecStart 一致）
cp integration/qr-watchdog.sh /root/napcat/qr-watchdog.sh
chmod +x /root/napcat/qr-watchdog.sh

# 4. 启用
systemctl daemon-reload
systemctl enable --now qq-miniapp-auth
systemctl enable --now napcat-watchdog
```

## 注意

- `qr-watchdog.sh` 内含硬编码路径（`/root/napcat`、`/root/.config/QQ`、`6099` 端口），部署到其它机器时按需修改。
- 看门狗依赖 NapCat WebUI token（`data/config/webui.json`）来调用 CheckLoginStatus。
- 这些是自愈/重启逻辑；农场账号"扫码后自动启动"属于农场项目，不在本仓库。
