#!/usr/bin/env sh
# 用带 KiCad 的 app 镜像构建并启动（仓库根目录执行，或 sh deploy/up-kicad.sh）。
#
# 默认根 Dockerfile 基于 node:22-alpine，没有 Python / kicad-cli，硬件生成会报
# 「未找到 KiCad 生成器 Python 环境」。这个脚本切换到 deploy/kicad-app/Dockerfile：
#   kicad/kicad:9.0 + Node 22 + Python venv(traceforge-pcb) + kicad-cli
#
# 首次构建镜像明显更大、需要联网（Docker Hub / npm / PyPI），请留足磁盘与时间。
set -eu

cd "$(dirname "$0")/.."

exec docker compose \
  -f docker-compose.yml \
  -f docker-compose.kicad.yml \
  up -d --build "$@"
