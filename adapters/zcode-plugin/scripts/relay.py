#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""session-relay —— 「计划 + 交接协议 + 多会话接力」的状态账本与钩子脚本。

项目数据目录（位于被接力项目的根下）：
  .relay/PLAN.md                计划层真相源：目标、里程碑、验收、当前焦点、阶段拆解、决策与死路
  .relay/findings.md            证据层：append-only 的发现/错误/命令输出摘要（磁盘工作记忆）
  .relay/state.json             机读会话账本（本脚本唯一写入的簿记文件）
  .relay/journal/HANDOFF-NNN.md 每会话交接文档（由模型按协议撰写，本脚本只登记）

子命令：
  init [名称]        初始化 .relay/（幂等，已存在则只提示）
  status             人读状态摘要
  milestone M2       设置当前里程碑
  note "内容"        追加一条发现到 findings.md（别名 finding；带日期+里程碑+会话号）
  phase [add|done|list <名称>]  维护 PLAN.md 的「阶段拆解」清单
  digest             打印轻量计划锚点（无钩子宿主首条消息前置注入用）
  handoff [路径]     登记本会话交接文档（缺省取 journal/ 最新一篇 HANDOFF）
  skip               声明本会话与计划无关（Stop 钩子不再提醒）
  next               打印接力简报（新会话的接力入口）
  auto [on|off|delay N]  查看/设置自动接力（交接后自动排程新会话）
  complete           将计划置为完成（无人值守链请同时在 PLAN.md 写入 <!-- RELAY:EXIT -->）
  hook <event>       [钩子] 统一入口：session-start|stop|user-prompt|compact|pre-tool|post-tool
  hook-session-start [钩子] 等价 hook session-start（旧接口保留）
  hook-stop          [钩子] 等价 hook stop（旧接口保留）

钩子经 stdin 收事件 JSON；输出为严格 JSON（hookSpecificOutput.additionalContext 注入
上下文；Stop 严格模式下用 decision/reason 请求续跑）。其余子命令输出人读文本。
"""

import glob
import hashlib
import json
import os
import sys
from datetime import datetime, timezone

RELAY_DIRNAME = ".relay"

PLAN_TEMPLATE = """# 项目计划：{name}

<!-- 本文件是接力的「计划层」真相源：里程碑完成就勾选，决策与死路只追加不删改。
     全部完成或终止时：在文件顶部另起一行写入「退出标记」——HTML 注释内写 RELAY:EXIT
     （格式见仓库 README / /relay complete 的指引），无人值守链式会话据此停止。 -->

## 目标与范围
<一句话目标；明确不做什么（Out of scope）>

## 里程碑
- [ ] M1 <名称> —— 验收：<可检验的条件>
- [ ] M2 <名称> —— 验收：<可检验的条件>
- [ ] M3 <名称> —— 验收：<可检验的条件>

## 当前焦点
- 当前里程碑：M1
- 下一步精确动作：<文件/命令/行号级别，新会话拿起来就能做>

## 阶段拆解（当前里程碑内，可选）

<!-- 里程碑内部的细粒度步骤；完成就勾选，别攒到会话末尾。
     每个阶段收尾把发现/错误写进 .relay/findings.md：relay.py note "…"
     阶段维护命令：relay.py phase add|done|list -->

- [ ] P1 <本里程碑第一步，一句话可验收>

## 决策与死路（追加式）
- {date} 初始化计划。

## 接力索引
- 会话账本：`.relay/state.json`
- 交接文档：`.relay/journal/HANDOFF-*.md`（以最新为准）
- 约定：`.relay/` 建议纳入版本库（团队接力）；个人项目可自行 gitignore。
"""


def now_iso():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


FINDINGS_HEADER = """# 发现与证据（append-only）

<!-- 磁盘工作记忆：每 2 次探索/检索、每解决一个错误，就追加一条，不要攒到会话末尾。
     一条一行，带证据：文件:行号 / 命令输出摘要 / 结论。本文件只追加不删改。
     写 HANDOFF 时从这里摘录关键项进「关键决策与死路」。
     命令：relay.py note "内容" -->

"""

INJECT_REFRESH_ROUNDS = 5


def findings_path():
    return os.path.join(relay_dir(), "findings.md")


def append_finding(state, text, session_no=None):
    path = findings_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(FINDINGS_HEADER)
    tag = state.get("current_milestone", "M?")
    suffix = f"#{session_no}" if session_no else f"#{len(state.get('sessions', []))}"
    line = f"- {now_iso()[:16].replace('T', ' ')} [{tag}·{suffix}] {text}\n"
    with open(path, "a", encoding="utf-8") as f:
        f.write(line)
    return line


def findings_lines():
    try:
        with open(findings_path(), encoding="utf-8") as f:
            return [
                line.rstrip("\n")
                for line in f
                if line.startswith("- ") and "<!--" not in line
            ]
    except OSError:
        return []


def count_session_findings(state, session_no):
    marker = f"·#{session_no}]"
    return sum(1 for line in findings_lines() if marker in line)


def plan_lines():
    try:
        with open(os.path.join(relay_dir(), "PLAN.md"), encoding="utf-8") as f:
            return f.read().splitlines()
    except OSError:
        return []


def section_span(lines, title_keyword):
    """返回 (start, end)：`## ` 标题含 keyword 的段落行区间（end 不含）。"""
    start = None
    for i, line in enumerate(lines):
        if line.startswith("## ") and title_keyword in line:
            start = i
            break
    if start is None:
        return None
    end = len(lines)
    for j in range(start + 1, len(lines)):
        if lines[j].startswith("## "):
            end = j
            break
    return start, end


def open_phases(limit=5):
    """当前里程碑内未完成的阶段条目（跳过模板占位）。"""
    lines = plan_lines()
    span = section_span(lines, "阶段拆解")
    if not span:
        return []
    start, end = span
    items = [
        line.strip()[6:].strip()
        for line in lines[start:end]
        if line.strip().startswith("- [ ]")
    ]
    return [item for item in items if "<" not in item][:limit]


def plan_focus_items():
    picks = {}
    for line in plan_lines():
        s = line.strip()
        if s.startswith("- 当前里程碑") or s.startswith("- 下一步精确动作"):
            k, _, v = s[2:].partition("：")
            picks[k.strip()] = v.strip()
    return picks


def clip(text, limit=100):
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def finding_body(line):
    """把 `- 时间 [M1·#3] 内容` 收敛成内容本身。"""
    return line.split("] ", 1)[-1] if "] " in line else line


def plan_digest(state, max_findings=3):
    """轻量重锚文本：里程碑 + 未完成阶段 + 下一步 + 最近发现。控制在 ~300 字。"""
    focus = plan_focus_items()
    parts = [
        f"【接力锚点】{state.get('project')} · 里程碑 {state.get('current_milestone')}"
    ]
    nxt = focus.get("下一步精确动作", "")
    if nxt and "<" not in nxt:
        parts.append(f"下一步：{clip(nxt)}")
    phases = open_phases(3)
    if phases:
        parts.append("未完成阶段：" + "；".join(clip(p, 40) for p in phases))
    recent = findings_lines()[-max_findings:]
    if recent:
        parts.append("最近发现：" + "；".join(clip(finding_body(l), 60) for l in recent))
    parts.append('落盘：relay.py note "…" / phase done <名称>')
    return "\n".join(parts)



def project_root():
    return (
        os.environ.get("ZCODE_PROJECT_DIR")
        or os.environ.get("CLAUDE_PROJECT_DIR")
        or os.getcwd()
    )


def relay_dir():
    return os.path.join(project_root(), RELAY_DIRNAME)


def plugin_script_hint():
    """通用安装（BitFun 等）用 RELAY_CLI 指路；钩子环境优先插件根变量。"""
    direct = os.environ.get("RELAY_CLI")
    if direct:
        return direct
    root = os.environ.get("ZCODE_PLUGIN_ROOT") or os.environ.get("CLAUDE_PLUGIN_ROOT")
    if root:
        return os.path.join(root, "scripts", "relay.py")
    return None


def cli_hint():
    p = plugin_script_hint()
    return f"python3 {p}" if p else "relay.py（见 session-relay 插件 scripts/）"


def state_path():
    return os.path.join(relay_dir(), "state.json")


def load_state():
    with open(state_path(), "r", encoding="utf-8") as f:
        return json.load(f)


def save_state(state):
    state["updated"] = now_iso()
    with open(state_path(), "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
        f.write("\n")


def current_session_id(stdin=None):
    if stdin:
        for key in ("session_id", "sessionId", "thread_id", "conversation_id", "id"):
            if stdin.get(key):
                return stdin[key]
    return os.environ.get("CLAUDE_SESSION_ID") or os.environ.get("ZCODE_SESSION_ID")


def find_session(state, sid):
    for s in state.get("sessions", []):
        if s.get("session_id") == sid:
            return s
    return None


def register_session(state, sid):
    """按 session_id 幂等登记会话；返回该会话条目。"""
    if not sid:
        active = [s for s in state["sessions"] if s.get("status") == "active"]
        if active:
            return active[-1]
        sid = "adhoc"
    s = find_session(state, sid)
    if s:
        return s
    entry = {
        "n": len(state["sessions"]) + 1,
        "session_id": sid,
        "started": now_iso(),
        "ended": None,
        "handoff": None,
        "status": "active",
    }
    state["sessions"].append(entry)
    return entry


def last_done_session(state):
    done = [s for s in state.get("sessions", []) if s.get("handoff")]
    return done[-1] if done else None


def latest_handoff_file():
    files = sorted(glob.glob(os.path.join(relay_dir(), "journal", "HANDOFF-*.md")))
    return files[-1] if files else None


# ---------------------------------------------------------------- ---------- #
# 子命令                                                                       #
# --------------------------------------------------------------------------- #


def cmd_init(argv):
    d = relay_dir()
    name = argv[0] if argv else os.path.basename(project_root())
    if os.path.exists(state_path()):
        print(f"已存在 {state_path()}，无需重复初始化。当前状态：")
        return cmd_status([])
    os.makedirs(os.path.join(d, "journal"), exist_ok=True)
    plan = os.path.join(d, "PLAN.md")
    if not os.path.exists(plan):
        with open(plan, "w", encoding="utf-8") as f:
            f.write(PLAN_TEMPLATE.format(name=name, date=now_iso()[:10]))
    state = {
        "version": 1,
        "project": name,
        "created": now_iso(),
        "updated": now_iso(),
        "status": "active",
        "strict_stop": True,
        "auto_relay": True,
        "auto_relay_delay": 2,
        "pending_auto_relay": False,
        "current_milestone": "M1",
        "sessions": [],
    }
    save_state(state)
    print(f"""接力已初始化：{d}
  PLAN.md    —— 把模板里的目标、里程碑、验收标准填成真话，再开始干活
  state.json —— 会话账本（strict_stop:true 表示会话结束未交接时会被 Stop 钩子拦下提醒）

接下来按 session-relay 技能的协议工作；会话收尾务必执行「交接三步」。
关闭强提醒：把 state.json 的 strict_stop 改为 false，或 {cli_hint()} skip。""")


def cmd_status(argv):
    state = load_state()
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
    last = last_done_session(state)
    if last:
        lines.append(f"最新交接：{last['handoff']}（会话 {last['session_id']}）")
    print("\n".join(lines))


def cmd_milestone(argv):
    if not argv:
        sys.exit("用法：milestone M2")
    state = load_state()
    state["current_milestone"] = argv[0]
    save_state(state)
    # 同步 PLAN.md 的「当前焦点」，避免账本与计划层漂移
    lines = plan_lines()
    for i, line in enumerate(lines):
        if line.strip().startswith("- 当前里程碑："):
            lines[i] = f"- 当前里程碑：{argv[0]}"
            write_plan(lines)
            break
    print(f"当前里程碑 → {argv[0]}")


def session_no(state, stdin=None):
    sid = current_session_id(stdin)
    entry = find_session(state, sid) if sid else None
    if entry:
        return entry["n"]
    active = [s for s in state.get("sessions", []) if s.get("status") == "active"]
    if active:
        return active[-1]["n"]
    return len(state.get("sessions", [])) + 1


def write_plan(lines):
    with open(os.path.join(relay_dir(), "PLAN.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines).rstrip("\n") + "\n")


def cmd_note(argv):
    if not argv:
        sys.exit('用法：note "发现/结论/错误（带证据：文件:行号或命令输出摘要）"')
    state = load_state()
    line = append_finding(state, " ".join(argv), session_no(state))
    print(f"已追加到 .relay/findings.md：\n{line.rstrip()}")


def cmd_phase(argv):
    sub = argv[0] if argv else "list"
    lines = plan_lines()
    span = section_span(lines, "阶段拆解")
    if sub == "list":
        if not span:
            print('PLAN.md 没有「阶段拆解」段落。用 phase add "P1 …" 自动创建。')
            return
        start, end = span
        body = [line for line in lines[start + 1 : end] if line.strip().startswith("- [")]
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
            anchor = section_span(lines, "决策与死路")
            at = anchor[0] if anchor else len(lines)
            lines[at:at] = ["## 阶段拆解（当前里程碑内，可选）", "", name, ""]
        write_plan(lines)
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
        write_plan(lines)
        print(f"已标记完成：{key}")
        return
    sys.exit("用法：phase [list|add <名称>|done <名称>]")


def cmd_digest(argv):
    if not os.path.exists(state_path()):
        sys.exit(f"未找到 {state_path()}：先 init。")
    print(plan_digest(load_state()))




def auto_relay_prompt(state, last_sid):
    """自动排程任务里跑的接力提示词（CronCreate prompt 全文）。"""
    parts = [
        "自动接力（session-relay）：本项目 .relay/ 计划进行中。",
        "1) 读 .relay/state.json 与 .relay/journal/ 最新 HANDOFF-*.md；若上一会话交接未登记，先按 session-relay 技能补交接三步；",
    ]
    if last_sid:
        parts.append(
            f'2) 调 ReadSessionContext(strategy="handoff", sessionId="{last_sid}") 拉取上一会话上下文；'
        )
    parts += [
        "3) 用不超过三行向用户汇报接力点（上次到哪/本次做什么/第一个动作），随即继续推进当前里程碑；",
        "4) 完成里程碑或上下文将满时按协议交接；若 state.json 的 auto_relay 开启且计划未完，交接登记后再次排程下一轮自动接力；",
        "5) 计划完成：把 state.json 的 status 置为 done，不再排程。",
    ]
    return " ".join(parts)


def auto_relay_notice(state):
    last = last_done_session(state)
    delay = state.get("auto_relay_delay", 2)
    return (
        "\n【自动接力】auto_relay 已开启且计划未完成——现在就调用 CronCreate 排一次性延时任务，不要等用户指示：\n"
        f"  delayMinutes: {delay}，recurring: false，maxRuns: 1\n"
        "  title: 会话接力·自动续作\n"
        f"  prompt: {auto_relay_prompt(state, last.get('session_id') if last else None)}\n"
        f"排程成功后告知用户：约 {delay} 分钟后自动开新会话接力，本会话可以关闭；若排程失败或宿主不支持调度器，退回请用户开新会话说「接力」。"
    )


def cmd_handoff(argv):
    state = load_state()
    path = argv[0] if argv else latest_handoff_file()
    resolved = path
    if resolved and not os.path.isabs(resolved):
        resolved = os.path.join(project_root(), resolved)
    if not resolved or not os.path.exists(resolved):
        sys.exit(f"交接文档不存在：{path or '(journal/ 下没有 HANDOFF-*.md)'}\n先用编辑工具写好交接文档，再来登记。")
    rel = os.path.relpath(resolved, project_root())
    s = register_session(state, current_session_id())
    s["handoff"] = rel
    s["ended"] = now_iso()
    s["status"] = "done"
    auto = state.get("status") == "active" and state.get("auto_relay", True)
    if auto:
        state["pending_auto_relay"] = True
    save_state(state)
    tail = (
        "收尾前确认 PLAN.md 的「当前焦点/下一步精确动作」已是最新——那是新会话的第一入口。\n"
        "新会话里说「接力」或运行 /relay next 即可续作。"
    )
    if auto:
        tail += auto_relay_notice(state)
    n_findings = count_session_findings(state, s["n"])
    if n_findings:
        tail += (
            f"\n提示：本会话在 .relay/findings.md 记了 {n_findings} 条发现——"
            "确认关键项已摘录进 HANDOFF 的「关键决策与死路」。"
        )
    print(f"交接已登记：会话 #{s['n']}（{s['session_id']}）→ {rel}\n\n{tail}")


def cmd_skip(argv):
    state = load_state()
    s = register_session(state, current_session_id())
    s["status"] = "skipped"
    save_state(state)
    print(f"会话 #{s['n']} 已标记为 skipped，Stop 钩子不再提醒交接。")


def cmd_auto(argv):
    state = load_state()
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
    save_state(state)
    mode = "开启" if state.get("auto_relay") else "关闭"
    print(
        f"自动接力：{mode}（延迟 {state.get('auto_relay_delay', 2)} 分钟）。\n"
        "开启时每次交接登记后，模型会自动用宿主调度器（CronCreate 一次性延时任务）开新会话续作，直到计划完成。\n"
        "要求：桌面端保持运行；自动化任务默认全自动权限模式——若环境权限策略要求逐工具确认，接力会停在授权上。"
    )


def cmd_complete(argv):
    state = load_state()
    state["status"] = "done"
    state["pending_auto_relay"] = False
    save_state(state)
    for s in state["sessions"]:
        if s.get("status") == "active":
            s["status"] = "done"
            s["ended"] = s.get("ended") or now_iso()
    save_state(state)
    print("""计划已置为 done。
若使用无人值守链式会话（relay-chain.sh），请同时在 .relay/PLAN.md 顶部写入：<!-- RELAY:EXIT -->""")


def relay_briefing(state, reason, auto_wake=False):
    """生成注入给模型的接力上下文（SessionStart / next 共用）。"""
    last = last_done_session(state)
    script = cli_hint()
    if reason == "compact":
        return (
            "【会话接力】本会话刚经历上下文压缩。"
            "若正在推进 .relay 计划：核对最后一篇 HANDOFF 之后的进展（文件改动、关键决策）是否已落盘；"
            "未落盘的立即补写/更新 .relay/journal/ 最新交接文档并重新登记，"
            f"然后继续 PLAN.md「当前焦点」的下一步。簿记命令：{script} handoff"
        )
    wake = "本会话由自动接力排程唤起。\n" if auto_wake else ""
    head = (
        wake
        + f"【会话接力】项目「{state.get('project')}」处于接力协议中"
        f"（当前里程碑 {state.get('current_milestone')}）。"
    )
    if last:
        sid = last.get("session_id") or ""
        tail = (
            f"\n上一会话交接：{last['handoff']}（session_id: {sid}）。"
            "\n开始工作前：1) 读该交接文档；"
            f'2) 可调用 ReadSessionContext(strategy="handoff", sessionId="{sid}") 拉取上一会话上下文；'
            "\n3) 从交接文档的「下一步精确动作」直接继续，不要重新调查已定事项。"
        )
    else:
        tail = "\n计划刚初始化：读 .relay/PLAN.md，把目标与里程碑填实后从当前焦点开始。"
    phases = open_phases(3)
    if phases:
        tail += "\n未完成阶段：" + "；".join(clip(p, 40) for p in phases)
    recent = findings_lines()[-2:]
    if recent:
        tail += "\n最近发现：" + "；".join(clip(finding_body(line), 60) for line in recent)
    escape = (
        f"\n若本会话与该计划无关：运行 {script} skip，Stop 钩子即不再提醒。"
    )
    return head + tail + escape


def cmd_next(argv):
    state = load_state()
    if state.get("status") != "active":
        print("计划已结束（status=done），无需接力。")
        return
    register_session(state, current_session_id())
    save_state(state)
    print(relay_briefing(state, "next"))
    print("\n（本简报同时由 SessionStart 钩子在每次新会话自动注入。）")


# --------------------------------------------------------------------------- #
# 钩子                                                                         #
# --------------------------------------------------------------------------- #


def out_json(obj):
    json.dump(obj, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


def read_stdin_json():
    try:
        data = sys.stdin.read()
        return json.loads(data) if data.strip() else {}
    except Exception:
        return {}


def hook_session_start():
    stdin = read_stdin_json()
    if not os.path.exists(state_path()):
        out_json({})
        return
    try:
        state = load_state()
    except Exception:
        out_json({})
        return
    sid = current_session_id(stdin)
    n_before = len(state.get("sessions", []))
    entry = register_session(state, sid)
    created = len(state["sessions"]) > n_before
    auto_wake = bool(state.get("pending_auto_relay"))
    if created:
        state["pending_auto_relay"] = False
    reason = stdin.get("reason") or stdin.get("source") or "startup"
    if state.get("status") != "active":
        save_state(state)
        out_json({})
        return
    ctx = relay_briefing(state, reason, auto_wake)
    save_state(state)
    out_json(
        {
            "hookSpecificOutput": {
                "hookEventName": "SessionStart",
                "additionalContext": ctx + (
                    f"\n（已登记为会话 #{entry['n']}。）" if entry else ""
                ),
            }
        }
    )


def plan_focus_hint():
    """从 PLAN.md 抽取当前焦点两行，给 Stop 提示用；抽取不到就空串。"""
    plan = os.path.join(relay_dir(), "PLAN.md")
    try:
        with open(plan, encoding="utf-8") as f:
            lines = [line.strip() for line in f]
    except OSError:
        return ""
    picks = [
        (line[2:] if line.startswith("- ") else line)
        for line in lines
        if (line.startswith("- 当前里程碑") or line.startswith("- 下一步精确动作"))
        and "<" not in line
    ]
    return ("（" + "；".join(picks) + "）") if picks else ""


def stop_context(msg):
    out_json({"hookSpecificOutput": {"hookEventName": "Stop", "additionalContext": msg}})


def hook_stop():
    stdin = read_stdin_json()
    if not os.path.exists(state_path()):
        return
    try:
        state = load_state()
    except Exception:
        return
    if state.get("status") != "active":
        return
    strict = state.get("strict_stop", True)
    s = find_session(state, current_session_id(stdin) or "")

    # 断链防护：交接已登记，但自动排程还没做——补上再走
    if s is not None and s.get("handoff") and state.get("pending_auto_relay"):
        msg = (
            "【会话接力】交接已登记，但自动接力尚未排程。请立即按 handoff 输出的【自动接力】指引调用 CronCreate"
            f"（delayMinutes={state.get('auto_relay_delay', 2)}，recurring: false，maxRuns: 1，"
            "prompt 用该指引给出的全文），排程成功后即可结束本会话。"
        )
        if strict:
            out_json({"decision": "block", "reason": msg})
        else:
            stop_context(msg)
        return

    # 会话进行中却没交接就停：不是每次都要切会话——先问"还有没有下一步"
    if s is None or s.get("status") != "active" or s.get("handoff"):
        return
    script = cli_hint()
    msg = (
        "【会话接力】计划未完成" + plan_focus_hint() + "，本会话尚未交接。请二选一：\n"
        "a) 上下文仍充裕 → 直接继续推进上面的「下一步精确动作」，不要停下等待指示；\n"
        "b) 上下文将满、或本轮工作需要收束 → 执行交接三步（更新 PLAN.md → 写 .relay/journal/HANDOFF-0"
        + str(s.get("n", 0) + 1).zfill(2)
        + ".md → " + script + " handoff），登记后按【自动接力】指引排程，即可结束。\n"
        "若本会话与计划无关：运行 " + script + " skip。"
    )
    if strict:
        out_json({"decision": "block", "reason": msg})
    else:
        stop_context(msg)


# --------------------------------------------------------------------------- #

def hook_user_prompt():
    """每轮提交时的轻量重锚。计划未变且未到刷新轮次就静默，避免每轮灌 context。"""
    if not os.path.exists(state_path()):
        out_json({})
        return
    try:
        state = load_state()
    except Exception:
        out_json({})
        return
    if state.get("status") != "active":
        out_json({})
        return
    digest = plan_digest(state)
    h = hashlib.sha1(digest.encode("utf-8")).hexdigest()[:12]
    memo = state.get("inject") or {}
    rounds = int(memo.get("rounds", 0))
    if memo.get("hash") == h and rounds < INJECT_REFRESH_ROUNDS:
        state["inject"] = {"hash": h, "rounds": rounds + 1, "at": now_iso()}
        save_state(state)
        out_json({})
        return
    state["inject"] = {"hash": h, "rounds": 0, "at": now_iso()}
    save_state(state)
    out_json(
        {
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": digest,
            }
        }
    )


def hook_compact():
    """压缩前后强重锚：清掉注入去重记忆，逼迫下一轮重新注入。"""
    stdin = read_stdin_json()
    if not os.path.exists(state_path()):
        out_json({})
        return
    try:
        state = load_state()
    except Exception:
        out_json({})
        return
    if state.get("status") != "active":
        out_json({})
        return
    register_session(state, current_session_id(stdin))
    state["inject"] = {}
    save_state(state)
    out_json(
        {
            "hookSpecificOutput": {
                "hookEventName": "PreCompact",
                "additionalContext": relay_briefing(state, "compact"),
            }
        }
    )


def hook_tool(event_name):
    """工具前后：默认静默（零开销）；RELAY_WRITE_GUARD=1 时按写操作计数催落盘。"""
    if event_name != "post-tool" or os.environ.get("RELAY_WRITE_GUARD") != "1":
        out_json({})
        return
    if not os.path.exists(state_path()):
        out_json({})
        return
    stdin = read_stdin_json()
    tool = (stdin.get("tool_name") or stdin.get("toolName") or "").lower()
    if tool not in ("write", "edit", "multiedit", "apply_patch", "str_replace"):
        out_json({})
        return
    try:
        state = load_state()
    except Exception:
        out_json({})
        return
    guard = state.get("write_guard") or {"count": 0}
    guard["count"] = int(guard.get("count", 0)) + 1
    state["write_guard"] = guard
    save_state(state)
    if guard["count"] % 3 != 0:
        out_json({})
        return
    out_json(
        {
            "hookSpecificOutput": {
                "hookEventName": "PostToolUse",
                "additionalContext": '【接力·落盘】已连续改了几轮文件：把关键发现/结论追加进 .relay/findings.md（relay.py note "…"），阶段完成就 phase done。',
            }
        }
    )


HOOK_EVENTS = {
    "sessionstart": "session-start",
    "startup": "session-start",
    "resume": "session-start",
    "start": "session-start",
    "userpromptsubmit": "user-prompt",
    "userprompt": "user-prompt",
    "prompt": "user-prompt",
    "precompact": "compact",
    "compact": "compact",
    "stop": "stop",
    "pretooluse": "pre-tool",
    "pretool": "pre-tool",
    "posttooluse": "post-tool",
    "posttool": "post-tool",
}


def cmd_hook(argv):
    """统一钩子入口：relay.py hook <event>；宿主事件名大小写/连字符不敏感。"""
    raw = argv[0] if argv else ""
    key = raw.lower().replace("-", "").replace("_", "").replace(".", "")
    ev = HOOK_EVENTS.get(key)
    if not ev:
        sys.exit(
            "用法：hook <session-start|stop|user-prompt|compact|pre-tool|post-tool>"
            f"（收到：{raw or '(空)'}）"
        )
    if ev == "session-start":
        hook_session_start()
    elif ev == "stop":
        hook_stop()
    elif ev == "user-prompt":
        hook_user_prompt()
    elif ev == "compact":
        hook_compact()
    else:
        hook_tool(ev)


# --------------------------------------------------------------------------- #

def main():
    argv = sys.argv[1:]
    if not argv:
        print(__doc__)
        return
    cmd, rest = argv[0], argv[1:]
    if cmd in ("-h", "--help", "help"):
        print(__doc__)
        return
    table = {
        "init": cmd_init,
        "status": cmd_status,
        "milestone": cmd_milestone,
        "note": cmd_note,
        "finding": cmd_note,
        "phase": cmd_phase,
        "digest": cmd_digest,
        "handoff": cmd_handoff,
        "skip": cmd_skip,
        "next": cmd_next,
        "auto": cmd_auto,
        "complete": cmd_complete,
    }
    if cmd == "hook":
        cmd_hook(rest)
    elif cmd == "hook-session-start":
        hook_session_start()
    elif cmd == "hook-stop":
        hook_stop()
    elif cmd in table:
        if not os.path.exists(state_path()) and cmd != "init":
            sys.exit(f"未找到 {state_path()}：先在项目根运行 init 初始化接力。")
        table[cmd](rest)
    else:
        sys.exit(f"未知子命令：{cmd}（见 --help）")


if __name__ == "__main__":
    main()
