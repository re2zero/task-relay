# -*- coding: utf-8 -*-
"""relay_core —— session-relay 内核包（纯 stdlib，随 core/ 整目录 cp -r 分发）。

分层与依赖规则（只允许向下）：
  宿主层 → 适配层(Profile) → 契约层(contract/profiles/capabilities) ← 内核层
  （engine / plan / runner / findings / brief / state）→ 数据契约 .relay/
"""

__version__ = "0.6.0"
