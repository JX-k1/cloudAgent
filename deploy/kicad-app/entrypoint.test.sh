#!/bin/sh
# entrypoint.sh 的同步语义自测：内容不同 → 镜像覆盖；只在卷里 → 保留；SYNC=0 → 跳过。
# 跑法：sh deploy/kicad-app/entrypoint.test.sh     （需要 sh + sha256sum，Linux/macOS/Git Bash）
set -eu

BASE=$(mktemp -d)
trap 'rm -rf "$BASE"' EXIT
BUILTIN="$BASE/builtin"
TARGET="$BASE/target"
mkdir -p "$BUILTIN/ci03t.pretty" "$TARGET/ci03t.pretty"
echo "new-lib" > "$BUILTIN/ci03t.kicad_sym"
echo "new-fp" > "$BUILTIN/ci03t.pretty/CI-03T.kicad_mod"
echo "old-lib" > "$TARGET/ci03t.kicad_sym"          # 旧内容，应被覆盖
echo "old-fp" > "$TARGET/ci03t.pretty/CI-03T.kicad_mod"  # 旧内容，应被覆盖
echo "user-lib" > "$TARGET/huaqiu_user.kicad_sym"   # 只在卷里，应保留

# 生成测试副本（替换写死的路径），不改动仓库里的 entrypoint
sed -e "s#^BUILTIN=.*#BUILTIN=$BUILTIN#" -e "s#^TARGET=.*#TARGET=$TARGET#" \
  "$(dirname "$0")/entrypoint.sh" > "$BASE/entrypoint.test.sh"
chmod +x "$BASE/entrypoint.test.sh"

fail() { echo "FAIL: $*" >&2; exit 1; }

echo "--- 1) 默认：按内容同步（镜像为准）---"
KICAD_CURATED_SYNC=1 sh "$BASE/entrypoint.test.sh" true
[ "$(cat "$TARGET/ci03t.kicad_sym")" = "new-lib" ] || fail "默认模式应覆盖旧文件"
[ "$(cat "$TARGET/ci03t.pretty/CI-03T.kicad_mod")" = "new-fp" ] || fail "默认模式应覆盖旧封装"
[ "$(cat "$TARGET/huaqiu_user.kicad_sym")" = "user-lib" ] || fail "用户导入的文件不能删"
echo "ok：旧文件已更新，用户文件保留"

echo "--- 2) 内容已一致：不重复拷贝 ---"
KICAD_CURATED_SYNC=1 sh "$BASE/entrypoint.test.sh" true
[ "$(cat "$TARGET/ci03t.kicad_sym")" = "new-lib" ] || fail "第二次同步不应改动内容"
echo "ok"

echo "--- 3) FORCE=1：内容相同也重拷（兼容旧配置）---"
KICAD_CURATED_SYNC_FORCE=1 sh "$BASE/entrypoint.test.sh" true
[ "$(cat "$TARGET/ci03t.kicad_sym")" = "new-lib" ] || fail "FORCE 模式内容应保持镜像版本"
echo "ok"

echo "--- 4) SYNC=0：完全不动卷 ---"
echo "old-lib" > "$TARGET/ci03t.kicad_sym"
KICAD_CURATED_SYNC=0 sh "$BASE/entrypoint.test.sh" true
[ "$(cat "$TARGET/ci03t.kicad_sym")" = "old-lib" ] || fail "SYNC=0 时不应改动卷"
echo "ok"

echo "--- 5) 坏库自检：1 脚镜像应被拦下 ---"
# 用仓库里的真实库 + 一份镜像版做端到端校验（需要 node）
if command -v node >/dev/null 2>&1; then
  CHECK="$BASE/curated"
  mkdir -p "$CHECK"
  cp -a "$(dirname "$0")/../../data/kicad-curated/." "$CHECK"/
  BLIB="$CHECK/su03t.pretty/SU-03T.kicad_mod"
  sed -i 's/(pad "1" smd roundrect (at -7.5 -8)/(pad "1" smd roundrect (at -7.5 8)/' "$BLIB"
  if node "$(dirname "$0")/../../scripts/check-curated-lib.mjs" "$CHECK" >/dev/null 2>&1; then
    fail "镜像版封装应被自检拦下"
  fi
  echo "ok：坏库被拦下"
else
  echo "skip：没有 node"
fi

echo "OK"
