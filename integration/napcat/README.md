# NapCat 部署文件（QQ 扫码网关底层）

本目录存放 NapCat 的部署文件。NapCat 是扫码链路最底层的网关（`:6099`），`qq-miniapp-auth` 通过它取二维码、监听登录态。

> 说明：**Docker 镜像本体（约 294MB）不适合放进 git**。这里放的是构建/启动镜像所需的全部文件，在任何机器上都能用 `docker compose build` 现场构建出同样的镜像。

## 当前服务器实际运行方式

服务器目前跑的是**原生进程版**（`napcat.service` + `start-napcat.sh`，用 xvfb-run 启 QQNT），不是 Docker 版。两套文件都保留在此，按需选用。

## 目录结构

```
napcat/
├── Dockerfile                    # Docker 版：给 qq-miniapp-openauth 插件加白名单
├── docker-compose.yml            # Docker 版：端口 6099、数据卷、网络
├── start-napcat.sh               # 原生版：xvfb-run 启动 QQNT
├── systemd/
│   └── napcat.service            # 原生版 systemd 单元（Restart=always 自愈）
└── plugin/
    ├── index.mjs                 # qq-miniapp-openauth 插件（暴露小程序 OpenAuth 路由）
    └── package.json
```

## 关键组件：qq-miniapp-openauth 插件

这是扫码链路的核心插件，把 QQNT 的小程序 OpenAuth 能力暴露成本地 NapCat 路由，`qq-miniapp-auth` 才能完成授权。
官方 `mlikiowa/napcat-docker` 镜像已下架，改用社区镜像 `lmq8267/napcat`（v4.18.38），并在 `Dockerfile` 里把 `qq-miniapp-openauth` 加入插件白名单——这样容器重建后补丁仍在。

## 部署方式

### 原生进程版（当前服务器在用）

```bash
# 1. 安装 QQNT 到 /opt/QQ（略，按官方方式安装）
# 2. 安装启动脚本与单元
cp start-napcat.sh /root/napcat/start-napcat.sh && chmod +x /root/napcat/start-napcat.sh
cp systemd/napcat.service /etc/systemd/system/napcat.service
# 3. 安装 openauth 插件到 NapCat 插件目录
cp -r plugin /root/napcat/data/plugins/qq-miniapp-openauth
# 4. 启用
systemctl daemon-reload
systemctl enable --now napcat
```

### Docker 版

```bash
# 1. 填入 WebUI Token（docker-compose.yml 中 WEBUI_TOKEN 占位符）
# 2. 安装插件到数据卷
mkdir -p data/plugins && cp -r plugin data/plugins/qq-miniapp-openauth
# 3. 构建并启动（需先创建 qqnet 网络）
docker network create qqnet
docker compose up -d --build
```

## 注意

- `docker-compose.yml` 中的 `WEBUI_TOKEN` 已脱敏为占位符，部署时填你自己的 token，与 `qq-miniapp-auth/.env` 中的 `NAPCAT_WEBUI_TOKEN` 保持一致。
- `start-napcat.sh` / `napcat.service` 内的路径（`/opt/QQ`、`/root/napcat`、`6099` 端口）按实际环境调整。
- 自愈看门狗见上级目录 `qr-watchdog.sh`；两者配合实现"扫码网关卡死后自动重启"。
