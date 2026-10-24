# -*- coding: utf-8 -*-
"""pi / omp 宿主画像（适配器私有，配合 relay.ts）。

- 无 hooks.json，只有扩展 API：注入走 context 事件前置到最新 user 消息（inject=prepend）；
- turn_end 无 block 语义：拦截降级为 ui.notify；
- 无调度器实查（pi -p / omp -p 未确认）：排程降级 manual；
- 出站渲染为规范 JSON 直出，由 relay.ts 消费 action/text/reason。
"""

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "..", "core"))

from relay_core.profiles import Profile


class PiProfile(Profile):
    name = "pi"

    def render(self, event, response):
        if response is None:
            return None
        action = response.get("action")
        if action == "inject":
            return json.dumps({"action": "inject", "text": response.get("text", "")},
                              ensure_ascii=False)
        if action == "block":
            return json.dumps({"action": "block", "reason": response.get("reason", "")},
                              ensure_ascii=False)
        return "{}"


PROFILE = PiProfile(overrides={
    "inject": "prepend",
    "block": False,
    "precompact": False,
    "schedule_mode": "manual",
    "headless_cmd": None,
    "cross_session_read": None,
})
