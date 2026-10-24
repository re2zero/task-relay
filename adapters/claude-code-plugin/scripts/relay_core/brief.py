# -*- coding: utf-8 -*-
"""brief —— 面向模型的文本生成：接力简报、自动接力指引、断链提示。

全部文案按能力表措辞：有无跨会话读取工具、宿主能否开新会话贴接力提示词。
缺省能力与 0.x 文案逐字节一致（黄金样本锁定）。
"""

import os

from . import findings as fd
from . import plan
from . import state as st
from .capabilities import schedule_mode
from .profiles import FALLBACK_HINT


def relay_briefing(state, reason, auto_wake=False, caps=None, hint=None):
    """生成注入给模型的接力上下文（SessionStart / next 共用）。"""
    script = hint or FALLBACK_HINT
    last = st.last_done_session(state)
    read_tool = (caps or {}).get("cross_session_read", "ReadSessionContext")
    if reason == "compact":
        return (
            "【会话接力】本会话刚经历上下文压缩。"
            "若正在推进 .relay 计划：核对最后一篇 HANDOFF 之后的进展（文件改动、关键决策）是否已落盘；"
            "未落盘的立即补写/更新 .relay/journal/ 最新交接文档并重新登记，"
            f"然后继续 PLAN.md「当前焦点」的下一步。簿记命令：{script}"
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
        )
        if read_tool:
            tail += (
                f'2) 可调用 {read_tool}(strategy="handoff", sessionId="{sid}") 拉取上一会话上下文；'
                "\n3) 从交接文档的「下一步精确动作」直接继续，不要重新调查已定事项。"
            )
        else:
            tail += "\n2) 从交接文档的「下一步精确动作」直接继续，不要重新调查已定事项。"
    else:
        tail = "\n计划刚初始化：读 .relay/PLAN.md，把目标与里程碑填实后从当前焦点开始。"
    phases = plan.open_phases(3)
    if phases:
        tail += "\n未完成阶段：" + "；".join(plan.clip(p, 40) for p in phases)
    recent = fd.findings_lines()[-2:]
    if recent:
        tail += "\n最近发现：" + "；".join(plan.clip(fd.finding_body(line), 60) for line in recent)
    escape = (
        f"\n若本会话与该计划无关：运行 {script} skip，Stop 钩子即不再提醒。"
    )
    return head + tail + escape


def auto_relay_prompt(state, last_sid, caps=None):
    """自动排程任务里跑的接力提示词（CronCreate prompt / 无头会话提示词全文）。"""
    read_tool = (caps or {}).get("cross_session_read", "ReadSessionContext")
    parts = [
        "自动接力（session-relay）：本项目 .relay/ 计划进行中。",
        "1) 读 .relay/state.json 与 .relay/journal/ 最新 HANDOFF-*.md；若上一会话交接未登记，先按 session-relay 技能补交接三步；",
    ]
    if last_sid:
        if read_tool:
            parts.append(
                f'2) 调 {read_tool}(strategy="handoff", sessionId="{last_sid}") 拉取上一会话上下文；'
            )
        else:
            parts.append("2) 读上一会话交接文档，从「下一步精确动作」直接续作；")
    parts += [
        "3) 用不超过三行向用户汇报接力点（上次到哪/本次做什么/第一个动作），随即继续推进当前里程碑；",
        "4) 完成里程碑或上下文将满时按协议交接；若 state.json 的 auto_relay 开启且计划未完，交接登记后再次排程下一轮自动接力；",
        "5) 计划完成：把 state.json 的 status 置为 done，不再排程。",
    ]
    return " ".join(parts)


def auto_relay_notice(state, caps=None, hint=None):
    """handoff 登记后的【自动接力】指引——按宿主「开新会话贴提示词」的能力分流。"""
    last = st.last_done_session(state)
    delay = state.get("auto_relay_delay", 2)
    script = hint or FALLBACK_HINT
    prompt = auto_relay_prompt(state, last.get("session_id") if last else None, caps)
    mode = schedule_mode(caps)
    if mode == "cron-tool":
        return (
            "\n【自动接力】auto_relay 已开启且计划未完成——现在就调用 CronCreate 排一次性延时任务，不要等用户指示：\n"
            f"  delayMinutes: {delay}，recurring: false，maxRuns: 1\n"
            "  title: 会话接力·自动续作\n"
            f"  prompt: {prompt}\n"
            f"排程成功后告知用户：约 {delay} 分钟后自动开新会话接力，本会话可以关闭；若排程失败或宿主不支持调度器，退回请用户开新会话说「接力」。"
        )
    if mode == "headless":
        return (
            "\n【自动接力】auto_relay 已开启且计划未完成。本宿主可无头开新会话贴接力提示词——"
            f"运行 `python3 {script} run --once`（或 core/relay-chain.sh），用下面的提示词开无头会话续作：\n"
            f"  {prompt}\n"
            "无法运行时退回手动路径：请用户开新会话说「接力」。"
        )
    return (
        "\n【自动接力】auto_relay 已开启且计划未完成，但本宿主暂无可编程的开新会话通道——"
        "请用户开新会话说「接力」续作；或用任意无头 CLI 执行下面的提示词：\n"
        f"  {prompt}"
    )


def broken_chain_text(state, caps=None, hint=None):
    """Stop 断链防护文案：交接已登记但续作未启动，按宿主能力给出补救动作。"""
    if os.environ.get("RELAY_NO_AUTO") == "1":
        return "【会话接力】交接已登记；接力续作由无人值守执行器（run 循环）负责，本会话可以直接结束。"
    delay = state.get("auto_relay_delay", 2)
    script = hint or FALLBACK_HINT
    mode = schedule_mode(caps)
    if mode == "cron-tool":
        return (
            "【会话接力】交接已登记，但自动接力尚未排程。请立即按 handoff 输出的【自动接力】指引调用 CronCreate"
            f"（delayMinutes={delay}，recurring: false，maxRuns: 1，prompt 用该指引给出的全文），排程成功后即可结束本会话。"
        )
    if mode == "headless":
        return (
            f"【会话接力】交接已登记，但接力续作尚未启动。请运行 `python3 {script} run --once` 开无头会话续作；"
            "无法运行时告知用户开新会话说「接力」。"
        )
    return "【会话接力】交接已登记，但本宿主无可编程排程——请告知用户开新会话说「接力」续作。"
