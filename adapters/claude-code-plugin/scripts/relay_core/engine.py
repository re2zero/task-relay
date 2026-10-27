# -*- coding: utf-8 -*-
"""engine —— 六个规范事件的域逻辑：规范 payload 进 → 规范响应出。零宿主知识。

行为差异全部走能力表（caps）：能否 block、注入通道、能否感知 PreCompact。
"""

import hashlib
import os

from . import brief, plan
from . import capabilities as caps_mod
from . import state as st
from .contract import block, inject, silent

INJECT_REFRESH_ROUNDS = 5

WRITE_TOOLS = ("write", "edit", "multiedit", "apply_patch", "str_replace")


def hook_session_start(pl, caps, hint):
    if not os.path.exists(st.state_path()):
        return silent()
    try:
        state = st.load_state()
    except Exception:
        return silent()
    with st.state_lock():
        n_before = len(state.get("sessions", []))
        entry = st.register_session(state, pl.get("session_id"))
        created = len(state["sessions"]) > n_before
        auto_wake = bool(state.get("pending_auto_relay"))
        if created:
            state["pending_auto_relay"] = False
        reason = pl.get("reason") or "startup"
        if state.get("status") != "active":
            st.save_state(state)
            return silent()
        ctx = brief.relay_briefing(state, reason, auto_wake, caps, hint)
        ctx += f"\n（已登记为会话 #{entry['n']}。）" if entry else ""
        st.save_state(state)
    return inject(ctx)


def _stop_emit(strict, caps, msg):
    if strict and caps_mod.can_block(caps):
        return block(msg)
    if caps_mod.inject_mode(caps) != "none":
        return inject(msg)
    return silent()


def hook_stop(pl, caps, hint):
    if not os.path.exists(st.state_path()):
        return None
    try:
        state = st.load_state()
    except Exception:
        return None
    if state.get("status") != "active":
        return None
    strict = state.get("strict_stop", True)
    s = st.find_session(state, pl.get("session_id") or "")

    # 断链防护：交接已登记，但接力续作还没启动——按宿主能力补上再走
    if s is not None and s.get("handoff") and state.get("pending_auto_relay"):
        return _stop_emit(strict, caps, brief.broken_chain_text(state, caps, hint))

    # 会话进行中却没交接就停：不是每次都要切会话——先问"还有没有下一步"
    if s is None or s.get("status") != "active" or s.get("handoff"):
        return None
    msg = (
        "【会话接力】计划未完成" + plan.plan_focus_hint() + "，本会话尚未交接。请二选一：\n"
        "a) 上下文仍充裕 → 直接继续推进上面的「下一步精确动作」，不要停下等待指示；\n"
        "b) 上下文将满、或本轮工作需要收束 → 执行交接三步（更新 PLAN.md → 写 .relay/journal/HANDOFF-0"
        + str(s.get("n", 0) + 1).zfill(2)
        + ".md → " + hint + " handoff），登记后按【自动接力】指引续链，即可结束。\n"
        "若本会话与计划无关：运行 " + hint + " skip。"
    )
    return _stop_emit(strict, caps, msg)


def hook_user_prompt(pl, caps, hint):
    """每轮提交时的轻量重锚。计划未变且未到刷新轮次就静默，避免每轮灌 context。"""
    if not os.path.exists(st.state_path()):
        return silent()
    try:
        state = st.load_state()
    except Exception:
        return silent()
    if state.get("status") != "active":
        return silent()
    digest = plan.plan_digest(state)
    h = hashlib.sha1(digest.encode("utf-8")).hexdigest()[:12]
    with st.state_lock():
        memo = state.get("inject") or {}
        rounds = int(memo.get("rounds", 0))
        changed = memo.get("hash") != h or rounds >= INJECT_REFRESH_ROUNDS
        state["inject"] = {"hash": h, "rounds": 0 if changed else rounds + 1,
                           "at": st.now_iso()}
        st.save_state(state)
    return inject(digest) if changed else silent()


def hook_compact(pl, caps, hint):
    """压缩前后强重锚：清掉注入去重记忆，逼迫下一轮重新注入。"""
    if not os.path.exists(st.state_path()):
        return silent()
    try:
        state = st.load_state()
    except Exception:
        return silent()
    if state.get("status") != "active":
        return silent()
    with st.state_lock():
        st.register_session(state, pl.get("session_id"))
        state["inject"] = {}
        st.save_state(state)
    return inject(brief.relay_briefing(state, "compact", caps=caps, hint=hint))


def hook_tool(pl, caps, hint, event_name):
    """工具前后：默认静默（零开销）；RELAY_WRITE_GUARD=1 时按写操作计数催落盘。"""
    if event_name != "post-tool" or os.environ.get("RELAY_WRITE_GUARD") != "1":
        return silent()
    if not os.path.exists(st.state_path()):
        return silent()
    tool = (pl.get("tool_name") or "").lower()
    if tool not in WRITE_TOOLS:
        return silent()
    try:
        with st.state_lock():
            state = st.load_state()
            guard = state.get("write_guard") or {"count": 0}
            guard["count"] = int(guard.get("count", 0)) + 1
            state["write_guard"] = guard
            st.save_state(state)
    except Exception:
        return silent()
    if guard["count"] % 3 != 0:
        return silent()
    return inject(
        '【接力·落盘】已连续改了几轮文件：把关键发现/结论追加进 .relay/findings.md'
        '（relay.py note "…"），阶段完成就 phase done。'
    )


HOOK_DISPATCH = {
    "session-start": hook_session_start,
    "user-prompt": hook_user_prompt,
    "compact": hook_compact,
    "stop": hook_stop,
    "pre-tool": lambda pl, caps, hint: hook_tool(pl, caps, hint, "pre-tool"),
    "post-tool": lambda pl, caps, hint: hook_tool(pl, caps, hint, "post-tool"),
}
