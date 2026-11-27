# -*- coding: utf-8 -*-
"""profiles —— 适配层的宿主画像：normalize（入站归一）+ render（出站渲染）+ 能力表。

Profile 是适配器与内核之间的唯一接口；每个宿主一份（adapters/<host>/ 下的
profile_<host>.py，适配器私有，不随 core 同步）。缺省 generic = claude/zcode
同形钩子，与 0.x 行为逐字节一致（黄金样本 tests/golden/ 锁定）。
"""

import importlib.util
import json
import os

from . import capabilities

FALLBACK_HINT = "relay.py（见 session-relay 插件 scripts/）"

# 规范事件 → claude/zcode 形输出的 hookEventName
EVENT_DISPLAY = {
    "session-start": "SessionStart",
    "user-prompt": "UserPromptSubmit",
    "compact": "PreCompact",
    "stop": "Stop",
    "pre-tool": "PreToolUse",
    "post-tool": "PostToolUse",
    "permission": "PermissionRequest",
}


class Profile:
    name = "generic"

    def __init__(self, overrides=None):
        self.capabilities = capabilities.merge(overrides)

    # ---- 入站：宿主 stdin → 规范 payload -------------------------------- #
    def normalize(self, event, raw):
        return normalize_claude(event, raw or {})

    # ---- 出站：规范响应 → 宿主输出文本（None = 什么都不打印） ------------ #
    def render(self, event, response):
        return render_claude(event, response)

    def exit_code(self, event, response):
        return 0

    # ---- 宿主安装事实：脚本指路文案 ------------------------------------- #
    def script_hint(self, env=None):
        env = env if env is not None else os.environ
        direct = env.get("RELAY_CLI")
        if direct:
            return f"python3 {direct}"
        root = env.get("ZCODE_PLUGIN_ROOT") or env.get("CLAUDE_PLUGIN_ROOT")
        if root:
            return f"python3 {os.path.join(root, 'scripts', 'relay.py')}"
        return FALLBACK_HINT


def _first(raw, keys):
    for k in keys:
        if raw.get(k):
            return raw[k]
    return None


def normalize_claude(event, raw):
    """claude/zcode 系 stdin 字段形状（含 0.x 的多字段兼容）。"""
    env = os.environ
    return {
        "event": event,
        "raw": raw,
        "session_id": _first(raw, ("session_id", "sessionId", "thread_id",
                                   "conversation_id", "id"))
        or env.get("CLAUDE_SESSION_ID") or env.get("ZCODE_SESSION_ID"),
        "reason": raw.get("reason") or raw.get("source") or "startup",
        "prompt": raw.get("prompt") or "",
        "tool_name": raw.get("tool_name") or raw.get("toolName") or "",
        "tool_input": raw.get("tool_input") or raw.get("toolInput") or {},
        "permission_mode": raw.get("permission_mode") or raw.get("permissionMode") or "",
        "cwd": raw.get("cwd") or "",
    }


def render_claude(event, response):
    """claude/zcode 形：注入走 hookSpecificOutput；拦截走 decision:block。

    deny 走各事件官方的权限决定 schema（ZCode 4.0 严格 JSON，多键即校验失败）：
    PreToolUse → permissionDecision:deny；PermissionRequest → decision.behavior:deny。
    键序与 0.x 的 out_json 一致；Stop 的静默是「零输出」，其余事件静默打 `{}`。
    """
    if response is None:
        return None
    action = response.get("action")
    if action == "block":
        return json.dumps({"decision": "block", "reason": response.get("reason", "")},
                          ensure_ascii=False)
    if action == "deny":
        reason = response.get("reason", "")
        if event == "permission":
            return json.dumps(
                {"hookSpecificOutput": {"hookEventName": "PermissionRequest",
                                        "decision": {"behavior": "deny", "message": reason}}},
                ensure_ascii=False)
        return json.dumps(
            {"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                    "permissionDecision": "deny",
                                    "permissionDecisionReason": reason}},
            ensure_ascii=False)
    if action == "inject":
        return json.dumps(
            {"hookSpecificOutput": {"hookEventName": EVENT_DISPLAY.get(event, "Stop"),
                                    "additionalContext": response.get("text", "")}},
            ensure_ascii=False)
    if event == "stop" or event in ("pre-tool", "permission"):
        return None
    return "{}"


def load_profile(name=None, profile_file=None):
    """--profile-file > --profile > RELAY_PROFILE 环境变量 > 缺省 generic。

    名字在 relay.py 同目录与 RELAY_PROFILE_PATH（os.pathsep 分隔）下找
    profile_<name>.py；模块需暴露 PROFILE 实例（或 Profile 类）。
    """
    env = os.environ
    name = name or env.get("RELAY_PROFILE")
    if not profile_file and not name:
        return Profile()
    if profile_file:
        path = os.path.abspath(profile_file)
        label = os.path.basename(path)
    else:
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        search = [here] + [d for d in (env.get("RELAY_PROFILE_PATH") or "").split(os.pathsep) if d]
        path = None
        for d in search:
            cand = os.path.join(d, f"profile_{name}.py")
            if os.path.exists(cand):
                path = cand
                break
        if not path:
            raise SystemExit(f"找不到 profile_{name}.py（搜索过：{', '.join(search)}）")
        label = name
    spec = importlib.util.spec_from_file_location(f"relay_profile_{label}", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return getattr(mod, "PROFILE", None) or mod.Profile()
