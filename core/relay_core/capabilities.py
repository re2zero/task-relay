# -*- coding: utf-8 -*-
"""capabilities —— 宿主能力表：内核策略选择的唯一宿主输入。

内核绝不写 `if host == "pi"`；它只在策略点询问能力：能否拦截、注入走什么
通道、宿主能否开新会话贴接力提示词、有无跨会话读取工具。接入新宿主 =
一份能力表 + 一个 Profile，内核零改动。
"""

# 缺省能力 = claude/zcode 同形钩子（0.x 时代被硬编码进内核的那套假设）。
# 「开新会话贴接力提示词」是一等能力（schedule_mode）：
#   cron-tool —— 宿主有调度器类工具（如 ZCode CronCreate），由模型排程；
#   headless  —— 无头 CLI 可带提示词开新会话（headless_cmd 模板）；
#   manual    —— 没有可编程通道，只能请用户手动开新会话。
DEFAULTS = {
    "inject": "context",      # context=hookSpecificOutput 注入 / prepend=前置消息 / none
    "block": True,            # Stop 可 decision:block 拦回续跑
    "block_limit": 3,         # 宿主续跑拦截上限
    "precompact": True,       # 有独立 PreCompact 事件
    "schedule_mode": "cron-tool",
    "headless_cmd": None,     # 无头命令模板，占位符 {prompt} {cwd}
    "cross_session_read": "ReadSessionContext",  # 跨会话上下文工具；None=无
    "session_id": "stdin+env",
}


def merge(overrides=None):
    caps = dict(DEFAULTS)
    caps.update(overrides or {})
    return caps


def can_block(caps):
    return bool((caps or {}).get("block"))


def inject_mode(caps):
    return (caps or {}).get("inject") or "none"


def schedule_mode(caps):
    return (caps or {}).get("schedule_mode") or "manual"
