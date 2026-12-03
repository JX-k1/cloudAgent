FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY . .

EXPOSE 3000 3011 3012

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -qO- http://localhost:3000/api/health >/dev/null && wget -qO- "http://localhost:${CONNECTOR_WS_PORT:-3012}/health" >/dev/null || exit 1

CMD ["npx", "tsx", "src/server.ts"]
