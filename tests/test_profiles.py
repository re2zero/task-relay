# -*- coding: utf-8 -*-
"""契约层与适配层：规范响应渲染、能力表、profile 加载与降级策略。"""

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import RELAY, TempProject, run  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(RELAY)))
from relay_core import capabilities, profiles  # noqa: E402


class RenderShapeTests(unittest.TestCase):
    """generic profile 的出站形状必须与 0.x out_json 字节一致。"""

    def setUp(self):
        self.p = profiles.Profile()

    def test_block(self):
        self.assertEqual(self.p.render("stop", {"action": "block", "reason": "x"}),
                         '{"decision": "block", "reason": "x"}')

    def test_inject(self):
        out = self.p.render("session-start", {"action": "inject", "text": "hi"})
        self.assertEqual(json.loads(out),
                         {"hookSpecificOutput": {"hookEventName": "SessionStart",
                                                 "additionalContext": "hi"}})
        out = self.p.render("compact", {"action": "inject", "text": "hi"})
        self.assertEqual(json.loads(out)["hookSpecificOutput"]["hookEventName"],
                         "PreCompact")

    def test_silent(self):
        self.assertIsNone(self.p.render("stop", {"action": "none", "reason": None}))
        self.assertEqual(self.p.render("user-prompt", {"action": "none", "reason": None}),
                         "{}")
        self.assertIsNone(self.p.render("stop", None))

    def test_normalize_fields(self):
        pl = self.p.normalize("stop", {"sessionId": "s1", "source": "compact"})
        self.assertEqual(pl["session_id"], "s1")
        self.assertEqual(pl["reason"], "compact")
        pl = self.p.normalize("post-tool", {"tool_name": "Write"})
        self.assertEqual(pl["tool_name"], "Write")


class CapabilityTests(unittest.TestCase):
    def test_defaults(self):
        caps = capabilities.merge()
        self.assertTrue(caps["block"])
        self.assertEqual(caps["schedule_mode"], "manual")  # 缺省保守：无可编程排程

    def test_merge_overrides(self):
        caps = capabilities.merge({"block": False, "inject": "prepend"})
        self.assertFalse(caps["block"])
        self.assertEqual(caps["inject"], "prepend")
        self.assertEqual(caps["block_limit"], 3)  # 未覆盖的取缺省


class LoadProfileTests(unittest.TestCase):
    def test_profile_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "profile_dummy.py")
            with open(path, "w", encoding="utf-8") as f:
                f.write("from relay_core.profiles import Profile\n"
                        "PROFILE = Profile(overrides={'block': False, 'inject': 'none'})\n")
            p = profiles.load_profile("dummy", profile_file=path)
            self.assertFalse(p.capabilities["block"])
            self.assertEqual(p.capabilities["schedule_mode"], "manual")  # 未覆盖继承

    def test_missing_profile(self):
        with self.assertRaises(SystemExit):
            profiles.load_profile("不存在的宿主")


@unittest.skipUnless(os.path.isdir(os.path.join(
    os.path.dirname(os.path.dirname(RELAY)), "adapters")), "adapters 缺失")
class AdapterProfileTests(unittest.TestCase):
    ROOT = os.path.dirname(os.path.dirname(RELAY))
    HOST_DIRS = {"zcode": "zcode-plugin", "claude": "claude-code-plugin",
                 "bitfun": "bitfun", "pi": "pi-extension"}

    def _load(self, host):
        path = os.path.join(self.ROOT, "adapters", self.HOST_DIRS[host],
                            f"profile_{host}.py")
        if not os.path.exists(path):
            path = os.path.join(self.ROOT, "adapters", self.HOST_DIRS[host],
                                "scripts", f"profile_{host}.py")
        return profiles.load_profile(host, profile_file=path)

    def test_zcode(self):
        p = self._load("zcode")
        self.assertFalse(p.capabilities["precompact"])
        self.assertEqual(p.capabilities["schedule_mode"], "headless")  # cron 自续链已实证封死，主通道换无头链
        self.assertIn("{prompt}", p.capabilities["headless_cmd"])

    def test_claude(self):
        p = self._load("claude")
        self.assertEqual(p.capabilities["schedule_mode"], "headless")
        self.assertIsNone(p.capabilities["cross_session_read"])

    def test_bitfun(self):
        p = self._load("bitfun")
        self.assertEqual(p.capabilities["schedule_mode"], "headless")

    def test_pi_degrades(self):
        p = self._load("pi")
        self.assertFalse(p.capabilities["block"])
        self.assertEqual(p.capabilities["inject"], "prepend")
        out = p.render("stop", {"action": "block", "reason": "r"})
        self.assertEqual(json.loads(out), {"action": "block", "reason": "r"})


class DegradedStopTests(unittest.TestCase):
    """无 block 能力的宿主：Stop 拦截降级为注入。"""

    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def test_stop_injects_when_no_block(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "profile_noblock.py")
            with open(path, "w", encoding="utf-8") as f:
                f.write("from relay_core.profiles import Profile\n"
                        "PROFILE = Profile(overrides={'block': False})\n")
            # 先登记会话（Stop 只对已登记的活动会话表态）
            run(["--profile-file", path, "hook", "session-start"],
                self.p.path, stdin='{"session_id":"sX"}')
            r = run(["--profile-file", path, "hook", "stop"],
                    self.p.path, stdin='{"session_id":"sX"}')
        out = json.loads(r.stdout)
        self.assertNotIn("decision", out)  # 无 block 能力 → 不再拦回
        self.assertIn("additionalContext",
                      out.get("hookSpecificOutput", {}))  # 降级为注入


if __name__ == "__main__":
    unittest.main()
