# 前端产物在本地打包，镜像只负责拷贝：见仓库根的 readme.md「前端本地打包 → 服务器部署」。
#   本地：cd frontend && npm ci && npm run build   → frontend/dist
#   服务器：docker compose up -d --build frontend
#
# 为什么不在镜像里构建：vite build 峰值内存约 2.5GB（@tscircuit/runframe/preview
# 单 chunk 11.8MB），2GB 内存的 ECS 会在构建阶段被 OOM 打爆。
# 构建上下文里必须已经有 frontend/dist，否则 COPY 会直接报错。

FROM nginx:stable-alpine

COPY dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
# 将 nginx PID 落到 /tmp（配合 compose 的 tmpfs），避免在旧内核 overlayfs 上
# 写 /run/nginx.pid 触发 EPERM 导致 nginx 启动失败
RUN sed -i 's#^pid .*#pid /tmp/nginx.pid;#' /etc/nginx/nginx.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
