#!/usr/bin/env bash
# relay-chain.sh —— 无人值守链式接力的兼容入口（0.6 起逻辑并入 relay.py run / runner.py）。
#
# 用法不变：
#   bash relay-chain.sh [最大轮数=8]
#   RELAY_AGENT=zcode|claude|bitfun|custom  RELAY_AGENT_CMD='…{prompt}…{cwd}…'  RELAY_PROMPT='…'
# 以上环境变量语义照旧，由执行器解释；新增能力（任务认领、验收闭环、无进展熔断、
# runs.jsonl 日志、--once/--lease/--fuse/--project）见 `python3 relay.py run --help`。
#
# 0.6 起每轮提示词按任务账本动态生成（当前任务 + 验收要求），执行器给子会话
# 注入 RELAY_NO_AUTO=1——无头链的排程权归 runner，防止双链失控。
set -euo pipefail
exec python3 "$(cd "$(dirname "$0")" && pwd)/relay.py" run "$@"
