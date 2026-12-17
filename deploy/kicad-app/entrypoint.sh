#!/bin/sh
# 容器启动钩子：把镜像内置的 KiCad 额外库同步进挂载卷 /app/data/kicad-curated，并做启动自检。
#
# 设计原则：**镜像 = 唯一事实来源，卷 = 缓存**。
#
# 旧实现用 `cp -an`（只补缺失文件），后果是镜像里修正过的封装永远进不了已存在的卷：
# SU-03T 封装 1 脚被上下镜像（焊上去引脚全反）就是这样在线上活下来的。现在按内容比较：
#   - 卷里没有                     → 拷贝
#   - 两边都有但内容不同           → 以镜像为准覆盖，并打印一行 [kicad-curated] updated 日志
#   - 只在卷里有（运行时导入的器件）→ 保留，不删
# 同步完再跑一次库自检（1 脚方向 / 引脚编号），不通过直接拒绝启动，避免再生成错板子。
#
# 环境变量：
#   KICAD_CURATED_SYNC=0        跳过同步（完全手动管理）
#   KICAD_CURATED_CHECK=0       跳过启动自检
#   KICAD_CURATED_SYNC_FORCE=1  兼容旧配置：内容相同也重拷（一般不需要）
set -e

BUILTIN=/opt/kicad-curated-builtin
TARGET=/app/data/kicad-curated
CHECKER=/app/scripts/check-curated-lib.mjs

log() { echo "[kicad-curated] $*"; }

file_hash() {
  sha256sum "$1" 2>/dev/null | cut -d' ' -f1
}

sync_builtin() {
  [ -d "$BUILTIN" ] || return 0
  mkdir -p "$TARGET"
  ( cd "$BUILTIN" && find . -type f ) | while IFS= read -r rel; do
    rel=${rel#./}
    src="$BUILTIN/$rel"
    dst="$TARGET/$rel"
    if [ -f "$dst" ] && [ "${KICAD_CURATED_SYNC_FORCE:-0}" != "1" ]; then
      if [ "$(file_hash "$src")" = "$(file_hash "$dst")" ]; then
        continue
      fi
    fi
    mkdir -p "$(dirname "$dst")"
    cp -p "$src" "$dst"
    log "updated $rel"
  done
}

check_curated() {
  if [ "${KICAD_CURATED_CHECK:-1}" = "0" ]; then
    return 0
  fi
  if [ ! -f "$CHECKER" ]; then
    return 0
  fi
  if ! command -v node >/dev/null 2>&1; then
    log "WARN: 找不到 node，跳过库自检"
    return 0
  fi
  if ! node "$CHECKER" "$TARGET"; then
    log "ERROR: 自建模组库自检失败（1 脚方向 / 引脚编号不一致）"
    log "       多数情况是镜像内置库就是反的：修 data/kicad-curated 后重建镜像。"
    log "       确认无误时可 KICAD_CURATED_CHECK=0 临时跳过。"
    exit 1
  fi
}

if [ "${KICAD_CURATED_SYNC:-1}" != "0" ]; then
  sync_builtin
fi

check_curated

exec "$@"
