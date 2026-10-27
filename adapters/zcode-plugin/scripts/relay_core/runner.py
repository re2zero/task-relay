# -*- coding: utf-8 -*-
"""runner —— 无人值守执行闭环：轮循开无头会话，认领 → 执行 → 验收 → 熔断。

与交互式接力（会话内交接）共享同一任务账本。runner 给子会话注入
RELAY_NO_AUTO=1（排程权归 runner，防双链）与 RELAY_HEADLESS=1（简报按无头
能力降级：无 ToolSearch/跨会话读取工具，接力只走交接文件）。

--lanes N 可同时派 N 个无头会话并行认领不同任务；任务互斥由账本租约
（try_claim CAS）保证——文件域冲突要在规划期用 depends 表达。
链锁 .relay/chain.lock 保证全机同时只有一条 runner 链（防双链失控）。
"""

import json
import os
import subprocess
import sys
import time

from . import plan
from . import state as st

try:
    import fcntl
except ImportError:  # 无 fcntl 平台：链锁退化为不设防（与 state_lock 同哲学）
    fcntl = None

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

RUN_USAGE = ("用法：run [--max N] [--lanes N] [--agent zcode|claude|bitfun|custom] [--once] "
             "[--lease 分钟] [--fuse 轮数] [--project 目录]"
             "（custom 需 RELAY_AGENT_CMD，{prompt}/{cwd} 占位）")

EXIT_DONE = 0
EXIT_MAX_ROUNDS = 2
EXIT_NO_PROGRESS = 3
EXIT_CHAIN_BUSY = 4
MAX_LANES = 8


def _parse(argv):
    opts = {"max": 8, "agent": None, "once": False, "lease": 60, "fuse": 3,
            "project": None, "lanes": 1}
    i = 0
    while i < len(argv):
        a = argv[i]
        if a == "--max" and i + 1 < len(argv):
            opts["max"] = int(argv[i + 1]); i += 2
        elif a == "--lanes" and i + 1 < len(argv):
            opts["lanes"] = int(argv[i + 1]); i += 2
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
    if opts["max"] < 1 or not 1 <= opts["lanes"] <= MAX_LANES:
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


def _claim_round(round_no, lanes, lease):
    """锁内回收过期租约并为本轮认领至多 lanes 个任务。返回 (picked, all_done)。"""

    def fn(doc):
        if not doc:
            return [], False
        plan.release_stale_claims(doc, lease)
        picked = []
        while len(picked) < lanes:
            t = plan.next_actionable(doc, lease)
            if not t:
                break
            holder = f"runner-lane{len(picked) + 1}-round{round_no}"
            plan.claim_task(t, holder)
            picked.append({"id": t["id"], "title": t["title"],
                           "milestone": t.get("milestone")})
        tasks = doc.get("tasks", [])
        return picked, bool(tasks) and all(t["status"] == "done" for t in tasks)

    return plan.update_plan(fn)


def _settle_task(task_id):
    """轮后结算：shell 验收闭环；手动验收未确认则释放认领待下轮重试。"""

    def fn(doc):
        if not doc:
            return None, None
        t = plan.find_task(doc, task_id)
        if not t or t.get("status") != "doing":
            return task_id, None
        passed, _ = plan.run_verify(t, st.project_root())
        t["attempts"] = int(t.get("attempts", 0)) + 1
        t["claimed_by"] = None
        t["claimed_at"] = None
        if passed is None:
            t["status"] = "todo"
            return task_id, f"{t['id']} 为手动验收且未确认——释放认领，下轮重试（第 {t['attempts']} 次尝试）"
        t["status"] = "done" if passed else "failed"
        return task_id, f"{t['id']} 轮后验收{'通过（done）' if passed else '失败（failed）'}"

    _, msg = plan.update_plan(fn)
    if msg:
        print(f"[chain] {msg}")


def _exit_if_done(round_no):
    try:
        with open(os.path.join(st.relay_dir(), "PLAN.md"), encoding="utf-8") as f:
            if "<!-- RELAY:EXIT -->" in f.read():
                print(f"[chain] 检测到退出标记，计划完成，共 {round_no - 1} 轮")
                return EXIT_DONE
    except OSError:
        pass
    if st.load_state().get("status") == "done":
        print(f"[chain] state.json status=done，计划完成，共 {round_no - 1} 轮")
        return EXIT_DONE
    return None


def _launch(tpl, task, agent, round_no, lane_no):
    body = os.environ.get("RELAY_PROMPT") or ROUND_PROMPT_DEFAULT
    task_part = ""
    if task:
        task_part = (
            f" 本轮目标任务：{task['id']} {task['title']}"
            f"（里程碑 {task.get('milestone') or '-'}）。已为你认领；"
            f"完成即运行 task verify {task['id']}（手动验收则 task done {task['id']}），"
            '关键发现用 note "…" 落盘。'
        )
    label = f"[lane{lane_no}] " if lane_no else ""
    prompt = f"{label}[relay 第{round_no}轮] {body}{task_part}"
    cmd = tpl.replace("{prompt}", prompt).replace("{cwd}", st.project_root())
    env = dict(os.environ)
    env["RELAY_NO_AUTO"] = "1"    # 子会话别再自行排程——链条由 runner 拥有
    env["RELAY_HEADLESS"] = "1"   # 无头会话没有 ToolSearch/跨会话读取，简报按文件接力降级
    proc = subprocess.Popen(cmd, shell=True, cwd=st.project_root(), env=env)
    return proc, prompt


def cmd_run(argv, ctx=None):
    opts = _parse(argv)
    if opts["project"]:
        os.environ["RELAY_PROJECT_DIR"] = opts["project"]
    tpl, agent = _template(opts, ctx)
    max_rounds, lanes = opts["max"], opts["lanes"]

    # 链锁：全机同时只允许一条 runner 链，防交接后重复拉起双链失控
    lock_path = os.path.join(st.relay_dir(), "chain.lock")
    os.makedirs(os.path.dirname(lock_path), exist_ok=True)
    lock_f = open(lock_path, "w")
    if fcntl is not None:
        try:
            fcntl.flock(lock_f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print("[chain] 已有无人值守链在运行（chain.lock 被占），本条不启动以防双链。")
            return EXIT_CHAIN_BUSY

    multi = lanes > 1
    print(f"[chain] 执行器启动（宿主 {agent}，上限 {max_rounds} 轮，"
          f"并行 {lanes} lane，无进展熔断 {opts['fuse']} 轮）")

    prev_fp, stall = None, 0
    for i in range(1, max_rounds + 1):
        done = _exit_if_done(i)
        if done is not None:
            return done

        picked, all_done = _claim_round(i, lanes, opts["lease"])
        if all_done:
            doc = plan.load_plan()
            n = len(doc.get("tasks", []))
            print(f"[chain] 任务账本全部完成（{n}/{n} done）——计划完成")
            return EXIT_DONE

        procs = []
        for k, task in enumerate(picked, start=1):
            proc, _ = _launch(tpl, task, agent, i, k if multi else 0)
            procs.append((proc, task))
        if not picked:  # 无账本/无可认领任务：单会话纯里程碑推进轮
            proc, _ = _launch(tpl, None, agent, i, 0)
            procs.append((proc, None))
        label = "；".join(f"{t['id']} {t['title']}" for _, t in procs if t) or "（无任务，里程碑推进）"
        print(f"[chain] 第 {i}/{max_rounds} 轮（宿主 {agent}，{len(procs)} 会话）：{label}")
        t0 = time.time()
        for proc, _ in procs:
            proc.wait()
        for proc, task in procs:
            _append_run({"round": i, "ts": st.now_iso(), "agent": agent,
                         "task": task["id"] if task else None, "exit": proc.returncode,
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
