#!/bin/sh
# 容器启动钩子：把镜像内置的额外 KiCad 库合并进挂载卷 /app/data/kicad-curated。
#
# 背景：compose 把 kicad_curated 卷挂在 /app/data/kicad-curated 上，卷一旦存在，
# 镜像里新加的库（自建模组、官方库里没有的料）不会自动出现。这里在每次启动时
# 把 /opt/kicad-curated-builtin（构建期从 data/kicad-curated 复制）同步过去。
#
# 环境变量：
#   KICAD_CURATED_SYNC=0        跳过同步
#   KICAD_CURATED_SYNC_FORCE=1  覆盖卷里同名文件（镜像版本优先；默认不覆盖，用户导入的优先）
set -e

BUILTIN=/opt/kicad-curated-builtin
TARGET=/app/data/kicad-curated

if [ "${KICAD_CURATED_SYNC:-1}" != "0" ] && [ -d "$BUILTIN" ]; then
  mkdir -p "$TARGET"
  if [ "${KICAD_CURATED_SYNC_FORCE:-0}" = "1" ]; then
    cp -a "$BUILTIN"/. "$TARGET"/ 2>/dev/null || true
  else
    # -a 保留时间戳/符号链接；-n 不覆盖已存在文件；失败不阻断启动
    cp -an "$BUILTIN"/. "$TARGET"/ 2>/dev/null || true
  fi
fi

exec "$@"
