# -*- coding: utf-8 -*-
"""sessiontool —— 交互会话的 session-tool 接力通道：只生成指引文案。

本模块不直接调用宿主工具（那是会话内模型的职责）。它把「怎么开新会话」
写成模型可执行的步骤，铁律：

- project 三元组 kind + projectId + sourceServerId 必须**逐字重放** ListProjects
  的返回值——缺 sourceServerId 即 "Target is outside the trusted scope"；
- CreateSession 之后必须 WaitSessions 确认入列，且结论一律先落盘：本会话进程
  结束后无法再指挥新会话；
- 无头/runner 托管的会话（RELAY_HEADLESS/RELAY_NO_AUTO）没有这些工具，文案
  直接降级为无头链或人工开新会话，绝不诱导模型空调用。
"""

import os

from .capabilities import has_session_tool

TRIPLE_FIELDS = ("kind", "projectId", "sourceServerId")


def available(caps=None):
    """运行期可用性：画像支持 + 不是无头/runner 子会话。"""
    if os.environ.get("RELAY_HEADLESS") == "1" or os.environ.get("RELAY_NO_AUTO") == "1":
        return False
    return has_session_tool(caps)


def handoff_guide(caps=None):
    if not available(caps):
        return (
            "【session-tool】不可用：本会话无跨会话工具（无头/runner 托管或宿主不支持）——"
            "接力续作走无头链（`relay.py run`）或请用户开新会话说「接力」；"
            "不要尝试调用 CreateSession/WaitSessions。"
        )
    return (
        "【session-tool 接力通道】按序执行，不要跳步：\n"
        "1. 用 ToolSearch 加载会话工具（ListProjects/CreateSession/WaitSessions）。\n"
        "2. 调 ListProjects 取当前项目的三元组：kind + projectId + sourceServerId。\n"
        "3. 调 CreateSession 时把三元组**逐字重放**（字段名与值原样拷贝）——"
        "缺 sourceServerId 会报 \"Target is outside the trusted scope\"；"
        "prompt 贴接力简报全文，model 可选（ListModels 查 id）。\n"
        "4. 调 WaitSessions 确认新会话已入列；接力结论一律先落盘（HANDOFF/PLAN/账本）——"
        "本会话进程结束后无法再指挥新会话。\n"
        "5. 入列成功后告知用户本会话可关闭。\n"
        "失败降级：session-tool 调用失败 → 改走无头链 `relay.py run`，或请用户手动开新会话"
        "说「接力」，不要停在半交接状态。"
    )


def stop_guide(caps=None):
    if not available(caps):
        return ("【session-tool】不可用（无头/runner 托管或宿主不支持）："
                "接力由无头链或用户手动开新会话接管。")
    return (
        "【session-tool】交接已登记但续作未启动：立即用会话工具续链——"
        "ToolSearch 加载工具 → ListProjects 取 kind/projectId/sourceServerId → "
        "CreateSession **逐字重放三元组**（缺 sourceServerId 会越权失败）→ "
        "WaitSessions 确认入列；结论先落盘。失败降级无头链 `relay.py run` 或请用户手动开新会话。"
    )
