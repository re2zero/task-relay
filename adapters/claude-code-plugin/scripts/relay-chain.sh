#!/usr/bin/env bash
# relay-chain.sh —— 无人值守链式接力（宿主可插拔，实验性）
#
# 原理：循环用「全新无头会话」推进 .relay 计划（阈值→交接→新会话→播种的闭环）。
# 每轮会话的提示词以「[relay 第N轮]」开头——多数宿主用提示词首句作会话标题，
# 因此界面会话列表里可直接辨认接力会话。
#
# 用法（在被接力项目根目录）：
#   bash relay-chain.sh [最大轮数=8]
# 选择执行宿主：
#   RELAY_AGENT=zcode   （默认）node <ZCODE_CLI> -p <提示词> --mode yolo --surface terminal --cwd <项目>
#   RELAY_AGENT=claude  claude -p <提示词>（cd 到项目目录执行）
#   RELAY_AGENT=bitfun  openbitfun exec <提示词> --auto（cd 到项目目录执行）
#   RELAY_AGENT=custom  必须提供 RELAY_AGENT_CMD 模板，{prompt}/{cwd} 为占位符，如：
#                       RELAY_AGENT_CMD='omp -p "{prompt}" --cwd "{cwd}"'
#                       （pi / omp 等宿主确认其无头调用方式后即可接入）
# 其他环境变量：
#   ZCODE_CLI（默认 /opt/ZCode/resources/glm/zcode.cjs）、CLAUDE_BIN（默认 claude）、
#   BITFUN_BIN（默认 openbitfun）、PROJECT_DIR、RELAY_PROMPT（覆盖每轮提示词正文）
# 退出条件（任一）：
#   1) .relay/PLAN.md 顶部出现退出标记：<!-- RELAY:EXIT -->（精确 HTML 注释形式）
#   2) .relay/state.json 的 status == "done"
#   3) 达到最大轮数（熔断，防死循环）
# 首次使用建议 `bash relay-chain.sh 1` 干跑一轮，确认该宿主无头会话内协议已生效。

set -euo pipefail

MAX_ROUNDS="${1:-8}"
PROJECT="${PROJECT_DIR:-$PWD}"
STATE="$PROJECT/.relay/state.json"
PLAN="$PROJECT/.relay/PLAN.md"

[ -f "$STATE" ] || { echo "[chain] 未找到 $STATE：先初始化接力计划（/relay init 或 relay.js init）"; exit 1; }

state_done() {
  node -e 'try{const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));process.exit(s.status==="done"?0:1)}catch{process.exit(1)}' "$STATE"
}

run_agent() { # $1 = 本轮完整提示词
  case "${RELAY_AGENT:-zcode}" in
    zcode)
      # --mode yolo --surface terminal 钉死全权免授权：desktop surface 会无视 yolo
      # 仍弹授权（dtk-gpui 实弹踩中）；terminal 面权限由 CLI 自判。zcode 环境无人
      # 值守首选 relay.js run（带链锁/预算熔断/看板记账），本脚本仅旧环境兼容。
      node "${ZCODE_CLI:-/opt/ZCode/resources/glm/zcode.cjs}" -p "$1" --mode yolo --surface terminal --cwd "$PROJECT"
      ;;
    claude)
      (cd "$PROJECT" && "${CLAUDE_BIN:-claude}" -p "$1")
      ;;
    bitfun)
      (cd "$PROJECT" && "${BITFUN_BIN:-openbitfun}" exec "$1" --auto)
      ;;
    custom)
      _cmd="${RELAY_AGENT_CMD:?custom 需设置 RELAY_AGENT_CMD，{prompt}/{cwd} 为占位符}"
      _cmd="${_cmd//\{prompt\}/$1}"
      _cmd="${_cmd//\{cwd\}/$PROJECT}"
      bash -c "$_cmd"
      ;;
    *)
      echo "[chain] 未知 RELAY_AGENT: ${RELAY_AGENT}（可选 zcode|claude|custom）"; exit 1
      ;;
  esac
}

ROUND_PROMPT="${RELAY_PROMPT:-先读 .relay/PLAN.md 与 .relay/journal/ 下最新交接文档，按项目接力协议继续推进当前里程碑；完成一个里程碑或判断上下文将满时，立即执行交接三步（更新 PLAN.md、写 HANDOFF 交接文档、登记）。本会话结束前必须完成交接三步。若计划已全部完成：在 .relay/PLAN.md 顶部另起一行写入退出标记（HTML 注释内写 RELAY:EXIT，形如 <!-- RELAY:EXIT -->），并把 .relay/state.json 的 status 置为 done（或运行 relay.js complete）。}"

for i in $(seq 1 "$MAX_ROUNDS"); do
  if grep -q -- '<!-- RELAY:EXIT -->' "$PLAN" 2>/dev/null; then
    echo "[chain] 检测到退出标记，计划完成，共 $((i-1)) 轮"; exit 0
  fi
  if state_done; then
    echo "[chain] state.json status=done，计划完成，共 $((i-1)) 轮"; exit 0
  fi
  echo "[chain] 第 $i/$MAX_ROUNDS 轮（宿主 ${RELAY_AGENT:-zcode}）：启动全新接力会话"
  run_agent "[relay 第${i}轮] $ROUND_PROMPT"
done

echo "[chain] 达到最大轮数 $MAX_ROUNDS，熔断停止（计划未完成，最新交接见 .relay/journal/）"
exit 2
