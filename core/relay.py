#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""session-relay —— 「任务规划 → 自动完成 → 会话接力」的账本、钩子与执行器。

分层（依赖只允许向下）：
  宿主层    各 agent 的钩子/命令/CLI，只触发事件、渲染注入
  适配层    每宿主一个 Profile：normalize（入站归一）+ render（出站渲染）+ 能力表
  契约层    relay_core.contract / profiles / capabilities：
            规范事件 ×7、规范响应 ×4、能力表（含「能否开新会话贴接力提示词」）
  内核层    engine（七事件域逻辑）/ plan（任务账本）/ runner（执行闭环）/
            findings（证据层）/ brief（文本生成）/ state（原子账本）
  数据契约  被接力项目根下 .relay/（宿主无关的真相）

项目数据目录：
  .relay/PLAN.md                计划层人读视图：目标、决策死路为散文；里程碑/任务看板由命令渲染
  .relay/plan.json              任务真相：任务/依赖/验收/认领租约（task 命令维护）
  .relay/findings.md            证据层：append-only 的发现/错误/命令输出摘要
  .relay/state.json             机读会话账本（本脚本唯一写入的簿记文件）
  .relay/journal/HANDOFF-NNN.md 每会话交接文档（由模型按协议撰写，本脚本只登记）
  .relay/runs.jsonl             无人值守执行器逐轮日志

用法：
  relay.py [--profile <name> | --profile-file <path>] <子命令> [参数...]
  环境变量 RELAY_PROFILE 等价 --profile；缺省 generic = claude/zcode 同形钩子。

子命令：
  init [名称]        初始化 .relay/（幂等，已存在则只提示）
  status             人读状态摘要
  milestone M2       设置当前里程碑
  note "内容"        追加一条发现到 findings.md（别名 finding）
  phase [add|done|list <名称>]  阶段维护（有任务账本时等价 task）
  new "<目标>" [--name x]  建立变更包+规划期账本（阶段 clarify，门1/门2 待批）
  approve proposal|plan   人工放行门1/门2（无人值守会话拒绝）
  archive             全任务 done 后归档计划/账本/变更包/交接
  board               渲染看板 board.md + board.html（账本投影）
  task <add|list|lint|done|blocked|todo|claim|verify>  任务账本（plan.json 真相源）
  next-task          打印下一个可执行任务（依赖解析 + 领取指引）
  verify T1          执行任务验收命令并回写状态
  migrate            从旧版 PLAN.md 刮取生成 plan.json 任务账本
  audit T1           手动起独立审计会话重审任务（结论落 .relay/audit/<id>-N.md）
  digest             打印轻量计划锚点（无钩子宿主首条消息前置注入用）
  handoff [路径]     登记本会话交接文档（缺省取 journal/ 最新一篇 HANDOFF）
  skip               声明本会话与计划无关（Stop 钩子不再提醒）
  next               打印接力简报（新会话的接力入口）
  auto [on|off|delay N]  查看/设置自动接力（交接后自动开新会话）
  complete           将计划置为完成（无人值守链请同时在 PLAN.md 写退出标记）
  run [--max N] ...  无人值守执行闭环：认领→执行→验收→熔断（详见 runner）
  watchdog <check|install|uninstall|status|reset>  L2 监护人：心跳判据/重拉链/ALERT/定时器
  hook <event>       [钩子] 统一入口：session-start|user-prompt|compact|stop|pre-tool|post-tool|permission
  hook-session-start / hook-stop   [钩子] 旧接口保留

钩子经 stdin 收宿主事件 JSON，Profile 归一为规范 payload；内核产出规范响应
（inject/block/none），Profile 渲染回宿主形状。宿主能力差异（能否拦截续跑、
注入通道、能否开新会话贴接力提示词、有无跨会话读取工具）见
relay_core/capabilities.py 与 docs/ADAPTERS.md。
"""

import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from relay_core import contract, engine, profiles  # noqa: E402
from relay_core import audit  # noqa: E402
from relay_core import cli as commands  # noqa: E402
from relay_core import runner  # noqa: E402
from relay_core.state import state_path  # noqa: E402

HOOK_USAGE = "用法：hook <session-start|stop|user-prompt|compact|pre-tool|post-tool|permission>"


def read_stdin_json():
    try:
        data = sys.stdin.read()
        return json.loads(data) if data.strip() else {}
    except Exception:
        return {}


def run_hook(p, rest):
    raw_event = rest[0] if rest else ""
    ev = contract.canonical_event(raw_event)
    if not ev:
        sys.exit(f"{HOOK_USAGE}（收到：{raw_event or '(空)'}）")
    payload = p.normalize(ev, read_stdin_json())
    resp = engine.HOOK_DISPATCH[ev](payload, p.capabilities, p.script_hint())
    text = p.render(ev, resp)
    if text is not None:
        print(text)
    code = p.exit_code(ev, resp)
    if code:
        sys.exit(code)


def main():
    argv = sys.argv[1:]
    profile_name, profile_file = None, None
    while argv and argv[0] in ("--profile", "--profile-file"):
        flag = argv.pop(0)
        if not argv:
            sys.exit(f"用法：{flag} <值>")
        if flag == "--profile":
            profile_name = argv.pop(0)
        else:
            profile_file = argv.pop(0)
    p = profiles.load_profile(profile_name, profile_file)
    ctx = {"profile": p, "caps": p.capabilities, "hint": p.script_hint()}

    if not argv or argv[0] in ("-h", "--help", "help"):
        print(__doc__)
        return
    cmd, rest = argv[0], argv[1:]

    if cmd == "hook":
        run_hook(p, rest)
        return
    if cmd == "hook-session-start":  # 旧接口保留
        run_hook(p, ["session-start"])
        return
    if cmd == "hook-stop":           # 旧接口保留
        run_hook(p, ["stop"])
        return

    table = {
        "init": commands.cmd_init,
        "status": commands.cmd_status,
        "milestone": commands.cmd_milestone,
        "note": commands.cmd_note,
        "finding": commands.cmd_note,
        "phase": commands.cmd_phase,
        "new": commands.cmd_new,
        "approve": commands.cmd_approve,
        "archive": commands.cmd_archive,
        "board": commands.cmd_board,
        "digest": commands.cmd_digest,
        "handoff": commands.cmd_handoff,
        "skip": commands.cmd_skip,
        "next": commands.cmd_next,
        "auto": commands.cmd_auto,
        "complete": commands.cmd_complete,
        "task": commands.cmd_task,
        "next-task": commands.cmd_next_task,
        "verify": commands.cmd_verify,
        "migrate": commands.cmd_migrate,
        "audit": audit.cmd_audit,
        "run": runner.cmd_run,
        "watchdog": commands.cmd_watchdog,
    }
    if cmd in table:
        if not os.path.exists(state_path()) and cmd not in ("init", "new"):
            sys.exit(f"未找到 {state_path()}：先在项目根运行 init 初始化接力。")
        rc = table[cmd](rest, ctx)
        if isinstance(rc, int) and rc:
            sys.exit(rc)
        return
    sys.exit(f"未知子命令：{cmd}（见 --help）")


if __name__ == "__main__":
    main()
