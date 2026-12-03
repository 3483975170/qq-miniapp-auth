FROM lmq8267/napcat:latest

# 官方 mlikiowa/napcat-docker 已从 Docker Hub 下架（2026-11 实测 404），
# 改用仍在维护的同版本社区镜像 lmq8267/napcat（v4.18.38）作为底。
# 该镜像 /app/napcat 结构与官方一致，插件白名单同样是内置 Set，
# 这里把 qq-miniapp-openauth 加进去，容器重建后补丁依然存在。
RUN sed -i 's/"napcat-plugin-qce"/"napcat-plugin-qce", "qq-miniapp-openauth"/' /app/napcat/napcat.mjs \
 && grep -q '"qq-miniapp-openauth"' /app/napcat/napcat.mjs \
 && echo "[patch] qq-miniapp-openauth whitelisted"
