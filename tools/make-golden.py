#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""make-golden —— 用指定的 relay.py 生成黄金样本（tests/golden/）。

用法：
  python3 tools/make-golden.py <relay.py 路径> [输出目录，默认 tests/golden]

样本 = 一条完整生命周期的每一步 stdout（逐字节）+ 末态 state.json / PLAN.md 快照。
回放测试（tests/test_replay.py）用新代码重跑同一脚本并对比；时间戳会做归一化。
"""

import json
import os
import subprocess
import sys
import tempfile

RELAY = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else "core/relay.py")
OUT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else "tests/golden")

HANDOFF_MD = """# HANDOFF-01（会话 #1 → 会话 #2）
会话：sB  日期：2026-10-24  基线：test

## 一句话状态
黄金样本场景。

## 已完成（含证据）
- fixtures 目录就绪。

## 关键决策与死路
- 无。

## 下一步精确动作
- 继续测试。

## 风险与阻塞
- 无。

## 上下文指针
- 无。
"""


def base_env(tmp):
    env = dict(os.environ)
    for k in ("CLAUDE_SESSION_ID", "ZCODE_SESSION_ID", "RELAY_CLI",
              "RELAY_WRITE_GUARD", "ZCODE_PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT",
              "RELAY_PROFILE", "RELAY_NO_AUTO", "RELAY_HEADLESS",
              "PROJECT_DIR", "RELAY_PROJECT_DIR"):
        env.pop(k, None)
    env["ZCODE_PROJECT_DIR"] = tmp
    # 看板注册表指向不存在的路径：金样输出与机器上真实 Hub 解耦（确定性）
    env["RELAY_BOARD_REGISTRY"] = os.path.join(
        tempfile.gettempdir(), "relay-golden-registry.json")
    return env


def run_step(tmp, s):
    if s.get("patch_state"):
        p = os.path.join(tmp, ".relay", "state.json")
        with open(p, encoding="utf-8") as f:
            st = json.load(f)
        st.update(s["patch_state"])
        with open(p, "w", encoding="utf-8") as f:
            json.dump(st, f, ensure_ascii=False, indent=2)
        return "<<patched>>"
    if s.get("files"):
        for rel, content in s["files"].items():
            p = os.path.join(tmp, ".relay", rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "w", encoding="utf-8") as f:
                f.write(content)
        return "<<wrote files>>"
    env = base_env(tmp)
    env.update(s.get("env") or {})
    r = subprocess.run(["python3", RELAY] + s["args"], input=s.get("stdin", ""),
                       env=env, capture_output=True, text=True)
    out = r.stdout or ""
    if r.stderr.strip():
        out += "\n<<stderr>>\n" + r.stderr
    if r.returncode:
        out += f"\n<<exit {r.returncode}>>"
    return out


LIFECYCLE = [
    {"name": "ss-no-state", "args": ["hook", "session-start"],
     "stdin": '{"session_id":"sA","reason":"startup"}'},
    {"name": "init", "args": ["init", "测试计划"]},
    {"name": "ss-new", "args": ["hook", "session-start"],
     "stdin": '{"session_id":"sB","reason":"startup"}'},
    *[{"name": f"up-{i}", "args": ["hook", "user-prompt"],
       "stdin": '{"session_id":"sB","prompt":"hi"}'} for i in range(1, 9)],
    {"name": "note", "args": ["note", "发现一（黄金样本场景）"]},
    {"name": "phase-add", "args": ["phase", "add", "P1 第一步"]},
    {"name": "phase-list", "args": ["phase", "list"]},
    {"name": "digest", "args": ["digest"]},
    {"name": "handoff-write", "files": {"journal/HANDOFF-01.md": HANDOFF_MD}},
    {"name": "handoff", "args": ["handoff"]},
    {"name": "stop-broken-chain", "args": ["hook", "stop"], "stdin": '{"session_id":"sB"}'},
    {"name": "ss-next", "args": ["hook", "session-start"],
     "stdin": '{"session_id":"sC","reason":"startup"}'},
    {"name": "stop-active", "args": ["hook", "stop"], "stdin": '{"session_id":"sC"}'},
    {"name": "milestone", "args": ["milestone", "M2"]},
    {"name": "auto-off", "args": ["auto", "off"]},
    {"name": "skip", "args": ["skip"]},
    {"name": "stop-skipped", "args": ["hook", "stop"], "stdin": '{"session_id":"sB"}'},
    {"name": "complete", "args": ["complete"]},
    {"name": "stop-done", "args": ["hook", "stop"], "stdin": '{"session_id":"sD"}'},
]

NONSTRICT = [
    {"name": "init", "args": ["init", "非严格场景"]},
    {"name": "strict-off", "patch_state": {"strict_stop": False}},
    {"name": "ss", "args": ["hook", "session-start"],
     "stdin": '{"session_id":"sX","reason":"startup"}'},
    {"name": "stop-soft", "args": ["hook", "stop"], "stdin": '{"session_id":"sX"}'},
]

GUARD = [
    {"name": "init", "args": ["init", "写守卫场景"]},
    {"name": "ss", "args": ["hook", "session-start"],
     "stdin": '{"session_id":"sW","reason":"startup"}'},
    *[{"name": f"post-{i}", "args": ["hook", "post-tool"],
       "stdin": '{"session_id":"sW","tool_name":"Write"}', "env": {"RELAY_WRITE_GUARD": "1"}}
      for i in range(1, 7)],
]

LEGACY_HOOK = [  # 旧钩子入口兼容
    {"name": "init", "args": ["init", "旧接口场景"]},
    {"name": "hook-ss-legacy", "args": ["hook-session-start"],
     "stdin": '{"session_id":"sL","reason":"startup"}'},
    {"name": "hook-stop-legacy", "args": ["hook-stop"], "stdin": '{"session_id":"sL"}'},
]


def capture(tmp, steps, prefix):
    outs = {}
    for i, s in enumerate(steps):
        outs[f"{prefix}{i:02d}-{s['name']}.out"] = run_step(tmp, s)
    return outs


def main():
    os.makedirs(OUT, exist_ok=True)
    results = {}
    with tempfile.TemporaryDirectory(prefix="relay-golden-") as tmp:
        results.update(capture(tmp, LIFECYCLE, "lc-"))
        with open(os.path.join(tmp, ".relay", "state.json"), encoding="utf-8") as f:
            results["lc-state.json"] = f.read()
        with open(os.path.join(tmp, ".relay", "PLAN.md"), encoding="utf-8") as f:
            results["lc-PLAN.md"] = f.read()
    with tempfile.TemporaryDirectory(prefix="relay-golden-") as tmp:
        results.update(capture(tmp, NONSTRICT, "ns-"))
    with tempfile.TemporaryDirectory(prefix="relay-golden-") as tmp:
        results.update(capture(tmp, GUARD, "gd-"))
    with tempfile.TemporaryDirectory(prefix="relay-golden-") as tmp:
        results.update(capture(tmp, LEGACY_HOOK, "lg-"))

    for name, content in sorted(results.items()):
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
            f.write(content)
    print(f"黄金样本已写入 {OUT}（{len(results)} 份，源：{RELAY}）")


if __name__ == "__main__":
    main()
