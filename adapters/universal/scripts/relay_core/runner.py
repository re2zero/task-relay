# -*- coding: utf-8 -*-
"""runner —— 无人值守执行闭环：轮循开无头会话，认领 → 执行 → 验收 → 熔断。

与交互式自动接力（宿主调度器 cron-tool）共享同一任务账本。runner 给子会话
注入 RELAY_NO_AUTO=1：无头链的排程权归 runner，避免模型在无头会话里再排程
造成双链失控。
"""

import json
import os
import subprocess
import sys
import time

from . import plan
from . import state as st

ROUND_PROMPT_DEFAULT = (
    "先读 .relay/PLAN.md 与 .relay/journal/ 下最新交接文档，按项目接力协议继续推进当前里程碑；"
    "完成一个里程碑或判断上下文将满时，立即执行交接三步（更新 PLAN.md、写 HANDOFF 交接文档、登记）。"
    "本会话结束前必须完成交接三步。若计划已全部完成：在 .relay/PLAN.md 顶部另起一行写入退出标记"
    "（HTML 注释内写 RELAY:EXIT，形如 <!-- RELAY:EXIT -->），并把 .relay/state.json 的 status 置为 done"
    "（或运行 relay.py complete）。"
)

# 无头开新会话贴提示词的预设（与各宿主 profile 的 headless_cmd 一致）
PRESETS = {
    "zcode": 'node "${ZCODE_CLI:-/opt/ZCode/resources/glm/zcode.cjs}" -p "{prompt}" --cwd "{cwd}"',
    "claude": 'cd "{cwd}" && "${CLAUDE_BIN:-claude}" -p "{prompt}"',
    "bitfun": 'cd "{cwd}" && "${BITFUN_BIN:-openbitfun}" exec "{prompt}" --auto',
}

RUN_USAGE = ("用法：run [--max N] [--agent zcode|claude|bitfun|custom] [--once] "
             "[--lease 分钟] [--fuse 轮数] [--project 目录]"
             "（custom 需 RELAY_AGENT_CMD，{prompt}/{cwd} 占位）")

EXIT_DONE = 0
EXIT_MAX_ROUNDS = 2
EXIT_NO_PROGRESS = 3


def _parse(argv):
    opts = {"max": 8, "agent": None, "once": False, "lease": 60, "fuse": 3, "project": None}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--max" and i + 1 < len(argv):
            opts["max"] = int(argv[i + 1]); i += 2
        elif a == "--agent" and i + 1 < len(argv):
            opts["agent"] = argv[i + 1]; i += 2
        elif a == "--once":
            opts["once"] = True; i += 1
        elif a == "--lease" and i + 1 < len(argv):
            opts["lease"] = int(argv[i + 1]); i += 2
        elif a == "--fuse" and i + 1 < len(argv):
            opts["fuse"] = int(argv[i + 1]); i += 2
        elif a == "--project" and i + 1 < len(argv):
            opts["project"] = argv[i + 1]; i += 2
        elif a.isdigit():
            opts["max"] = int(a); i += 1  # 兼容 relay-chain.sh 的位置参数
        else:
            sys.exit(RUN_USAGE)
    if opts["max"] < 1:
        sys.exit(RUN_USAGE)
    return opts


def _template(opts, ctx):
    prof = (ctx or {}).get("profile")
    prof_name = prof.name if prof else None
    agent = (opts["agent"] or os.environ.get("RELAY_AGENT")
             or (prof_name if prof_name in PRESETS else None) or "zcode")
    tpl = os.environ.get("RELAY_AGENT_CMD") or PRESETS.get(agent)
    if not tpl:
        sys.exit(f"未知 RELAY_AGENT: {agent}（可选 {'|'.join(sorted(PRESETS))}|custom）")
    return tpl, agent


def _fingerprint(state, doc):
    """无进展指纹：只看任务状态、当前里程碑与计划状态（时间戳/租约不参与）。"""
    tasks = {t["id"]: t["status"] for t in (doc or {}).get("tasks", [])}
    return json.dumps({"tasks": tasks, "ms": (state or {}).get("current_milestone"),
                       "status": (state or {}).get("status")}, sort_keys=True)


def _append_run(rec):
    path = os.path.join(st.relay_dir(), "runs.jsonl")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def _settle_task(task_id):
    """轮后结算：shell 验收闭环；手动验收未确认则释放认领待下轮重试。"""
    doc = plan.load_plan()
    if not doc:
        return
    t = plan.find_task(doc, task_id)
    if not t or t.get("status") != "doing":
        return
    passed, _ = plan.run_verify(t, st.project_root())
    t["attempts"] = int(t.get("attempts", 0)) + 1
    t["claimed_by"] = None
    t["claimed_at"] = None
    if passed is None:
        t["status"] = "todo"
        print(f"[chain] {t['id']} 为手动验收且未确认——释放认领，下轮重试（第 {t['attempts']} 次尝试）")
    else:
        t["status"] = "done" if passed else "failed"
        print(f"[chain] {t['id']} 轮后验收{'通过（done）' if passed else '失败（failed）'}")
    plan.save_plan(doc)


def cmd_run(argv, ctx=None):
    opts = _parse(argv)
    if opts["project"]:
        os.environ["RELAY_PROJECT_DIR"] = opts["project"]
    tpl, agent = _template(opts, ctx)
    max_rounds = opts["max"]
    print(f"[chain] 执行器启动（宿主 {agent}，上限 {max_rounds} 轮，无进展熔断 {opts['fuse']} 轮）")

    prev_fp, stall = None, 0
    for i in range(1, max_rounds + 1):
        try:
            with open(os.path.join(st.relay_dir(), "PLAN.md"), encoding="utf-8") as f:
                if "<!-- RELAY:EXIT -->" in f.read():
                    print(f"[chain] 检测到退出标记，计划完成，共 {i - 1} 轮")
                    return EXIT_DONE
        except OSError:
            pass
        state = st.load_state()
        if state.get("status") == "done":
            print(f"[chain] state.json status=done，计划完成，共 {i - 1} 轮")
            return EXIT_DONE

        doc = plan.load_plan()
        task = None
        if doc:
            plan.release_stale_claims(doc, opts["lease"])
            task = plan.next_actionable(doc, opts["lease"])
            if task:
                plan.claim_task(task, f"runner-round-{i}")
            plan.save_plan(doc)
            tasks = doc.get("tasks", [])
            if tasks and all(t["status"] == "done" for t in tasks):
                print(f"[chain] 任务账本全部完成（{len(tasks)}/{len(tasks)} done）——计划完成")
                return EXIT_DONE

        body = os.environ.get("RELAY_PROMPT") or ROUND_PROMPT_DEFAULT
        task_part = ""
        if task:
            task_part = (
                f" 本轮目标任务：{task['id']} {task['title']}"
                f"（里程碑 {task.get('milestone') or '-'}）。已为你认领；"
                f"完成即运行 task verify {task['id']}（手动验收则 task done {task['id']}），"
                '关键发现用 note "…" 落盘。'
            )
        prompt = f"[relay 第{i}轮] {body}{task_part}"
        cmd = tpl.replace("{prompt}", prompt).replace("{cwd}", st.project_root())
        label = f"：{task['id']} {task['title']}" if task else ""
        print(f"[chain] 第 {i}/{max_rounds} 轮（宿主 {agent}）{label}")
        t0 = time.time()
        env = dict(os.environ)
        env["RELAY_NO_AUTO"] = "1"  # 子会话别再自行排程——链条由 runner 拥有
        rc = subprocess.call(cmd, shell=True, cwd=st.project_root(), env=env)
        _append_run({"round": i, "ts": st.now_iso(), "agent": agent,
                     "task": task["id"] if task else None, "exit": rc,
                     "secs": round(time.time() - t0, 1)})

        if task:
            _settle_task(task["id"])

        state = st.load_state()
        fp = _fingerprint(state, plan.load_plan())
        if fp == prev_fp:
            stall += 1
            print(f"[chain] 无进展第 {stall}/{opts['fuse']} 轮")
        else:
            stall, prev_fp = 0, fp
        if stall >= opts["fuse"]:
            print(f"[chain] 连续 {stall} 轮无进展，熔断停止"
                  "（任务账本无变化，最新交接见 .relay/journal/）")
            return EXIT_NO_PROGRESS
        if opts["once"]:
            print("[chain] --once 单轮执行完毕")
            return EXIT_DONE

    print(f"[chain] 达到最大轮数 {max_rounds}，熔断停止（计划未完成，最新交接见 .relay/journal/）")
    return EXIT_MAX_ROUNDS
