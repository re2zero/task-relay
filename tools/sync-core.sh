#!/usr/bin/env bash
# sync-core.sh —— 把 TS 构建产物（ts/dist/src）同步进各适配器 scripts/。
#                 0.10.0 起规范实现是 TypeScript：先 `npm --prefix ts run build` 再同步；
#                 安装流程无需构建（适配器里是已编译的零依赖 JS）。
#                 各适配器的 profile_<host>.mjs / relay-mcp.mjs / package.json
#                 （"type":"module"，node<22 解析 ESM 必需）是适配器侧文件，
#                 不参与同步、不会被覆盖；python 旧内核（relay.py + relay_core/）同步时清除。
# 用法: bash tools/sync-core.sh          同步
#       bash tools/sync-core.sh --check  仅校验漂移（CI），有差异退出 1
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/ts/dist/src"
TARGETS=(
  "adapters/zcode-plugin/scripts"
  "adapters/claude-code-plugin/scripts"
  "adapters/universal/scripts"
)
[ -d "$DIST" ] || { echo "缺 $DIST：先 cd ts && npm run build" >&2; exit 1; }
status=0
for t in "${TARGETS[@]}"; do
  dst="$ROOT/$t"
  if [ "${1:-}" = "--check" ]; then
    # 只比同步产物（scripts/ 里还有适配器私有的 relay-mcp.mjs / profile_*.mjs / relay-chain.sh）
    cmp -s "$DIST/relay.js" "$dst/relay.js" || { echo "漂移: $t/relay.js"; status=1; }
    if ! diff -r -x '*.map' "$DIST/relay_core" "$dst/relay_core" >/dev/null 2>&1; then
      echo "漂移: $t/relay_core/"; status=1
    fi
  else
    mkdir -p "$dst"
    # python 旧内核退役：同步即清除
    rm -rf "$dst/relay.py" "$dst/relay_core"
    cp -R "$DIST/." "$dst/"
    chmod +x "$dst/relay.js"
    echo "同步 → $t/（relay.js + relay_core/，TS 构建产物）"
  fi
done
[ "$status" -eq 0 ] && echo "ts/dist/src 与各适配器一致"
exit $status
