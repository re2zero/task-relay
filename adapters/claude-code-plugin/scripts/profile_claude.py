# -*- coding: utf-8 -*-
"""Claude Code 宿主画像（适配器私有，不随 core 同步）。

- 钩子与 ZCode 同形（command 字符串型），另有 PreCompact 事件直连规范 compact；
- 无 CronCreate 类调度器：自动接力走无头 `claude -p` / 手动；
- 无 ReadSessionContext 工具：简报不引导跨会话拉取，只读交接文档。
"""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from relay_core.profiles import Profile

PROFILE = Profile(overrides={
    "precompact": True,
    "schedule_mode": "headless",
    "headless_cmd": 'cd "{cwd}" && "${CLAUDE_BIN:-claude}" -p "{prompt}"',
    "cross_session_read": None,
})
