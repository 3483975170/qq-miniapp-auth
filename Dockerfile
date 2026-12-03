FROM node:20-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    BRIDGE_HOST=127.0.0.1 \
    BRIDGE_PORT=9010

WORKDIR /app

# 先装依赖，利用层缓存：只有 lockfile 变化才重新 npm ci
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY start-all.js ./
COPY src ./src

# 注意：保持 root 运行。自愈触发目录 /trigger 由宿主机 bind mount 进来，
# 通常是 root 属主；改成 node 用户会写不进去，扫码自愈会静默失效。
RUN mkdir -p /trigger

EXPOSE 8787

CMD ["node", "start-all.js"]
