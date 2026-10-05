#!/usr/bin/env bash
# sync-core.sh —— 把 core/ 规范源同步进各适配器（脚本副本随仓库提交，安装流程无需构建步骤）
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
  for f in relay.py relay-chain.sh; do
    src="$ROOT/core/$f"
    dst="$ROOT/$t/scripts/$f"
    if [ "${1:-}" = "--check" ]; then
      cmp -s "$src" "$dst" || { echo "漂移: $dst"; status=1; }
    else
      mkdir -p "$(dirname "$dst")"
      cp "$src" "$dst"
      echo "同步 → ${dst#$ROOT/}"
    fi
  done
done
[ "$status" -eq 0 ] && echo "core 与各适配器一致"
exit $status
