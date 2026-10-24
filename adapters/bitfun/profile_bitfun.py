# -*- coding: utf-8 -*-
"""BitFun（OpenBitFun）宿主画像（适配器私有，配合 install.sh 的 --profile-file）。

实查事实（docs/ADAPTERS.md「BitFun」）：
- hook 契约 = Codex：只支持 type:"command"；不注入插件根变量——RELAY_CLI 指路；
- Stop 续跑上限 3；PreCompact 事件存在但本适配器未接；
- 无调度器：自动接力走无头 `openbitfun exec --auto` / 手动。
"""

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "core"))

from relay_core.profiles import Profile

PROFILE = Profile(overrides={
    "precompact": False,
    "schedule_mode": "headless",
    "headless_cmd": 'cd "{cwd}" && "${BITFUN_BIN:-openbitfun}" exec "{prompt}" --auto',
    "cross_session_read": None,
})
