# qq-miniapp-auth

NapCat QQ 扫码登录 + 小程序授权 API 服务。用于 QQ 农场机器人的扫码登录链路。

## 链路

```
农场面板 → qq-miniapp-auth (:8787) → bridge (:9010) → NapCat (:6099) → QQNT
```

## 快速开始

```bash
cp .env.example .env      # 按实际环境填写 NapCat / Bridge 的 URL 与 Token
npm install
npm start                 # 同时启动 web(:8787) 与 bridge(:9010)
```

也可单独启动:

```bash
npm run start:web       # node server.js
npm run start:bridge    # node bridge.js
```

Docker:

```bash
docker compose up -d
```

## 环境变量

见 `.env.example`。要点:

- `NAPCAT_API_URL` / `NAPCAT_TOKEN` — NapCat OneBot 接口
- `NAPCAT_OPEN_AUTH_PLUGIN_URL` / `NAPCAT_OPEN_AUTH_PLUGIN_TOKEN` — 小程序开放授权插件
- `NAPCAT_WEBUI_API_URL` / `NAPCAT_WEBUI_TOKEN` — NapCat WebUI(用于取二维码)
- `BRIDGE_URL` / `BRIDGE_TOKEN` — 桥接服务
- `API_SIGNING_SECRET` — API 签名密钥
- `MINIAPP_SECRETS` — 小程序密钥(JSON)

> **安全提示**:`.env` 含真实密钥,已加入 `.gitignore`,请勿提交。

## 要求

Node.js >= 20
