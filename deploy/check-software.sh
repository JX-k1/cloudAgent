#!/usr/bin/env sh
# 检查 app 容器里的软件固件分支（产品版本 JSON）环境：
# 生成器文件、分支配置、产物目录是否可写、平台账号是否齐全。
#
# 用法：
#   sh deploy/check-software.sh                          # 默认 compose（纯 API 镜像）
#   COMPOSE_OVERLAY=kicad sh deploy/check-software.sh    # 带 KiCad overlay 的部署
set -eu

cd "$(dirname "$0")/.."

if [ "${COMPOSE_OVERLAY:-}" = "kicad" ]; then
  COMPOSE="docker compose -f docker-compose.yml -f docker-compose.kicad.yml"
else
  COMPOSE="docker compose"
fi

echo "== 生成器文件 =="
file_ok=1
$COMPOSE exec -T app sh -s <<'EOS' || file_ok=0
set -u
missing=0
for f in vendor/productjson-ts/src/index.ts \
         vendor/productjson-ts/data/capability.json \
         vendor/productjson-ts/data/enums.json \
         vendor/productjson-ts/data/acoustic_models.json \
         vendor/productjson-ts/data/columns.json; do
  if [ -f "$f" ]; then
    echo "  ok $f"
  else
    echo "  MISSING $f"
    missing=1
  fi
done
# 可选：扩展模组字典（SU-03T / SU-23T / SU-63T / CI-95Cx / CI-73Tx）；缺失时只剩 CI-03T
if [ -f src/software/productjson/modules/productjson-modules.json ]; then
  echo "  ok src/software/productjson/modules/productjson-modules.json"
else
  echo "  WARN 缺少 src/software/productjson/modules/productjson-modules.json（只支持 CI-03T）"
fi
# 可选：小程序产品模板快照（SU-63T 默认开小程序用）；缺失时 SU-63T 不写 iot 配置
if [ -f vendor/productjson-ts/data/iot_templates.json ]; then
  echo "  ok vendor/productjson-ts/data/iot_templates.json"
else
  echo "  WARN 缺少 vendor/productjson-ts/data/iot_templates.json（SU-63T 不会带小程序控件）"
fi
exit $missing
EOS

echo
echo "== 分支状态 =="
status_ok=1
$COMPOSE exec -T app npx tsx scripts/software-status.ts || status_ok=0

echo
if [ "$file_ok" = "0" ] || [ "$status_ok" = "0" ]; then
  echo "检查未通过。常见原因："
  echo "  * 部署时漏同步 vendor/（只传了 src/）→ 补上后重新构建：$COMPOSE up -d --build app"
  echo "  * 产物目录不可写 → 确认 software_data 卷挂在 /app/data/software"
  echo "  * 分支被后台关闭（mode=off）时生成器不可用属于预期"
  exit 1
fi

echo "检查通过。"
