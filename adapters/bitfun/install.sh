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
RELAY_CLI="$REPO/ts/dist/src/relay.js"
RELAY_PROFILE="$REPO/adapters/bitfun/profile_bitfun.mjs"
[ -f "$RELAY_CLI" ] || { echo "找不到 $RELAY_CLI：先 cd ts && npm run build"; exit 1; }
[ -f "$RELAY_PROFILE" ] || { echo "找不到 $RELAY_PROFILE：请在本仓库内运行"; exit 1; }

CFG_DIR="${OPENBITFUN_CONFIG_DIR:-$HOME/.config/openbitfun/config}"
HOOKS_FILE="$CFG_DIR/hooks.json"
MODE="${1:-install}"

export HOOKS_FILE RELAY_CLI RELAY_PROFILE MODE
HOOKS_FILE="$HOOKS_FILE" MODE="$MODE" RELAY_CLI="$RELAY_CLI" RELAY_PROFILE="$RELAY_PROFILE" node - <<'JS'
const fs = require("fs");
const path = require("path");

const hooksFile = process.env.HOOKS_FILE;
const relayCli = process.env.RELAY_CLI;
const relayProfile = process.env.RELAY_PROFILE;
const mode = process.env.MODE || "install";
// 新条目标记 relay.js；旧 python 条目（relay.py）一并清掉
const MARKS = ["relay.js", "relay.py"];

let data = {};
if (fs.existsSync(hooksFile)) {
  fs.copyFileSync(hooksFile, hooksFile + ".bak-" + new Date().toISOString().slice(0, 10).replace(/-/g, ""));
  try {
    data = JSON.parse(fs.readFileSync(hooksFile, "utf-8"));
  } catch (e) {
    console.error(`现有 ${hooksFile} 不是合法 JSON（已备份），请先修复或移走：${e.message}`);
    process.exit(1);
  }
}

const hooks = (data.hooks = data.hooks || {});

function stripRelay() {
  for (const ev of Object.keys(hooks)) {
    const groups = hooks[ev] || [];
    for (const g of groups) {
      g.hooks = (g.hooks || []).filter(
        (h) => !MARKS.some((m) => (h.command || "").includes(m)),
      );
    }
    hooks[ev] = groups.filter((g) => (g.hooks || []).length);
    if (!hooks[ev].length) delete hooks[ev];
  }
}

stripRelay();
if (mode === "--uninstall") {
  fs.writeFileSync(hooksFile, JSON.stringify(data, null, 2) + "\n", "utf-8");
  console.log(`已从 ${hooksFile} 移除 session-relay 钩子条目。`);
  process.exit(0);
}

for (const [ev, hook] of [
  ["SessionStart", "session-start"],
  ["UserPromptSubmit", "user-prompt"],
  ["Stop", "stop"],
]) {
  const cmd = `RELAY_CLI='${relayCli}' node '${relayCli}' `
    + `--profile-file '${relayProfile}' hook ${hook}`;
  (hooks[ev] = hooks[ev] || []).push({
    hooks: [{ type: "command", command: cmd, timeout: 10 }],
  });
}

fs.writeFileSync(hooksFile, JSON.stringify(data, null, 2) + "\n", "utf-8");
console.log(`已写入 ${hooksFile}（SessionStart + UserPromptSubmit + Stop，--profile bitfun），原文件已备份。`);
JS

[ "$MODE" = "--uninstall" ] && exit 0

echo
echo "下一步："
echo "  1) 在被接力项目里初始化计划：对 BitFun agent 说「初始化接力计划」，"
echo "     或把 adapters/universal/SNIPPET-AGENTS.md 并入项目 AGENTS.md（推荐，协议更稳）。"
echo "  2) 无人值守链：RELAY_AGENT=bitfun bash $REPO/adapters/universal/scripts/relay-chain.sh 8"
echo "  3) 验证钩子：新开会话应看到「【会话接力】」注入；openbitfun doctor 可查钩子加载。"
