# -*- coding: utf-8 -*-
"""T8 session-tool 通道：能力分流、指引文案铁律、handoff/Stop 接线。"""

import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import ROOT, TempProject  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "core"))
from relay_core import brief, capabilities, sessiontool  # noqa: E402

ZCODE_PROFILE = os.path.join(
    ROOT, "adapters", "zcode-plugin", "scripts", "profile_zcode.py")

INTERACTIVE = {"RELAY_HEADLESS": "", "RELAY_NO_AUTO": ""}


def with_env(**overrides):
    env = dict(INTERACTIVE)
    env.update(overrides)
    return mock.patch.dict(os.environ, env)


class AvailabilityTests(unittest.TestCase):
    def test_defaults_have_no_session_tool(self):
        self.assertFalse(capabilities.merge()["session_tool"])
        self.assertFalse(capabilities.has_session_tool(capabilities.merge()))

    def test_profile_capability_and_runtime_flags(self):
        caps = capabilities.merge({"session_tool": True})
        with with_env():
            self.assertTrue(sessiontool.available(caps))
        for flag in ("RELAY_HEADLESS", "RELAY_NO_AUTO"):
            with with_env(**{flag: "1"}):
                self.assertFalse(sessiontool.available(caps), flag)

    def test_host_without_tool_is_unavailable(self):
        with with_env():
            self.assertFalse(sessiontool.available(capabilities.merge()))


class GuideTextTests(unittest.TestCase):
    def setUp(self):
        self.caps = capabilities.merge({"session_tool": True})

    def test_handoff_guide_contains_triple_rule(self):
        with with_env():
            text = sessiontool.handoff_guide(self.caps)
        for token in ("ToolSearch", "ListProjects", "kind", "projectId",
                      "sourceServerId", "逐字重放", "CreateSession",
                      "WaitSessions", "落盘", "降级"):
            self.assertIn(token, text)

    def test_stop_guide_contains_triple_rule(self):
        with with_env():
            text = sessiontool.stop_guide(self.caps)
        for token in ("逐字重放", "sourceServerId", "WaitSessions", "降级"):
            self.assertIn(token, text)

    def test_unavailable_guides_degrade(self):
        with with_env(RELAY_HEADLESS="1"):
            handoff = sessiontool.handoff_guide(self.caps)
            stop = sessiontool.stop_guide(self.caps)
        for text in (handoff, stop):
            self.assertIn("不可用", text)
            self.assertIn("run", text)
        self.assertIn("不要尝试", handoff)
        self.assertNotIn("【session-tool 接力通道】", handoff)

    def test_broken_chain_prefers_session_tool_but_generic_host_degrades(self):
        with with_env():
            text = brief.broken_chain_text({}, self.caps)
            generic = brief.broken_chain_text({}, capabilities.merge())
        self.assertIn("逐字重放", text)
        self.assertNotIn("逐字重放", generic)
        self.assertIn("无可编程排程", generic)


class HandoffWiringTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.p.write(".relay/journal/HANDOFF-01.md", "# HANDOFF-01\n下一步：继续。\n")

    def tearDown(self):
        self.p.cleanup()

    def test_zcode_profile_handoff_appends_session_tool_guide(self):
        r = self.p.run(["--profile-file", ZCODE_PROFILE, "handoff",
                        ".relay/journal/HANDOFF-01.md"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("【自动接力】", r.stdout)
        self.assertIn("session-tool 接力通道", r.stdout)
        self.assertIn("CreateSession", r.stdout)
        self.assertIn("逐字重放", r.stdout)

    def test_generic_profile_keeps_headless_text_only(self):
        r = self.p.run(["handoff", ".relay/journal/HANDOFF-01.md"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("【自动接力】", r.stdout)
        self.assertNotIn("CreateSession", r.stdout)


if __name__ == "__main__":
    unittest.main()
