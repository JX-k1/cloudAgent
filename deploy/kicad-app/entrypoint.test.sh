#!/bin/sh
set -e

BASE=$(mktemp -d)
BUILTIN="$BASE/builtin"
TARGET="$BASE/target"
mkdir -p "$BUILTIN/ci03t.pretty" "$TARGET/ci03t.pretty"
echo "new-lib" > "$BUILTIN/ci03t.kicad_sym"
echo "new-fp" > "$BUILTIN/ci03t.pretty/CI-03T.kicad_mod"
echo "old-lib" > "$TARGET/ci03t.kicad_sym"
echo "user-lib" > "$TARGET/huaqiu_user.kicad_sym"

# 生成测试副本（替换写死的路径），不改动仓库里的 entrypoint
sed -e "s#^BUILTIN=.*#BUILTIN=$BUILTIN#" -e "s#^TARGET=.*#TARGET=$TARGET#" \
  "$(dirname "$0")/entrypoint.sh" > "$BASE/entrypoint.test.sh"
chmod +x "$BASE/entrypoint.test.sh"

echo "--- 默认（不覆盖）---"
KICAD_CURATED_SYNC=1 sh "$BASE/entrypoint.test.sh" true
echo "ci03t.kicad_sym = $(cat "$TARGET/ci03t.kicad_sym")"
echo "fp exists = $([ -f "$TARGET/ci03t.pretty/CI-03T.kicad_mod" ] && echo yes || echo no)"
echo "user file = $(cat "$TARGET/huaqiu_user.kicad_sym")"

echo "--- FORCE=1（覆盖镜像版本）---"
KICAD_CURATED_SYNC_FORCE=1 sh "$BASE/entrypoint.test.sh" true
echo "ci03t.kicad_sym = $(cat "$TARGET/ci03t.kicad_sym")"

echo "--- SYNC=0（跳过）---"
echo "old-lib" > "$TARGET/ci03t.kicad_sym"
KICAD_CURATED_SYNC=0 sh "$BASE/entrypoint.test.sh" true
echo "ci03t.kicad_sym = $(cat "$TARGET/ci03t.kicad_sym")"

rm -rf "$BASE"
echo "OK"
