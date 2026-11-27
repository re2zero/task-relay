# -*- coding: utf-8 -*-
"""T8 brief 模块：接力简报/自动接力指引/断链文案的能力分流（无头 vs 交互）。

原先只有 golden 回放间接覆盖 session-start 主路径；这里补齐 compact、
headless 降级、auto_wake、无交接初始化与三种 schedule_mode 的分支。
"""

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import ROOT, TempProject  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "core"))
from relay_core import brief, capabilities  # noqa: E402

INTERACTIVE = {"RELAY_HEADLESS": "", "RELAY_NO_AUTO": ""}

STATE = {
    "project": "演示项目",
    "current_milestone": "M1",
    "sessions": [{
        "session_id": "sOld",
        "handoff": ".relay/journal/HANDOFF-01.md",
        "ended": "2026-01-01T00:00:00+08:00",
    }],
}


def with_env(**overrides):
    env = dict(INTERACTIVE)
    env.update(overrides)
    return mock.patch.dict(os.environ, env)


class BriefingTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.env = mock.patch.dict(os.environ, {"ZCODE_PROJECT_DIR": self.p.path})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.p.cleanup()

    def test_compact_branch_is_standalone(self):
        with with_env():
            text = brief.relay_briefing(STATE, "compact")
        self.assertIn("上下文压缩", text)
        self.assertIn("HANDOFF", text)
        self.assertNotIn("上一会话交接", text)

    def test_startup_points_to_handoff_and_read_tool(self):
        with with_env():
            text = brief.relay_briefing(STATE, "startup")
        self.assertIn("HANDOFF-01.md", text)
        self.assertIn('ReadSessionContext(strategy="handoff", sessionId="sOld")', text)
        self.assertIn("skip", text)

    def test_headless_drops_cross_session_tool(self):
        with with_env(RELAY_HEADLESS="1"):
            text = brief.relay_briefing(STATE, "startup")
        self.assertNotIn("ReadSessionContext", text)
        self.assertIn("交接文档的「下一步精确动作」", text)

    def test_auto_wake_prefix(self):
        with with_env():
            text = brief.relay_briefing(STATE, "startup", auto_wake=True)
        self.assertTrue(text.startswith("本会话由自动接力排程唤起。"))

    def test_no_handoff_initial_hint(self):
        state = {"project": "新项目", "current_milestone": "M1", "sessions": []}
        with with_env():
            text = brief.relay_briefing(state, "startup")
        self.assertIn("计划刚初始化", text)
        self.assertNotIn("上一会话交接", text)


class AutoRelayPromptTests(unittest.TestCase):
    def test_prompt_reads_ledger_and_handoff_via_tool(self):
        with with_env():
            text = brief.auto_relay_prompt(STATE, "sOld", capabilities.merge())
        self.assertIn(".relay/state.json", text)
        self.assertIn('ReadSessionContext(strategy="handoff", sessionId="sOld")', text)
        self.assertIn("不要再调用 CronCreate", text)

    def test_prompt_headless_degrades_to_files(self):
        with with_env(RELAY_HEADLESS="1"):
            text = brief.auto_relay_prompt(STATE, "sOld", capabilities.merge())
        self.assertNotIn("ReadSessionContext", text)
        self.assertIn("读上一会话交接文档", text)


class AutoRelayNoticeTests(unittest.TestCase):
    def test_headless_mode_launches_chain(self):
        caps = capabilities.merge({"schedule_mode": "headless"})
        with with_env():
            text = brief.auto_relay_notice(STATE, caps)
        self.assertIn("nohup python3", text)
        self.assertIn("拉起", text)

    def test_cron_tool_is_single_hop_only(self):
        caps = capabilities.merge({"schedule_mode": "cron-tool"})
        with with_env():
            text = brief.auto_relay_notice(STATE, caps)
        self.assertIn("CronCreate", text)
        self.assertIn("无权再排程", text)

    def test_manual_mode_asks_user(self):
        with with_env():
            text = brief.auto_relay_notice(STATE, capabilities.merge())
        self.assertIn("暂无可编程", text)
        self.assertIn("「接力」", text)

    def test_session_tool_guide_appended_when_available(self):
        caps = capabilities.merge({"schedule_mode": "manual", "session_tool": True})
        with with_env():
            text = brief.auto_relay_notice(STATE, caps)
        self.assertIn("session-tool 接力通道", text)
        self.assertIn("逐字重放", text)

    def test_session_tool_guide_hidden_in_headless(self):
        caps = capabilities.merge({"schedule_mode": "manual", "session_tool": True})
        with with_env(RELAY_HEADLESS="1"):
            text = brief.auto_relay_notice(STATE, caps)
        self.assertNotIn("session-tool 接力通道", text)


class BrokenChainTests(unittest.TestCase):
    def test_no_auto_defers_to_runner(self):
        with with_env(RELAY_NO_AUTO="1"):
            text = brief.broken_chain_text({})
        self.assertIn("无人值守执行器", text)
        self.assertNotIn("nohup", text)

    def test_headless_mode_launches_chain(self):
        caps = capabilities.merge({"schedule_mode": "headless"})
        with with_env():
            text = brief.broken_chain_text({}, caps)
        self.assertIn("接力链尚未启动", text)
        self.assertIn("nohup python3", text)

    def test_cron_tool_mentions_run_once(self):
        caps = capabilities.merge({"schedule_mode": "cron-tool"})
        with with_env():
            text = brief.broken_chain_text({}, caps)
        self.assertIn("run --once", text)
        self.assertIn("CronCreate", text)

    def test_manual_mode_has_no_programmatic_channel(self):
        with with_env():
            text = brief.broken_chain_text({}, capabilities.merge())
        self.assertIn("无可编程排程", text)


if __name__ == "__main__":
    unittest.main()
