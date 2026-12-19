FROM node:22-alpine
RUN apk add --no-cache chromium font-noto-cjk
ENV ZBIT_BROWSER_PATH=/usr/bin/chromium-browser

WORKDIR /app

# 运行时用 tsx 直接跑 TypeScript，不需要 typescript / @types（编译型校验在本地或 CI 做）
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev

COPY . .

# 构建期断言：软件固件分支（产品版本 JSON）依赖随仓库发布的生成器。
# 缺文件时打印具体缺哪个（vendor/ 未跟踪，最容易漏同步），而不是等线上第一次命中 CI-03T 才发现。
RUN missing=""; \
    for f in vendor/productjson-ts/src/index.ts \
             vendor/productjson-ts/data/capability.json \
             vendor/productjson-ts/data/enums.json \
             vendor/productjson-ts/data/acoustic_models.json \
             vendor/productjson-ts/data/columns.json \
             vendor/productjson-ts/data/iot_templates.json; do \
      [ -f "$f" ] || missing="$missing $f"; \
    done; \
    if [ -n "$missing" ]; then \
      echo "缺少文件：$missing（通常是 vendor/ 没有同步到服务器）" >&2; \
      exit 1; \
    fi; \
    mkdir -p /app/data/software/productjson /app/data/hardware

EXPOSE 3000 3012

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health >/dev/null && wget -qO- "http://localhost:${CONNECTOR_WS_PORT:-3012}/health" >/dev/null || exit 1

CMD ["npx", "tsx", "src/server.ts"]
