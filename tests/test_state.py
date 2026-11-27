# -*- coding: utf-8 -*-
"""会话账本：最新交接判定（多 lane 完成顺序 ≠ 登记顺序）。"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import ROOT  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "core"))
from relay_core import state as st  # noqa: E402


class LastDoneSessionTests(unittest.TestCase):
    def test_picks_latest_ended_not_list_order(self):
        state = {"sessions": [
            {"n": 1, "session_id": "s1", "handoff": "HANDOFF-001.md",
             "ended": "2026-11-27T23:50:00+08:00"},
            {"n": 2, "session_id": "s2", "handoff": "HANDOFF-002.md",
             "ended": "2026-11-27T23:37:00+08:00"},
        ]}
        self.assertEqual(st.last_done_session(state)["n"], 1)

    def test_none_without_handoff(self):
        self.assertIsNone(st.last_done_session({"sessions": [{"n": 1}]}))
        self.assertIsNone(st.last_done_session({}))


if __name__ == "__main__":
    unittest.main()
