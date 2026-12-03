#!/usr/bin/env sh
# 检查 app 容器里的硬件生成环境（Python venv + traceforge + kicad-cli + generate.py）。
# 用法：sh deploy/check-kicad.sh
set -eu

cd "$(dirname "$0")/.."

COMPOSE="docker compose -f docker-compose.yml -f docker-compose.kicad.yml"

$COMPOSE exec -T app sh -s <<'EOS'
set -e
PY="${KICAD_POC_PYTHON:-python3}"
echo "== Python =="
"$PY" -V
echo "== traceforge =="
"$PY" -c 'import traceforge, importlib.metadata as m; print("traceforge-pcb", m.version("traceforge-pcb"))'
echo "== kicad-cli =="
"${KICAD_CLI:-kicad-cli}" version
echo "== generate.py =="
ls -l "${KICAD_POC_DIR:-/app/deploy/kicad-generator}/generate.py"
EOS

echo
echo "环境正常。若页面仍提示缺失，确认是用 overlay 重建了 app："
echo "  docker compose -f docker-compose.yml -f docker-compose.kicad.yml up -d --build app"
