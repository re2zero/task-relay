#!/usr/bin/env bash
# session-relay 端到端演练（T10）
#
# 在 mktemp 临时 relay-lab 里跑完整流水线，绝不动仓库数据、绝不拉起真实宿主会话：
#   1) init → task add（verify/deliver/cleanup）→ task lint
#   2) run --max（RELAY_AGENT=custom + mock agent）→ 验收/看板/runs.jsonl
#   3) 失败结算（failed）与预算累计
#   4) 权限策略闸：PreToolUse / PermissionRequest 的 deny 白名单与放行边界
#   5) handoff 登记（state.json）
#   6) watchdog：status / dry-run 判活 / 真实拉链 / 额度用尽 ALERT / reset
#   7) 自清理并打印汇总；任一断言失败即退出非零（验收命令带 pipefail，尾管道不吞失败）
#
# 用法：bash tests/e2e_pipeline.sh（0.10.0 起仅 TS 引擎；E2E_ENGINE 同义）
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="${1:-${E2E_ENGINE:-ts}}"
case "$ENGINE" in
    ts) RELAY_CMD=(node "$ROOT/ts/dist/src/relay.js") ;;
    *) printf '未知引擎：%s（0.10.0 起仅 ts，python 内核已退役）\n' "$ENGINE" >&2; exit 1 ;;
esac
LAB="$(mktemp -d "${TMPDIR:-/tmp}/relay-e2e.XXXXXX")"
PASS=0
SPAWNED_PID=""

cleanup() {
    if [[ -n "$SPAWNED_PID" ]]; then
        kill -9 -- "-$SPAWNED_PID" 2>/dev/null || true
    fi
    cd / 2>/dev/null || true
    rm -rf "$LAB"
}
trap cleanup EXIT

ok() { PASS=$((PASS + 1)); printf '  [PASS] %s\n' "$1"; }
die() { printf '  [FAIL] %s\n' "$1" >&2; exit 1; }

# 断言 $1 字面包含 $2；$3 是断言名
has() { grep -qF -- "$2" <<<"$1" || die "$3（输出未见：$2）"; ok "$3"; }

# 所有 relay 调用都钉死到临时 lab（覆盖宿主注入的 ZCODE/CLAUDE_PROJECT_DIR），
# 并清掉本会话的 session id，保证演练可重复。
relay() {
    env -u CLAUDE_SESSION_ID -u ZCODE_SESSION_ID \
        RELAY_PROJECT_DIR="$LAB" ZCODE_PROJECT_DIR="$LAB" \
        CLAUDE_PROJECT_DIR="$LAB" PROJECT_DIR="$LAB" \
        "${RELAY_CMD[@]}" "$@"
}

plan_status() {
    node -e 'const d=require(process.argv[1]);
console.log(d.tasks.find(t=>t.id===process.argv[2]).status)' \
        "$LAB/.relay/plan.json" "$1"
}

budget() {
    node -e 'const d=require(process.argv[1]);
console.log((d.budget||{})[process.argv[2]]||0)' \
        "$LAB/.relay/plan.json" "$1"
}

wait_chain_idle() {
    local i
    for i in $(seq 1 100); do
        if relay watchdog status 2>/dev/null | grep -qF '链锁：空闲'; then
            return 0
        fi
        sleep 0.1
    done
    return 1
}

cd "$LAB"

echo "== [1/7] 初始化与任务账本 =="
relay init "E2E 演练" >/dev/null
[[ -f "$LAB/.relay/state.json" ]] || die "init 未生成 state.json"
ok "init 生成 .relay/state.json"

cat > "$LAB/mock-agent.sh" <<'MOCK'
#!/usr/bin/env bash
# E2E mock agent：只按提示词里的任务标题做确定性动作；不联网、不起真实会话。
case "${RELAY_PROMPT:-}" in
  *第二件产物*) printf 'second artifact\n' > artifact2.txt ;;
  *生成产物*)   printf 'first artifact\n'  > artifact.txt ;;
esac
exit 0
MOCK
chmod +x "$LAB/mock-agent.sh"

relay task add "生成产物" --m M1 --verify "test -f artifact.txt" \
    --deliver artifact.txt --cleanup "true" >/dev/null
relay task add "第二件产物" --m M1 --verify "test -f artifact2.txt" \
    --deliver artifact2.txt --cleanup "true" >/dev/null
out="$(relay task lint)" || die "task lint 报错：$out"
has "$out" "0 个错误" "task lint 0 错误"

echo "== [2/7] 无人值守 run（mock agent）=="
export RELAY_AGENT=custom
export RELAY_AGENT_CMD="bash '$LAB/mock-agent.sh'"
set +e
out="$(relay run --max 4 --fuse 2)"
rc=$?
set -e
[[ $rc -eq 0 ]] || die "run 应退出 0（实际 $rc）：$out"
has "$out" "任务账本全部完成" "run 全部完成退出 0"
[[ "$(plan_status T1)" == "done" ]] || die "T1 未置 done（$(plan_status T1)）"
ok "T1 验收通过 → done"
[[ "$(plan_status T2)" == "done" ]] || die "T2 未置 done（$(plan_status T2)）"
ok "T2 验收通过 → done"
[[ -f "$LAB/artifact.txt" && -f "$LAB/artifact2.txt" ]] \
    || die "mock agent 未产出交付物"
ok "mock agent 产出交付物"
[[ "$(wc -l < "$LAB/.relay/runs.jsonl")" -ge 2 ]] || die "runs.jsonl 轮次不足"
has "$(cat "$LAB/.relay/runs.jsonl")" '"task": "T1"' "runs.jsonl 记录逐轮任务"
has "$(cat "$LAB/.relay/board.md")" "2/2 done（100%）" "board.md 已刷新"
grep -qF "<html" "$LAB/.relay/board.html" || die "board.html 未生成"
ok "board.html 已生成"

echo "== [3/7] 失败结算与预算累计 =="
relay task add "失败验收" --m M1 --verify "test -f never.txt" >/dev/null
set +e
out="$(relay run --max 1 --fuse 1)"
rc=$?
set -e
[[ $rc -eq 2 ]] || die "单轮 run 达到轮数上限应退出 2（实际 $rc）：$out"
[[ "$(plan_status T3)" == "failed" ]] || die "T3 未置 failed（$(plan_status T3)）"
ok "验收失败 → failed"
has "$(cat "$LAB/.relay/board.md")" "失败验收" "看板可见失败任务"
used="$(budget used_rounds)"
[[ "$used" -ge 3 ]] || die "budget.used_rounds 累计异常：$used"
ok "budget.used_rounds=$used 跨轮累计"

echo "== [4/7] 权限策略闸 =="
out=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"rm -rf /"}}' \
    | relay hook pre-tool)
has "$out" '"permissionDecision": "deny"' "PreToolUse 拦截 rm -rf /"
out=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"sudo rm -rf ~/data"}}' \
    | relay hook permission)
has "$out" '"behavior": "deny"' "PermissionRequest 拦截 sudo rm"
out=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"git push --force origin main"}}' \
    | relay hook pre-tool)
has "$out" '"permissionDecision": "deny"' "PreToolUse 拦截 git push --force"
out=$(printf '%s' '{"tool_name":"Bash","tool_input":{"command":"rm -rf .relay/work/T1/"}}' \
    | relay hook pre-tool)
[[ -z "$out" ]] || die "相对 .relay/work 清理应放行（输出：$out）"
ok "相对 .relay/work 清理放行"
out=$(printf '%s' '{"tool_name":"Write","tool_input":{"command":"rm -rf /"}}' \
    | relay hook pre-tool)
[[ -z "$out" ]] || die "非 shell 工具不应被 guard 拦截（输出：$out）"
ok "非 shell 工具不误拦"

echo "== [5/7] 交接登记 =="
mkdir -p "$LAB/.relay/journal"
cat > "$LAB/.relay/journal/HANDOFF-001.md" <<'EOF'
# HANDOFF-001（E2E 演练）
会话：mock  日期：E2E  基线：临时 relay-lab

## 一句话状态
演练占位交接文档。
EOF
export RELAY_NO_AUTO=1
out="$(relay handoff)"
has "$out" "交接已登记" "handoff 登记"
node -e 'const s=require(process.argv[1]).sessions.at(-1);
process.exit(s.status==="done"&&(s.handoff||"").endsWith("HANDOFF-001.md")?0:1)' \
    "$LAB/.relay/state.json" || die "state.json 未记录交接文档"
ok "state.json 记录交接文档"

echo "== [6/7] watchdog 判活 / 拉链 / ALERT / reset =="
out="$(relay watchdog status)"
has "$out" "watchdog 状态" "watchdog status"
has "$out" "链锁：空闲" "链锁空闲判定"

rm -f "$LAB/.relay/heartbeat"
out="$(relay watchdog check --dry-run)"
has "$out" "将拉起链条" "心跳超龄 dry-run 判定拉链"
[[ "$(budget used_restarts)" == "0" ]] || die "dry-run 不应消耗重启计数"
ok "dry-run 不消耗重启计数"

cat > "$LAB/.relay/config.json" <<'JSON'
{
  "watchdog": {
    "heartbeat_stale_secs": 0,
    "check_interval_secs": 300,
    "launch_args": ["run", "--max", "1"]
  }
}
JSON
rm -f "$LAB/.relay/heartbeat"
out="$(relay watchdog check)"
has "$out" "已拉起链条" "watchdog 真实拉链"
has "$out" "1/3" "重启计数 1/3"
SPAWNED_PID=$(sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' <<<"$out" | head -1)
[[ "$(budget used_restarts)" == "1" ]] || die "重启计数未落账"
ok "budget.used_restarts=1"
has "$(cat "$LAB/.relay/watchdog.log")" "拉起链条" "watchdog.log 留痕"
wait_chain_idle || die "拉起的 mock 链未在 10s 内结束"
ok "拉起的 mock 链已结束"

relay watchdog reset >/dev/null
node -e 'const fs=require("fs");const p=process.argv[1];
const d=JSON.parse(fs.readFileSync(p,"utf-8"));
d.budget=d.budget||{};d.budget.max_restarts=3;d.budget.used_restarts=3;
fs.writeFileSync(p,JSON.stringify(d,null,2))' "$LAB/.relay/plan.json"
rm -f "$LAB/.relay/heartbeat"
out="$(relay watchdog check)"
has "$out" "ALERT" "重启额度用尽 → ALERT"
[[ -f "$LAB/.relay/ALERT.md" ]] || die "ALERT.md 未生成"
has "$(cat "$LAB/.relay/ALERT.md")" "max_restarts=3" "ALERT.md 内容"
first_alert="$(cat "$LAB/.relay/ALERT.md")"
relay watchdog check >/dev/null
[[ "$(cat "$LAB/.relay/ALERT.md")" == "$first_alert" ]] || die "ALERT 应幂等"
ok "ALERT 幂等（不重复改写）"
out="$(relay watchdog reset)"
has "$out" "watchdog 已重置" "watchdog reset"
[[ ! -e "$LAB/.relay/ALERT.md" ]] || die "reset 未删除 ALERT.md"
[[ "$(budget used_restarts)" == "0" ]] || die "reset 未清零重启计数"
ok "reset 清 ALERT 与重启计数"

out="$(relay watchdog install --dry-run)"
has "$out" "OnUnitActiveSec=5min" "watchdog install dry-run 生成 timer"
has "$out" "Environment=PATH=" "unit 携带 PATH（node 解析）"

echo "== [7/7] 演练完成 =="
printf '\nE2E 结果（引擎 %s）：%d 项通过，0 失败（临时 lab 已自清理）\n' "$ENGINE" "$PASS"
