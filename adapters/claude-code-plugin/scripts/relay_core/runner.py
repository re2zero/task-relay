# -*- coding: utf-8 -*-
"""runner —— 无人值守执行闭环：轮循开无头会话，认领 → 执行 → 验收 → 熔断。

与交互式接力（会话内交接）共享同一任务账本。runner 给子会话注入
RELAY_NO_AUTO=1（排程权归 runner，防双链）与 RELAY_HEADLESS=1（简报按无头
能力降级：无 ToolSearch/跨会话读取工具，接力只走交接文件）。

--lanes N 可同时派 N 个无头会话并行认领不同任务；任务互斥由账本租约
（try_claim CAS）保证——文件域冲突要在规划期用 depends 表达。
链锁 .relay/chain.lock 保证全机同时只有一条 runner 链（防双链失控）。

L1 自愈（T3）：
- 轮级超时：每轮每个子会话 ``wait(timeout)``，超时杀整个进程组；默认 30m，
  ``.relay/config.json`` 的 ``runner.round_timeout_secs`` 覆盖。
- 崩溃分离计数：超时/异常终止（负返回码）记入任务 ``crash_count``，与无进展
  熔断（stall）各算各的——崩溃轮不推进 stall；连续崩溃轮退避 30s→2m→5m
  （``runner.backoff_secs`` 覆盖），单任务累计崩溃 >2 → blocked + 后续轮绕行。
- 心跳：每轮结束 touch ``.relay/heartbeat``（L2 watchdog 的确定性判据）。
- 预算熔断：每轮在账本 ``budget.used_rounds`` 记一次消耗（跨链持久，watchdog
  重启不清零）；``used_rounds >= budget.max_rounds`` → EXIT_BUDGET，优先于
  stall 熔断判定。
"""

import json
import os
import signal
import subprocess
import sys
import time

from . import audit, board, constitution, plan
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
             "（custom 需 RELAY_AGENT_CMD，{prompt}/{cwd} 占位；轮超时/崩溃退避可在 "
             ".relay/config.json 的 runner.round_timeout_secs / runner.backoff_secs 覆盖）")

EXIT_DONE = 0
EXIT_MAX_ROUNDS = 2
EXIT_NO_PROGRESS = 3
EXIT_CHAIN_BUSY = 4
EXIT_BUDGET = 5
MAX_LANES = 8
ROUND_TIMEOUT_DEFAULT = 1800      # 轮级超时（秒）：子会话最长跑多久
BACKOFF_DEFAULT = (30, 120, 300)  # 连续崩溃轮的退避（秒），按崩溃轮次递增
MAX_TASK_CRASHES = 2              # 单任务 crash_count 超过此值 → blocked + 绕行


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


# --------------------------------------------------------------------------- #
# L1 自愈：配置 / 心跳 / 超时杀进程组 / 崩溃计数 / 预算                        #
# --------------------------------------------------------------------------- #

def _runner_cfg():
    """读 .relay/config.json 的 runner 段；缺失/损坏按空配置（内置缺省生效）。"""
    path = os.path.join(st.relay_dir(), "config.json")
    try:
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return {}
    runner = cfg.get("runner") if isinstance(cfg, dict) else None
    return runner if isinstance(runner, dict) else {}


def _positive_number(value, default):
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if num > 0 else default


def _round_timeout(cfg):
    return _positive_number(cfg.get("round_timeout_secs"), ROUND_TIMEOUT_DEFAULT)


def _backoff_schedule(cfg):
    """崩溃退避序列；非列表/全非法时退回缺省 30s→2m→5m。"""
    raw = cfg.get("backoff_secs")
    if not isinstance(raw, list):
        return BACKOFF_DEFAULT
    secs = []
    for x in raw:
        try:
            n = float(x)
        except (TypeError, ValueError):
            continue
        if n >= 0:
            secs.append(n)
    return tuple(secs) or BACKOFF_DEFAULT


def _heartbeat_touch():
    """L2 watchdog 的确定性信号：只 touch mtime，失败不阻断链条。"""
    path = os.path.join(st.relay_dir(), "heartbeat")
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "a", encoding="utf-8"):
            pass
        os.utime(path, None)
    except OSError:
        pass


def _kill_tree(proc):
    """杀整个进程组（子会话可能再起子进程），极端情况下退化为杀单进程。"""
    if os.name == "posix":
        try:
            pgid = os.getpgid(proc.pid)
            if pgid != os.getpgid(0):   # 兜底：绝不误杀 runner 自己所在的组
                os.killpg(pgid, signal.SIGKILL)
                return
        except OSError:
            pass
    try:
        proc.kill()
    except OSError:
        pass


def _wait_proc(proc, timeout):
    """等一轮子会话；返回 (exit 记录, 是否崩溃)。

    exit 记录：正常退出为返回码，超时杀进程组记 ``"timeout"``。
    崩溃 = 超时或异常终止（负返回码 = 被信号杀死）——与运行了但没干活的
    stall 分开计数，崩溃不推进 stall 熔断。
    """
    try:
        rc = proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        _kill_tree(proc)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        return "timeout", True
    return rc, rc < 0


def _crash_task(task_id, exit_rec):
    """崩溃结算：计数 + 释放认领；累计崩溃超限 → blocked（后续轮自然绕行）。

    退避由轮循环统一做（按连续崩溃轮次，而不是单任务）。
    """
    reason = "轮超时" if exit_rec == "timeout" else f"异常退出（{exit_rec}）"

    def fn(doc):
        if not doc:
            return None
        t = plan.find_task(doc, task_id)
        if not t or t.get("status") != "doing":
            return None
        t["crash_count"] = int(t.get("crash_count", 0)) + 1
        t["claimed_by"] = None
        t["claimed_at"] = None
        t["updated"] = st.now_iso()
        n = t["crash_count"]
        if n > MAX_TASK_CRASHES:
            t["status"] = "blocked"
            return (f"{t['id']} {reason}，累计崩溃 {n} 次——标记 blocked 绕行；"
                    f"排查后用 task todo {t['id']} 重新入列")
        t["status"] = "todo"
        return f"{t['id']} {reason}——累计崩溃 {n}/{MAX_TASK_CRASHES + 1}，释放认领待重试"

    msg = plan.update_plan(fn)
    if msg:
        print(f"[chain] {msg}")


def _budget_state():
    """(已用轮数, 上限) 或 None（无账本）。used_rounds 跨链持久，watchdog 重启不清零。"""
    doc = plan.load_plan()
    if not doc:
        return None
    b = doc.get("budget") or {}
    try:
        used = int(b.get("used_rounds", 0) or 0)
        cap = int(b.get("max_rounds", plan.DEFAULT_BUDGET["max_rounds"]))
    except (TypeError, ValueError):
        used, cap = 0, plan.DEFAULT_BUDGET["max_rounds"]
    return used, cap


def _bump_budget():
    """锁内记一轮预算消耗，返回 (used, cap)；无账本返回 None（无预算上限）。"""

    def fn(doc):
        if not doc:
            return None
        b = doc.setdefault("budget", {})
        b["used_rounds"] = int(b.get("used_rounds", 0) or 0) + 1
        try:
            cap = int(b.get("max_rounds", plan.DEFAULT_BUDGET["max_rounds"]))
        except (TypeError, ValueError):
            cap = plan.DEFAULT_BUDGET["max_rounds"]
        return b["used_rounds"], cap

    return plan.update_plan(fn)


def _budget_exhausted(tag):
    state = _budget_state()
    if state and state[1] > 0 and state[0] >= state[1]:
        print(f"[chain] 预算熔断（{tag}）：已执行 {state[0]} 轮 "
              f">= budget.max_rounds={state[1]}，停止（调整账本预算或改计划）")
        return True
    return False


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
            if int(t.get("crash_count", 0)) > MAX_TASK_CRASHES:
                # 只有人工 task todo 重开才能让 blocked 任务回到 todo：清零崩溃计数再入列
                t["crash_count"] = 0
            holder = f"runner-lane{len(picked) + 1}-round{round_no}"
            plan.claim_task(t, holder)
            picked.append({"id": t["id"], "title": t["title"],
                           "milestone": t.get("milestone")})
        tasks = doc.get("tasks", [])
        return picked, bool(tasks) and all(t["status"] == "done" for t in tasks)

    return plan.update_plan(fn)


def _run_audit_round(task_id, tpl, agent, timeout, round_no):
    """起一轮独立审计会话并读结论文件；无有效结论 = FAIL（确定性，不猜）。

    审计轮随所在 runner 轮计入预算（不额外 bump）；结论落
    `.relay/audit/<id>-N.md`，判定只看首行 PASS/FAIL。
    """
    audit_round = audit.start_round(task_id)
    if audit_round is None:
        return "fail", "审计轮启动失败：任务已不在账本"
    doc = plan.load_plan() or {}
    task = plan.find_task(doc, task_id) or {}
    prompt = audit.build_prompt(task, constitution.checklist(),
                                audit.git_dirty(st.project_root()), audit_round)
    started = time.time()
    exit_rec = audit.run_session(prompt, tpl, agent, timeout)
    verdict, notes, path = audit.read_conclusion(task_id, audit_round)
    if verdict is None:
        verdict = "fail"
        notes = (notes + "\n" if notes else "") + \
            f"审计会话未产出有效结论（exit={exit_rec}），视为未放行（期望 {path}）"
    _append_run({"round": round_no, "ts": st.now_iso(), "agent": agent or "",
                 "task": task_id, "exit": exit_rec,
                 "secs": round(time.time() - started, 1), "kind": "audit",
                 "audit_round": audit_round, "verdict": verdict})
    print(f"[chain] {task_id} 审计第 {audit_round} 轮：{verdict.upper()}"
          f"（exit={exit_rec}，{round(time.time() - started, 1):g}s）")
    return verdict, notes


def _settle_task(task_id, tpl=None, agent=None, timeout=None, round_no=None):
    """轮后结算：verify → 审计（audit.enabled 时）→ done/打回；done 尾检 cleanup+裸文件。

    验收命令在账本锁外执行（命令可能回调 relay.py，持锁跑子进程会自锁死）；
    审计会话同样在锁外起，结论文件读完后回锁内结算。
    """
    doc = plan.load_plan()
    if not doc:
        return
    t = plan.find_task(doc, task_id)
    if not t or t.get("status") != "doing":
        return
    passed, _ = plan.run_verify(t, st.project_root())
    result = t.get("result")

    verdict, audit_notes = None, ""
    if bool(passed) and tpl and audit.enabled():
        if (t.get("audit") or {}).get("status") == "pass":
            verdict = "pass"   # 手动重审已放行，不再重复审计
        else:
            verdict, audit_notes = _run_audit_round(task_id, tpl, agent, timeout, round_no)

    def fn(doc):
        if not doc:
            return None, None
        t2 = plan.find_task(doc, task_id)
        if not t2 or t2.get("status") != "doing":
            return task_id, None
        t2["attempts"] = int(t2.get("attempts", 0)) + 1
        t2["claimed_by"] = None
        t2["claimed_at"] = None
        if result is not None:
            t2["result"] = result
        if passed is None:
            t2["status"] = "todo"
            return task_id, f"{t2['id']} 为手动验收且未确认——释放认领，下轮重试（第 {t2['attempts']} 次尝试）"
        if not passed:
            t2["status"] = "failed"
            return task_id, f"{t2['id']} 轮后验收失败（failed）"
        if verdict is not None:
            status = audit.apply(t2, verdict, audit_notes)
            rounds = int((t2.get("audit") or {}).get("rounds", 0))
            msg = f"{t2['id']} 审计{'通过' if verdict == 'pass' else '打回'}（第 {rounds} 轮）→ {status}"
            if status == "todo":
                msg += "，意见已注入下轮开场简报"
            elif status == "blocked":
                msg += "，已写 .relay/ALERT.md"
            return task_id, msg
        t2["status"] = "done"
        return task_id, f"{t2['id']} 轮后验收通过（done）"

    _, msg = plan.update_plan(fn)
    if msg:
        print(f"[chain] {msg}")
    doc = plan.load_plan()
    t2 = plan.find_task(doc, task_id) if doc else None
    if t2 and t2.get("status") == "done":
        audit.done_tail(t2)   # done 结算尾巴：cleanup + 裸文件报告（确定性）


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


def _inject_placeholder(tpl, name, var):
    """把 {name} 收敛成带引号的变量引用；先吃掉占位符两侧的引号。

    ``"{prompt}"`` 直接替换成 ``"${RELAY_PROMPT}"``（若只替换花括号，会得到
    ``""${RELAY_PROMPT}""``——中间是未加引号的展开，仍会被分词）。
    """
    for q in ('"', "'"):
        tpl = tpl.replace(f"{q}{{{name}}}{q}", f'"${{{var}}}"')
    return tpl.replace("{" + name + "}", f'"${{{var}}}"')


def render_agent_cmd(tpl, prompt, cwd):
    """把 {prompt}/{cwd} 展开为 shell 安全的变量引用；返回 (cmd, extra_env)。

    提示词/路径不进命令行：任务标题、审计意见、宪法条目里的 ``$``、反引号、
    引号、反斜杠都会原样作为单个 argv 传给宿主 CLI。占位符加不加引号、
    单引号还是双引号包裹都收敛为 ``"${RELAY_PROMPT}"`` 一个词。
    """
    cmd = _inject_placeholder(tpl, "prompt", "RELAY_PROMPT")
    cmd = _inject_placeholder(cmd, "cwd", "RELAY_CWD")
    return cmd, {"RELAY_PROMPT": prompt, "RELAY_CWD": cwd}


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
        audit_notes = ((task.get("audit") or {}).get("notes") or "").strip()
        if (task.get("audit") or {}).get("status") == "fail" and audit_notes:
            task_part += (" 上轮审计打回意见（必须逐条整改并自检）："
                          + plan.clip(audit_notes, 400))
    label = f"[lane{lane_no}] " if lane_no else ""
    prompt = f"{label}[relay 第{round_no}轮] {body}{task_part}"
    cmd, extra_env = render_agent_cmd(tpl, prompt, st.project_root())
    env = dict(os.environ)
    env.update(extra_env)
    env["RELAY_NO_AUTO"] = "1"    # 子会话别再自行排程——链条由 runner 拥有
    env["RELAY_HEADLESS"] = "1"   # 无头会话没有 ToolSearch/跨会话读取，简报按文件接力降级
    proc = subprocess.Popen(cmd, shell=True, cwd=st.project_root(), env=env,
                            start_new_session=(os.name == "posix"))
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

    cfg = _runner_cfg()
    timeout = _round_timeout(cfg)
    backoff = _backoff_schedule(cfg)

    multi = lanes > 1
    print(f"[chain] 执行器启动（宿主 {agent}，上限 {max_rounds} 轮，"
          f"并行 {lanes} lane，无进展熔断 {opts['fuse']} 轮，轮超时 {timeout:g}s）")
    _heartbeat_touch()

    prev_fp, stall, crash_streak = None, 0, 0
    for i in range(1, max_rounds + 1):
        done = _exit_if_done(i)
        if done is not None:
            return done
        if _budget_exhausted("启动前"):
            return EXIT_BUDGET

        picked, all_done = _claim_round(i, lanes, opts["lease"])
        if all_done:
            doc = plan.load_plan()
            n = len(doc.get("tasks", []))
            print(f"[chain] 任务账本全部完成（{n}/{n} done）——计划完成")
            return EXIT_DONE

        procs = []
        for k, task in enumerate(picked, start=1):
            proc, _ = _launch(tpl, task, agent, i, k if multi else 0)
            procs.append({"proc": proc, "task": task, "exit": None, "crash": False})
        if not picked:  # 无账本/无可认领任务：单会话纯里程碑推进轮
            proc, _ = _launch(tpl, None, agent, i, 0)
            procs.append({"proc": proc, "task": None, "exit": None, "crash": False})
        label = ("；".join(f"{it['task']['id']} {it['task']['title']}"
                           for it in procs if it["task"]) or "（无任务，里程碑推进）")
        print(f"[chain] 第 {i}/{max_rounds} 轮（宿主 {agent}，{len(procs)} 会话）：{label}")

        t0 = time.time()
        crashed = 0
        for item in procs:
            item["exit"], item["crash"] = _wait_proc(item["proc"], timeout)
            if item["crash"]:
                crashed += 1
        for item in procs:
            task = item["task"]
            _append_run({"round": i, "ts": st.now_iso(), "agent": agent,
                         "task": task["id"] if task else None, "exit": item["exit"],
                         "secs": round(time.time() - t0, 1)})
            if not task:
                continue
            if item["crash"]:
                _crash_task(task["id"], item["exit"])
            else:
                _settle_task(task["id"], tpl, agent, timeout, i)
        board.refresh()      # 结算侧刷新看板（失败不阻断）
        _heartbeat_touch()   # 每轮结束 touch 心跳，L2 watchdog 以此判活

        budget = _bump_budget()
        if budget and budget[1] > 0 and budget[0] >= budget[1]:
            print(f"[chain] 预算熔断（轮尾）：已执行 {budget[0]} 轮 "
                  f">= budget.max_rounds={budget[1]}，停止（调整账本预算或改计划）")
            return EXIT_BUDGET   # 预算熔断优先于 stall 熔断判断

        state = st.load_state()
        fp = _fingerprint(state, plan.load_plan())
        progressed = fp != prev_fp
        if progressed:
            prev_fp = fp
        if crashed:
            crash_streak += 1
            print(f"[chain] 本轮 {crashed} 个会话崩溃（连续第 {crash_streak} 轮）"
                  "——崩溃独立计数，不计入无进展熔断")
            # 崩溃轮跳过 stall 判断：崩溃有 crash_count/blocked 上限兜底
        else:
            crash_streak = 0
            if progressed:
                stall = 0
            else:
                stall += 1
                print(f"[chain] 无进展第 {stall}/{opts['fuse']} 轮")
            if stall >= opts["fuse"]:
                print(f"[chain] 连续 {stall} 轮无进展，熔断停止"
                      "（任务账本无变化，最新交接见 .relay/journal/）")
                return EXIT_NO_PROGRESS
        if opts["once"]:
            print("[chain] --once 单轮执行完毕")
            return EXIT_DONE
        if crashed and i < max_rounds and backoff:
            delay = backoff[min(crash_streak, len(backoff)) - 1]
            if delay > 0:
                print(f"[chain] 崩溃退避 {delay:g}s 后进入第 {i + 1} 轮")
                time.sleep(delay)

    print(f"[chain] 达到最大轮数 {max_rounds}，熔断停止（计划未完成，最新交接见 .relay/journal/）")
    return EXIT_MAX_ROUNDS
