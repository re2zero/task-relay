#!/usr/bin/env bash
# sync-core.sh —— 把 core/ 规范源同步进各适配器（整目录复制，安装流程无需构建步骤）。
#                 各适配器的 profile_<host>.py 是适配器私有文件，不参与同步、不会被覆盖。
# 用法: bash tools/sync-core.sh          同步
#       bash tools/sync-core.sh --check  仅校验漂移（CI），有差异退出 1
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGETS=(
  "adapters/zcode-plugin"
  "adapters/claude-code-plugin"
  "adapters/universal"
)
status=0
for t in "${TARGETS[@]}"; do
  src="$ROOT/core/relay.py"
  dst="$ROOT/$t/scripts/relay.py"
  if [ "${1:-}" = "--check" ]; then
    cmp -s "$src" "$dst" || { echo "漂移: $dst"; status=1; }
    if ! diff -r -x '__pycache__' -x '*.pyc' "$ROOT/core/relay_core" "$ROOT/$t/scripts/relay_core" >/dev/null 2>&1; then
      echo "漂移: $t/scripts/relay_core/"; status=1
    fi
  else
    mkdir -p "$ROOT/$t/scripts"
    cp "$src" "$dst"
    rm -rf "$ROOT/$t/scripts/relay_core"
    cp -R "$ROOT/core/relay_core" "$ROOT/$t/scripts/relay_core"
    find "$ROOT/$t/scripts/relay_core" -name __pycache__ -type d -exec rm -rf {} + 2>/dev/null || true
    echo "同步 → $t/scripts/（relay.py + relay_core/）"
  fi
done
[ "$status" -eq 0 ] && echo "core 与各适配器一致"
exit $status
