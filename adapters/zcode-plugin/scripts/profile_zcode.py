# -*- coding: utf-8 -*-
"""ZCode 宿主画像（适配器私有，不随 core 同步）。

实查事实（docs/ADAPTERS.md「ZCode」；2026-10-27 于 0.17.0 实证复核）：
- 钩子 process 型、stdin 带 session_id；无 PreCompact——压缩重锚靠 SessionStart(matcher 含 compact)；
- Stop 可 decision:block 拦回续跑，上限 3 次；
- 跨会话读取：ReadSessionContext 工具（交互会话；无头会话无 ToolSearch，拿不到）；
- 调度器 CronCreate 仅交互会话可用，且只能单跳辅助：自动化开出的会话无权再排程
  （"already belongs to a scheduled task"）、子 agent/无头环境无 Cron 工具、工具契约
  禁止 prompt 再排程——cron 自续链不可行，接力主通道 = 无头链（zcode.cjs -p）。
- session-tool 通道（2026-11-27 实证）：ListProjects/CreateSession/WaitSessions 仅交互
  会话可用；project 三元组（kind/projectId/sourceServerId）须逐字重放。缺省续链仍走
  无头链，交互会话的交接/Stop 文案追加 session-tool 驾驶舱指引（见 T8）。
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from relay_core.profiles import Profile

PROFILE = Profile(overrides={
    "precompact": False,
    "schedule_mode": "headless",     # 缺省续链仍是无头链
    "session_tool": True,            # 交互会话可用 ListProjects/CreateSession/WaitSessions
    "headless_cmd": 'node "${ZCODE_CLI:-/opt/ZCode/resources/glm/zcode.cjs}" -p "{prompt}" --cwd "{cwd}"',
    "cross_session_read": "ReadSessionContext",
})
