# 带 KiCad 运行时的 app 镜像（硬件生成 / 预览用）
#
# 默认根 Dockerfile 基于 node:22-alpine，体积小，但**没有 Python / kicad-cli**，
# 因此 /api/kicad-preview/auto（Traceforge 编译 + kicad-cli 导出）无法运行，
# 前端会报「当前部署缺少硬件生成环境」。
# 这个镜像在 KiCad 9 官方镜像（Debian 12 bookworm，自带 Python 3.11 + kicad-cli）上
# 补齐 Node 22、Python venv（traceforge-pcb）与生成器，用于需要真实硬件生成的部署。
#
# 构建（在仓库根目录，镜像较大，首次构建需要联网）：
#   docker build -f deploy/kicad-app/Dockerfile -t cloud-agent-kicad .
# 或使用 compose overlay：
#   docker compose -f docker-compose.yml -f docker-compose.kicad.yml up -d --build
# 或直接执行：
#   sh deploy/up-kicad.sh

FROM kicad/kicad:9.0

# 基础镜像可能默认非 root；安装依赖与写运行时数据都需要 root
USER root
ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates curl wget gnupg python3 python3-venv python3-pip \
        fonts-noto-cjk libgl1 \
    && rm -rf /var/lib/apt/lists/*

# traceforge-pcb 要求 Python 3.11+；换基础镜像时尽早失败，而不是等 pip 报错
RUN python3 -c "import sys; assert sys.version_info >= (3, 11), 'traceforge-pcb 需要 Python 3.11+，当前 %s' % sys.version"

# Node.js 22（kicad/kicad 基础镜像里没有 Node）
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json .npmrc ./
RUN npm ci

COPY . .

# 构建期网络加速（可选）：国内服务器在 .env 里设置 PIP_INDEX_URL，compose 会作为 build args 传入。
# 放在 COPY 之后，避免改镜像源时让 apt/npm 层缓存失效、重复下载依赖。
ARG PIP_INDEX_URL=https://pypi.org/simple
ARG PIP_DEFAULT_TIMEOUT=60
ARG PIP_RETRIES=5

# Traceforge 与 Python 依赖；生成器源码在 deploy/kicad-generator
# 指定镜像源与超时/重试：国内直连 pypi.org 经常只有几 KB/s，会在下载大包时超时
RUN python3 -m venv /opt/kicad-gen-venv \
    && /opt/kicad-gen-venv/bin/pip install --no-cache-dir --disable-pip-version-check \
        --prefer-binary \
        --index-url "${PIP_INDEX_URL}" \
        --timeout "${PIP_DEFAULT_TIMEOUT}" \
        --retries "${PIP_RETRIES}" \
        -r deploy/kicad-generator/requirements.txt \
    && /opt/kicad-gen-venv/bin/python -c "import traceforge; print('traceforge ok')"

# 构建期把运行时依赖也验一遍：缺 kicad-cli / generate.py 时镜像直接构建失败
RUN kicad-cli version \
    && test -f /app/deploy/kicad-generator/generate.py \
    && mkdir -p /app/data/kicad-previews /app/data/kicad-curated \
    /app/deploy/kicad-generator/previews

# 软件固件分支（产品版本 JSON）依赖仓库里的 vendor/productjson-ts：
# 与根 Dockerfile 一样做构建期断言；缺文件时打印具体缺哪个（vendor/ 未跟踪，最容易漏同步）
RUN missing=""; \
    for f in vendor/productjson-ts/src/index.ts \
             vendor/productjson-ts/data/capability.json \
             vendor/productjson-ts/data/enums.json \
             vendor/productjson-ts/data/acoustic_models.json \
             vendor/productjson-ts/data/columns.json; do \
      [ -f "$f" ] || missing="$missing $f"; \
    done; \
    if [ -n "$missing" ]; then \
      echo "缺少文件：$missing（通常是 vendor/ 没有同步到服务器）" >&2; \
      exit 1; \
    fi; \
    mkdir -p /app/data/software/productjson

ENV NODE_ENV=production \
    PATH=/opt/kicad-gen-venv/bin:$PATH \
    KICAD_POC_DIR=/app/deploy/kicad-generator \
    KICAD_POC_PYTHON=/opt/kicad-gen-venv/bin/python \
    KICAD_CLI=/usr/bin/kicad-cli

EXPOSE 3000 3012

# 额外库（data/kicad-curated）在 compose 里被 kicad_curated 卷挂载，
# 卷已存在时镜像里的新库不会自动出现；构建期留一份内置副本，启动时由 entrypoint 合并。
RUN mkdir -p /opt/kicad-curated-builtin \
    && if [ -d data/kicad-curated ]; then cp -a data/kicad-curated/. /opt/kicad-curated-builtin/; fi

# 构建期自检：自建模组封装 1 脚方向 / 符号-封装编号不一致时构建直接失败，坏库进不了镜像。
# （SU-03T 曾因 1 脚上下镜像导致整批板子焊上去引脚全反）
RUN node scripts/check-curated-lib.mjs /opt/kicad-curated-builtin

COPY deploy/kicad-app/entrypoint.sh /usr/local/bin/kicad-entrypoint.sh
RUN chmod +x /usr/local/bin/kicad-entrypoint.sh

# 覆盖基础镜像可能自带的 CMD/ENTRYPOINT；entrypoint 先合并内置库再 exec 应用
ENTRYPOINT ["/usr/local/bin/kicad-entrypoint.sh"]
CMD ["npx", "tsx", "src/server.ts"]
