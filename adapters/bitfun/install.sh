#!/usr/bin/env bash
# install.sh —— 把 session-relay 安装进 OpenBitFun（BitFun）
#
# 动作：把 SessionStart（开场注入）与 Stop（收尾拦回）钩子写入 BitFun 的
#       用户级 hooks.json（项目级钩子默认关闭，用户级默认启用）。
# 用法：
#   bash install.sh              安装/升级（幂等：先清本插件的旧条目再写入）
#   bash install.sh --uninstall  仅移除本插件的钩子条目
# 环境：
#   OPENBITFUN_CONFIG_DIR  覆盖配置目录（默认 ~/.config/openbitfun/config）
set -euo pipefail

REPO="$(cd "$(dirname "$0")/../.." && pwd)"
RELAY_CLI="$REPO/core/relay.py"
RELAY_PROFILE="$REPO/adapters/bitfun/profile_bitfun.py"
[ -f "$RELAY_CLI" ] || { echo "找不到 $RELAY_CLI：请在本仓库内运行"; exit 1; }
[ -f "$RELAY_PROFILE" ] || { echo "找不到 $RELAY_PROFILE：请在本仓库内运行"; exit 1; }

CFG_DIR="${OPENBITFUN_CONFIG_DIR:-$HOME/.config/openbitfun/config}"
HOOKS_FILE="$CFG_DIR/hooks.json"
MODE="${1:-install}"

export HOOKS_FILE RELAY_CLI RELAY_PROFILE MODE
HOOKS_FILE="$HOOKS_FILE" MODE="$MODE" RELAY_CLI="$RELAY_CLI" RELAY_PROFILE="$RELAY_PROFILE" python3 - <<'PY'
import json, os, shutil, sys, time

hooks_file = os.environ["HOOKS_FILE"]
relay_cli = os.environ["RELAY_CLI"]
relay_profile = os.environ["RELAY_PROFILE"]
mode = os.environ.get("MODE", "install")
MARK = "relay.py"

data = {}
if os.path.exists(hooks_file):
    shutil.copy2(hooks_file, hooks_file + ".bak-" + time.strftime("%Y%m%d%H%M%S"))
    try:
        with open(hooks_file, "r", encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        sys.exit(f"现有 {hooks_file} 不是合法 JSON（已备份），请先修复或移走：{e}")

hooks = data.setdefault("hooks", {})

def strip_relay():
    for ev in list(hooks.keys()):
        groups = hooks.get(ev) or []
        for g in groups:
            g["hooks"] = [h for h in g.get("hooks", [])
                          if MARK not in (h.get("command") or "")]
        hooks[ev] = [g for g in groups if g.get("hooks")]
        if not hooks[ev]:
            hooks.pop(ev)

strip_relay()
if mode == "--uninstall":
    with open(hooks_file, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")
    print(f"已从 {hooks_file} 移除 session-relay 钩子条目。")
    sys.exit(0)

for ev, hook in (
    ("SessionStart", "session-start"),
    ("UserPromptSubmit", "user-prompt"),
    ("Stop", "stop"),
):
    cmd = (f"RELAY_CLI='{relay_cli}' python3 '{relay_cli}' "
           f"--profile-file '{relay_profile}' hook {hook}")
    hooks.setdefault(ev, []).append(
        {"hooks": [{"type": "command", "command": cmd, "timeout": 10}]}
    )

with open(hooks_file, "w", encoding="utf-8") as f:
    json.dump(data, f, ensure_ascii=False, indent=2)
    f.write("\n")
print(f"已写入 {hooks_file}（SessionStart + UserPromptSubmit + Stop，--profile bitfun），原文件已备份。")
PY

[ "$MODE" = "--uninstall" ] && exit 0

echo
echo "下一步："
echo "  1) 在被接力项目里初始化计划：对 BitFun agent 说「初始化接力计划」，"
echo "     或把 adapters/universal/SNIPPET-AGENTS.md 并入项目 AGENTS.md（推荐，协议更稳）。"
echo "  2) 无人值守链：RELAY_AGENT=bitfun bash $REPO/core/relay-chain.sh 8"
echo "  3) 验证钩子：新开会话应看到「【会话接力】」注入；openbitfun doctor 可查钩子加载。"
