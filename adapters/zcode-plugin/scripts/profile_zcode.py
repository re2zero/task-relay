# -*- coding: utf-8 -*-
"""ZCode 宿主画像（适配器私有，不随 core 同步）。

实查事实（docs/ADAPTERS.md「ZCode」）：
- 钩子 process 型、stdin 带 session_id；无 PreCompact——压缩重锚靠 SessionStart(matcher 含 compact)；
- Stop 可 decision:block 拦回续跑，上限 3 次；
- 开新会话贴接力提示词：宿主调度器 CronCreate（模型排程）+ 无头 zcode.cjs -p；
- 跨会话读取：ReadSessionContext 工具。
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from relay_core.profiles import Profile

PROFILE = Profile(overrides={
    "precompact": False,
    "schedule_mode": "cron-tool",
    "headless_cmd": 'node "${ZCODE_CLI:-/opt/ZCode/resources/glm/zcode.cjs}" -p "{prompt}" --cwd "{cwd}"',
    "cross_session_read": "ReadSessionContext",
})
