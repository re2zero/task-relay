# -*- coding: utf-8 -*-
"""cli —— relay.py 的人读子命令：init/status/note/phase/task/handoff/auto/…"""

import glob
import os
import re
import sys
import urllib.parse

from . import board, brief, findings, plan, spec, watchdog
from . import state as st
from .capabilities import schedule_mode

TASK_USAGE = ('用法：task <add|list|lint|done|blocked|todo|claim|verify> …\n'
              '  add "标题" [--m M2] [--verify "命令"] [--depends T1,T2]'
              ' [--deliver 路径,...] [--cleanup "命令"]\n'
              '  lint  规划期静态检查：依赖环/未知依赖/无验收/交付路径交集/粒度')


def _hint(ctx):
    return (ctx or {}).get("hint") or "relay.py"


def _caps(ctx):
    return (ctx or {}).get("caps")


def latest_handoff_file():
    files = sorted(glob.glob(os.path.join(st.relay_dir(), "journal", "HANDOFF-*.md")))
    return files[-1] if files else None


def cmd_init(argv, ctx=None):
    d = st.relay_dir()
    name = argv[0] if argv else os.path.basename(st.project_root())
    if os.path.exists(st.state_path()):
        print(f"已存在 {st.state_path()}，无需重复初始化。当前状态：")
        return cmd_status([], ctx)
    os.makedirs(os.path.join(d, "journal"), exist_ok=True)
    plan_file = os.path.join(d, "PLAN.md")
    if not os.path.exists(plan_file):
        with open(plan_file, "w", encoding="utf-8") as f:
            f.write(plan.PLAN_TEMPLATE.format(name=name, date=st.now_iso()[:10]))
    state = {
        "version": 1,
        "project": name,
        "created": st.now_iso(),
        "updated": st.now_iso(),
        "status": "active",
        "strict_stop": True,
        "auto_relay": True,
        "auto_relay_delay": 2,
        "pending_auto_relay": False,
        "current_milestone": "M1",
        "sessions": [],
    }
    st.save_state(state)
    print(f"""接力已初始化：{d}
  PLAN.md    —— 把模板里的目标、里程碑、验收标准填成真话，再开始干活
  state.json —— 会话账本（strict_stop:true 表示会话结束未交接时会被 Stop 钩子拦下提醒）

接下来按 session-relay 技能的协议工作；会话收尾务必执行「交接三步」。
关闭强提醒：把 state.json 的 strict_stop 改为 false，或 {_hint(ctx)} skip。""")


def cmd_new(argv, ctx=None):
    """建立变更包 + 规划期账本：/relay new "<目标>" [--name x] [--force]。"""
    name, force, pos, i = None, False, [], 0
    while i < len(argv):
        a = argv[i]
        if a == "--name" and i + 1 < len(argv):
            name = argv[i + 1]
            i += 2
        elif a == "--force":
            force = True
            i += 1
        else:
            pos.append(a)
            i += 1
    goal = " ".join(pos).strip()
    if not goal:
        sys.exit('用法：new "<目标>" [--name <变更包名>] [--force]')
    if not os.path.exists(st.state_path()):
        cmd_init([os.path.basename(st.project_root())], ctx)
    try:
        info = spec.new_plan(goal, name=name, force=force)
    except spec.SpecError as e:
        sys.exit(str(e))
    print(f"""变更包已建立：{info['spec']}（阶段 {info['stage']}，门1/门2 待批）
  新建：{', '.join(info['created']) or '（无）'}""")
    if info["kept"]:
        print(f"  保留已有（不覆盖）：{', '.join(info['kept'])}")
    print(f"宪法：{info['constitution']}"
          f"{'（新建）' if info['constitution_created'] else '（沿用已有）'}")
    print("澄清问题清单：")
    for n, q in enumerate(spec.CLARIFY_QUESTIONS, 1):
        print(f"  {n}. {q}")
    print(f"下一步：逐条答完 proposal.md → python3 {_hint(ctx)} approve proposal"
          f"（人工）→ 写 design.md + task add 建计划 → approve plan（人工）")
    board.refresh()


def cmd_approve(argv, ctx=None):
    """人工放行门禁：approve proposal|plan。"""
    if len(argv) != 1 or argv[0] not in spec.GATES:
        sys.exit("用法：approve proposal|plan")
    try:
        info = spec.approve(argv[0])
    except spec.SpecError as e:
        sys.exit(str(e))
    if info["gate"] == "proposal":
        print(f"门1（proposal）已批准：阶段 {info['from']} → {info['to']}。\n"
              "下一步：完善 design.md，用 task add 建立任务账本并跑 task lint，"
              "再由负责人 approve plan 过门2。")
    else:
        print(f"门2（plan）已批准：阶段 {info['from']} → {info['to']}。\n"
              f"可起无人值守链：python3 {_hint(ctx)} run --lanes 2")
    board.refresh()


def cmd_archive(argv, ctx=None):
    """全任务 done 后归档变更包与账本。"""
    try:
        info = spec.archive()
    except spec.SpecError as e:
        sys.exit(str(e))
    print(f"已归档 → {info['dest']}\n收录：{', '.join(info['copied'])}")
    board.refresh()


def cmd_board(argv, ctx=None):
    """看板（账本的只读投影）：board 渲染三件套；start/stop/status 管理 Hub 守护服务。

    board                渲染 board.{md,html,json}
    board start          守护化启动 Hub（多项目总览+?p=切换），贴出可点击 URL
    board stop           停止 Hub 守护（防呆：校验进程身份）
    board status         Hub 存活状态与 URL
    board serve [--port] 单项目前台服务（测试/手动用）
    """
    hint = _hint(ctx)
    sub = argv[0] if argv else ""
    if sub == "start":
        board.render()
        reg, fresh = board.hub_start()
        url = f"http://127.0.0.1:{reg['port']}/board.html"
        p = st.load_state().get("project") or os.path.basename(st.project_root())
        deep = f"{url}?p={urllib.parse.quote(str(p))}"
        if fresh:
            print(f"看板 Hub 已启动（多项目总览+单项目切换）：\n  总览：{url}\n"
                  f"  本项目：{deep}\n停止：python3 {hint} board stop")
        else:
            print(f"看板 Hub 已在运行：\n  总览：{url}\n  本项目：{deep}")
        return
    if sub == "stop":
        print("看板 Hub 已停止" if board.hub_stop() else "看板 Hub 未在运行")
        return
    if sub == "status":
        reg = board.hub_registry()
        if reg:
            print(f"看板 Hub 运行中：http://127.0.0.1:{reg['port']}/board.html"
                  f"（pid {reg['pid']}）\n停止：python3 {hint} board stop")
        else:
            print("看板 Hub 未在运行（board start 启动）")
        return
    if sub == "serve":
        opts = dict(zip(argv[1::2], argv[2::2]))
        port = int(opts.get("--port", 8766))
        host = opts.get("--host", "127.0.0.1")
        board.render()
        print(f"单项目看板服务：http://{host}:{port}/board.html（Ctrl-C 停止）")
        board.serve_single(host, port, os.path.abspath(st.relay_dir()))
        return
    try:
        md, html = board.render()
    except OSError as e:
        sys.exit(f"看板渲染失败：{e}")
    print(f"看板已渲染：\n  {md}\n  {html}\n  {os.path.join(st.relay_dir(), 'board.json')}\n"
          f"活看板：python3 {hint} board start（守护化，自动多项目总览）")


def cmd_watchdog(argv, ctx=None):
    """L2 监护人（check/install/uninstall/status/reset），逻辑见 watchdog.py。"""
    return watchdog.cmd_watchdog(argv, ctx)


def cmd_status(argv, ctx=None):
    state = st.load_state()
    lines = [
        f"项目：{state.get('project')}  状态：{state.get('status')}  当前里程碑：{state.get('current_milestone')}",
        f"严格交接（strict_stop）：{state.get('strict_stop')}",
        "会话账本：",
    ]
    for s in state.get("sessions", []):
        h = s.get("handoff") or "-"
        lines.append(
            f"  #{s['n']}  {s['session_id'][:28]:<28} {s['status']:<8} 交接:{h}"
        )
    last = st.last_done_session(state)
    if last:
        lines.append(f"最新交接：{last['handoff']}（会话 {last['session_id']}）")
    doc = plan.load_plan()
    if doc and doc.get("tasks"):
        done = sum(1 for t in doc["tasks"] if t["status"] == "done")
        lines.append(f"任务账本：{done}/{len(doc['tasks'])} 完成（relay.py task list 查看）")
    if doc and doc.get("stage"):
        gates = doc.get("gates") or {}
        lines.append(f"计划阶段：{doc['stage']}（门1 {gates.get('proposal', '-')}，"
                     f"门2 {gates.get('plan', '-')}）")
    print("\n".join(lines))


def cmd_milestone(argv, ctx=None):
    if not argv:
        sys.exit("用法：milestone M2")

    def _set(state):
        state["current_milestone"] = argv[0]
        doc = plan.load_plan()
        if doc:
            m = plan.milestone_of(doc, argv[0])
            if m and m.get("status") != "done":
                m["status"] = "active"
                plan.save_plan(doc)
        return state

    st.update_state(_set)
    # 同步 PLAN.md 的「当前焦点」，避免账本与计划层漂移
    lines = plan.plan_lines()
    for i, line in enumerate(lines):
        if line.strip().startswith("- 当前里程碑："):
            lines[i] = f"- 当前里程碑：{argv[0]}"
            plan.write_plan(lines)
            break
    print(f"当前里程碑 → {argv[0]}")


def cmd_note(argv, ctx=None):
    if not argv:
        sys.exit('用法：note "发现/结论/错误（带证据：文件:行号或命令输出摘要）"')
    state = st.load_state()
    sid = st.current_session_id_env()
    line = findings.append_finding(state, " ".join(argv), st.session_no(state, sid))
    print(f"已追加到 .relay/findings.md：\n{line.rstrip()}")


def _maybe_milestone_done(doc, task):
    mid = task.get("milestone")
    if not mid:
        return
    m = plan.milestone_of(doc, mid)
    if not m or m.get("status") == "done":
        return
    siblings = [t for t in doc.get("tasks", []) if t.get("milestone") == mid]
    if siblings and all(t["status"] == "done" for t in siblings):
        m["status"] = "done"


def _csv(value):
    return [x.strip() for x in value.split(",") if x.strip()]


def _parse_flags(args):
    flags, pos, i = {}, [], 0
    while i < len(args):
        a = args[i]
        if a == "--m" and i + 1 < len(args):
            flags["milestone"] = args[i + 1]
            i += 2
        elif a == "--verify" and i + 1 < len(args):
            flags["verify"] = args[i + 1]
            i += 2
        elif a == "--depends" and i + 1 < len(args):
            # 累积而不是覆盖：0.7.0 第二个 --depends 会把第一个吃掉（T9 只挂上 T8）
            flags.setdefault("depends", []).extend(_csv(args[i + 1]))
            i += 2
        elif a == "--deliver" and i + 1 < len(args):
            flags.setdefault("deliver", []).extend(_csv(args[i + 1]))
            i += 2
        elif a == "--cleanup" and i + 1 < len(args):
            flags["cleanup"] = args[i + 1]
            i += 2
        else:
            pos.append(a)
            i += 1
    return pos, flags


def cmd_task(argv, ctx=None):
    state = st.load_state()
    hint = _hint(ctx)
    if not argv:
        sys.exit(TASK_USAGE)
    sub, rest = argv[0], argv[1:]

    if sub == "add":
        pos, flags = _parse_flags(rest)
        if not pos:
            sys.exit('用法：task add "任务标题" [--m M2] [--verify "命令"] '
                     '[--depends T1,T2] [--deliver 路径,...] [--cleanup "命令"]')
        title = " ".join(pos)

        def _add(doc):
            if doc is None:
                doc = plan.new_plan_doc(
                    state.get("project") or os.path.basename(st.project_root()))
            mid = flags.get("milestone") or state.get("current_milestone")
            if mid:
                plan.ensure_milestone(doc, mid)
            task = plan.add_task(doc, title, milestone=mid,
                                 verify=flags.get("verify"),
                                 depends=flags.get("depends"),
                                 deliver=flags.get("deliver"),
                                 cleanup=flags.get("cleanup"))
            spec.note_task_added(doc)   # design → plan（门1 已过才前移）
            plan.render_plan_md(doc, state)
            plan.save_plan(doc)
            return task, mid

        with st.plan_lock():
            task, mid = _add(plan.load_plan())
        v = task["verify"]["cmd"] or "手动（完成后附证据再 task done）"
        extra = f"\n交付：{','.join(task['deliver'])}" if task["deliver"] else ""
        print(f"已添加任务：{task['id']} {title}（里程碑 {mid}）\n验收：{v}{extra}\n"
              f"开始前领取：python3 {hint} task claim {task['id']}")
        return

    if sub == "list":
        flt = rest[0] if rest else "open"
        doc = plan.load_plan()
        if doc is None:
            sys.exit(f"未找到 {plan.plan_json_path()}：先 task add 或 migrate 生成任务账本。")
        lines = []
        for t in doc.get("tasks", []):
            if flt == "open" and t["status"] == "done":
                continue
            if flt in ("todo", "doing", "done", "blocked", "failed") and t["status"] != flt:
                continue
            mark = "x" if t["status"] == "done" else " "
            extra = f"，依赖 {','.join(t['depends'])}" if t.get("depends") else ""
            if t.get("deliver"):
                extra += f"，交付 {','.join(t['deliver'])}"
            if t["verify"]["type"] == "shell" and t["verify"].get("cmd"):
                extra += f"，验收 `{t['verify']['cmd']}`"
            holder = f"，持有人 {t['claimed_by']}" if t.get("claimed_by") else ""
            lines.append(
                f"- [{mark}] {t['id']} {t['title']}（{t.get('milestone') or '-'}，{t['status']}{extra}{holder}）")
        print("\n".join(lines) if lines else "（无任务）")
        return

    if sub == "lint":
        issues = plan.update_plan(
            lambda doc: None if doc is None else plan.lint_plan(doc))
        if issues is None:
            sys.exit(f"未找到 {plan.plan_json_path()}：先 task add 或 migrate 生成任务账本。")
        errors = [i for i in issues if i["level"] == "error"]
        warns = [i for i in issues if i["level"] == "warn"]
        doc = plan.load_plan() or {}
        print(f"任务账本 lint：{len(doc.get('tasks', []))} 个任务，"
              f"{len(errors)} 个错误，{len(warns)} 个警告")
        for i in issues:
            mark = "错误" if i["level"] == "error" else "警告"
            print(f"- [{mark}] {i['task']}：{i['message']}")
        if not issues:
            print("未发现问题。")
        return 1 if errors else 0

    pos, _ = _parse_flags(rest)
    if not pos:
        sys.exit(f"用法：task {sub} <T#>")
    if sub not in ("done", "blocked", "todo", "claim", "verify"):
        sys.exit(TASK_USAGE)
    key = pos[0]

    if sub == "claim":
        holder = " ".join(x for x in pos[1:] if x != "--force").strip() \
            or st.current_session_id_env() or "runner"
        ok, info = plan.try_claim(key, holder, force="--force" in pos[1:])
        if not ok:
            sys.exit(f"{key} 认领被拒：正被「{info}」持有（租约内，防多会话重复执行）。"
                     f"确认对方已死/要强制抢占：task claim {key} --force")
        print(f"{key} 已认领（{holder}）：{info}。完成后 task verify {key}，手动验收则 task done {key}。")
        return

    if sub == "verify":
        # 验收命令在锁外执行：命令本身可能回调 relay.py（如 `task lint`），
        # 持 plan.json.lock 跑子进程会 flock 自锁死（T1 首跑踩中）。
        doc = plan.load_plan()
        if doc is None:
            sys.exit(f"未找到 {plan.plan_json_path()}：先 task add 或 migrate 生成任务账本。")
        t = plan.find_task(doc, key)
        if not t:
            sys.exit(f"没有匹配的任务：{key}")
        v = t.get("verify") or {}
        if v.get("type") != "shell" or not v.get("cmd"):
            sys.exit(f"{t['id']} 是手动验收：完成后附证据并 task done {t['id']}。")
        passed, detail = plan.run_verify(t, st.project_root())
        result = t.get("result")

        def _apply(doc):
            t2 = plan.find_task(doc, key)
            if not t2:
                return None
            t2["attempts"] = int(t2.get("attempts", 0)) + 1
            t2["status"] = "done" if passed else "failed"
            t2["claimed_by"] = None
            t2["claimed_at"] = None
            if result is not None:
                t2["result"] = result
            if passed:
                _maybe_milestone_done(doc, t2)
                spec.note_tasks_settled(doc)
            plan.render_plan_md(doc, state)
            return t2

        t = plan.update_plan(_apply) or t
        board.refresh()
        print(f"{t['id']} 验收{'通过，已置 done' if t['status'] == 'done' else '失败，已置 failed'}。\n输出尾部：{detail}")
        return

    with st.plan_lock():
        doc = plan.load_plan()
        if doc is None:
            sys.exit(f"未找到 {plan.plan_json_path()}：先 task add 或 migrate 生成任务账本。")
        t = plan.find_task(doc, key)
        if not t:
            sys.exit(f"没有匹配的任务：{key}")

        if sub == "done":
            t["status"] = "done"
            t["claimed_by"] = None
            t["claimed_at"] = None
            _maybe_milestone_done(doc, t)
            spec.note_tasks_settled(doc)
            plan.save_plan(doc)
            plan.render_plan_md(doc, state)
        elif sub == "blocked":
            reason = " ".join(pos[1:]).strip()
            t["status"] = "blocked"
            if reason:
                t["result"] = {"reason": reason}
            plan.save_plan(doc)
            plan.render_plan_md(doc, state)
        elif sub == "todo":
            t["status"] = "todo"
            t["claimed_by"] = None
            t["claimed_at"] = None
            plan.save_plan(doc)
            plan.render_plan_md(doc, state)
    board.refresh()
    if sub == "done":
        print(f"{t['id']} 已完成：{t['title']}")
    elif sub == "blocked":
        reason = " ".join(pos[1:]).strip()
        print(f"{t['id']} 已标记受阻{'：' + reason if reason else ''}")
    elif sub == "todo":
        print(f"{t['id']} 已重开为 todo")


def cmd_next_task(argv, ctx=None):
    state = st.load_state()
    hint = _hint(ctx)
    with st.plan_lock():
        doc = plan.load_plan()
        if not doc or not doc.get("tasks"):
            print("任务账本为空：用 task add 建任务，或按 PLAN.md「当前焦点」直接推进。")
            return
        plan.release_stale_claims(doc)
        t = plan.next_actionable(doc)
        if not t:
            blocked = [f"{x['id']}（{x['status']}）" for x in doc["tasks"]
                       if x["status"] in ("blocked", "failed")]
            if not blocked:
                print("全部任务已完成：核对验收后运行 relay.py complete 收尾。")
            else:
                print("暂无可执行任务（依赖未满足或租约占用中）。受阻：" + "；".join(blocked))
            plan.save_plan(doc)
            return
        lines = [f"【接力·下一任务】{t['id']} {t['title']}（里程碑 {t.get('milestone') or '-'}，{t['status']}）"]
        deps = t.get("depends") or []
        if deps:
            lines.append("依赖已就绪：" + "、".join(deps))
        v = t.get("verify") or {}
        lines.append("验收：" + (v.get("cmd") if v.get("type") == "shell" and v.get("cmd")
                                else "手动（完成后附证据再 task done）"))
        focus = plan.plan_focus_items().get("下一步精确动作", "")
        if focus and "<" not in focus:
            lines.append(f"PLAN 下一步精确动作：{focus}")
        lines.append(f"领取：python3 {hint} task claim {t['id']}；完成即 task verify {t['id']}（手动验收 task done {t['id']}）。")
        plan.save_plan(doc)
    print("\n".join(lines))


def cmd_verify(argv, ctx=None):
    if not argv:
        sys.exit("用法：verify T1")
    cmd_task(["verify"] + argv, ctx)


def _phase_via_tasks(sub, rest, ctx=None):
    """有任务账本时，phase 命令作为 task 的兼容别名。rest 是标题词。"""
    if sub == "list":
        return cmd_task(["list"], ctx)
    if sub == "add":
        title = re.sub(r"^P\d+\s+", "", " ".join(rest).strip())
        if not title:
            sys.exit('用法：phase add "P2 阶段名"')
        return cmd_task(["add", title], ctx)
    if sub == "done":
        key = " ".join(rest).strip()
        if not key:
            sys.exit("用法：phase done P2")
        state = st.load_state()
        cur = state.get("current_milestone")
        doc = plan.load_plan()
        for t in doc.get("tasks", []):
            if (t["status"] in ("todo", "doing") and key in t["title"]
                    and (not cur or t.get("milestone") in (None, cur))):
                return cmd_task(["done", t["id"]], ctx)
        sys.exit(f"没有未完成任务匹配「{key}」。")
    sys.exit("用法：phase [list|add <名称>|done <名称>]")


def cmd_phase(argv, ctx=None):
    sub = argv[0] if argv else "list"
    doc = plan.load_plan()
    if doc and doc.get("tasks"):
        return _phase_via_tasks(sub, argv[1:], ctx)
    # —— 0.x 刮取路径（无任务账本时，行为不变） —— #
    lines = plan.plan_lines()
    span = plan.section_span(lines, "阶段拆解")
    if sub == "list":
        if not span:
            print('PLAN.md 没有「阶段拆解」段落。用 phase add "P1 …" 自动创建。')
            return
        start, end = span
        body = [line for line in lines[start + 1: end] if line.strip().startswith("- [")]
        print("\n".join(body) if body else "（空）")
        return
    if sub == "add":
        if len(argv) < 2:
            sys.exit('用法：phase add "P2 阶段名"')
        name = " ".join(argv[1:]).strip()
        if not name.startswith(("- [ ] ", "- [x] ")):
            name = "- [ ] " + name
        if span:
            start, end = span
            insert_at = end
            while insert_at > start + 1 and not lines[insert_at - 1].strip():
                insert_at -= 1
            lines.insert(insert_at, name)
        else:
            anchor = plan.section_span(lines, "决策与死路")
            at = anchor[0] if anchor else len(lines)
            lines[at:at] = ["## 阶段拆解（当前里程碑内，可选）", "", name, ""]
        plan.write_plan(lines)
        print(f"已添加阶段：{name}")
        return
    if sub == "done":
        if len(argv) < 2:
            sys.exit("用法：phase done P2")
        key = " ".join(argv[1:]).strip()
        if not span:
            sys.exit("PLAN.md 没有「阶段拆解」段落。")
        start, end = span
        hit = 0
        for i in range(start + 1, end):
            if lines[i].strip().startswith("- [ ]") and key in lines[i]:
                lines[i] = lines[i].replace("- [ ]", "- [x]", 1)
                hit += 1
        if not hit:
            sys.exit(f"没有未完成阶段匹配「{key}」。")
        plan.write_plan(lines)
        print(f"已标记完成：{key}")
        return
    sys.exit("用法：phase [list|add <名称>|done <名称>]")


def cmd_digest(argv, ctx=None):
    print(plan.plan_digest(st.load_state()))


def cmd_handoff(argv, ctx=None):
    path = argv[0] if argv else latest_handoff_file()
    resolved = path
    if resolved and not os.path.isabs(resolved):
        resolved = os.path.join(st.project_root(), resolved)
    if not resolved or not os.path.exists(resolved):
        sys.exit(f"交接文档不存在：{path or '(journal/ 下没有 HANDOFF-*.md)'}\n先用编辑工具写好交接文档，再来登记。")
    rel = os.path.relpath(resolved, st.project_root())

    def _reg(state):
        s = st.register_session(state, st.current_session_id_env())
        s["handoff"] = rel
        s["ended"] = st.now_iso()
        s["status"] = "done"
        no_auto = os.environ.get("RELAY_NO_AUTO") == "1"
        auto = state.get("status") == "active" and state.get("auto_relay", True) and not no_auto
        if auto:
            state["pending_auto_relay"] = True
        return s, auto, state

    s, auto, state = st.update_state(_reg)
    tail = (
        "收尾前确认 PLAN.md 的「当前焦点/下一步精确动作」已是最新——那是新会话的第一入口。\n"
        "新会话里说「接力」或运行 /relay next 即可续作。"
    )
    if auto:
        tail += brief.auto_relay_notice(state, _caps(ctx), _hint(ctx))
    n = findings.count_session_findings(state, s["n"])
    if n:
        tail += (
            f"\n提示：本会话在 .relay/findings.md 记了 {n} 条发现——"
            "确认关键项已摘录进 HANDOFF 的「关键决策与死路」。"
        )
    print(f"交接已登记：会话 #{s['n']}（{s['session_id']}）→ {rel}\n\n{tail}")


def cmd_skip(argv, ctx=None):
    def _reg(state):
        s = st.register_session(state, st.current_session_id_env())
        s["status"] = "skipped"
        return s
    s = st.update_state(_reg)
    print(f"会话 #{s['n']} 已标记为 skipped，Stop 钩子不再提醒交接。")


def cmd_auto(argv, ctx=None):
    def _set(state):
        sub = argv[0] if argv else "show"
        if sub == "on":
            state["auto_relay"] = True
        elif sub == "off":
            state["auto_relay"] = False
        elif sub == "delay":
            if len(argv) < 2 or not argv[1].isdigit() or int(argv[1]) < 1:
                sys.exit("用法：auto delay <分钟数≥1>（给用户关闭旧会话留出时间）")
            state["auto_relay_delay"] = int(argv[1])
        elif sub != "show":
            sys.exit("用法：auto [on|off|delay N]")
        return state

    state = st.update_state(_set)
    mode = "开启" if state.get("auto_relay") else "关闭"
    caps = _caps(ctx)
    sm = schedule_mode(caps) if caps else "manual"
    if sm == "cron-tool":
        how = ("开启时每次交接登记后，模型可用宿主调度器排一次性任务开新会话续作——"
               "注意宿主限制：自动化开出的会话无权再排程，只能辅助一跳；"
               "无人值守续链请用 run（无头会话逐轮推进）。")
    elif sm == "headless":
        how = ("开启时每次交接登记后，模型自动拉起无人值守接力链（nohup … run）："
               "无头会话逐轮认领任务推进，直到计划完成或熔断。")
    else:
        how = "开启时交接登记后会提示开新会话接力；本宿主无可编程排程，需人工开新会话。"
    print(
        f"自动接力：{mode}（延迟 {state.get('auto_relay_delay', 2)} 分钟）。\n"
        f"{how}\n"
        "要求：桌面端保持运行；自动化任务默认全自动权限模式——若环境权限策略要求逐工具确认，接力会停在授权上。"
    )


def cmd_complete(argv, ctx=None):
    def _set(state):
        state["status"] = "done"
        state["pending_auto_relay"] = False
        for s in state["sessions"]:
            if s.get("status") == "active":
                s["status"] = "done"
                s["ended"] = s.get("ended") or st.now_iso()
        return state

    st.update_state(_set)
    spec.complete()   # 账本阶段同步收尾（无 plan.json 时为空操作）
    board.refresh()
    tail = ""
    if board.hub_registry():
        tail = f"\n看板 Hub 仍在运行——看完了记得收：python3 {_hint(ctx)} board stop"
    print("""计划已置为 done。
若使用无人值守链式会话（relay-chain.sh），请同时在 .relay/PLAN.md 顶部写入：<!-- RELAY:EXIT -->""" + tail)


def cmd_next(argv, ctx=None):
    state = st.load_state()
    if state.get("status") != "active":
        print("计划已结束（status=done），无需接力。")
        return
    st.register_session(state, st.current_session_id_env())
    st.save_state(state)
    print(brief.relay_briefing(state, "next", caps=_caps(ctx), hint=_hint(ctx)))
    print("\n（本简报同时由 SessionStart 钩子在每次新会话自动注入。）")


def cmd_migrate(argv, ctx=None):
    """从旧版 PLAN.md 生成 plan.json 任务账本（一次性迁移）。"""
    if not os.path.exists(os.path.join(st.relay_dir(), "PLAN.md")):
        sys.exit("未找到 PLAN.md：migrate 需要旧版计划文件。")
    state = st.load_state()
    doc = plan.load_plan() or plan.new_plan_doc(
        state.get("project") or os.path.basename(st.project_root()))
    milestones, scraped, cur = plan.scrape_plan_md()
    if milestones:
        doc["milestones"] = milestones
    existing = {t["title"] for t in doc.get("tasks", [])}
    added = 0
    for item in scraped:
        if item["title"] in existing:
            continue
        task = plan.add_task(doc, item["title"], milestone=cur)
        if item["done"]:
            task["status"] = "done"
        added += 1
    plan.save_plan(doc)
    plan.render_plan_md(doc, state)
    total = len(doc.get("tasks", []))
    print(f"已生成 {plan.plan_json_path()}：里程碑 {len(doc.get('milestones', []))} 个，"
          f"任务共 {total} 条（本次新增 {added}）。")
    print("此后 PLAN.md 的「里程碑/阶段拆解」由 task/phase 命令渲染；散文段照旧自由维护。")
