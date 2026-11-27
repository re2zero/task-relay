# -*- coding: utf-8 -*-
"""T2 变更包与门禁状态机：new / approve / archive / constitution / stage。"""

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import TempProject, run as run_relay  # noqa: E402


class SpecNewTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def test_new_creates_package_constitution_and_clarify(self):
        r = self.p.run(["new", "交付示例", "--name", "demo"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        for fname in ("proposal.md", "design.md", "tasks.md"):
            text = self.p.read(f".relay/spec/demo/{fname}")
            self.assertIn("交付示例", text)
        self.assertIn("澄清问题", self.p.read(".relay/spec/demo/proposal.md"))
        self.assertIn("验收纪律", self.p.read(".relay/CONSTITUTION.md"))

        doc = self.p.plan()
        self.assertEqual(doc["version"], 2)
        self.assertEqual(doc["stage"], "clarify")
        self.assertEqual(doc["gates"], {"proposal": "pending", "plan": "pending"})
        self.assertEqual(doc["spec"], ".relay/spec/demo/")
        self.assertEqual(doc["constitution"], ".relay/CONSTITUTION.md")

        plan_md = self.p.read(".relay/PLAN.md")
        self.assertIn("交付示例", plan_md)
        self.assertIn("approve proposal", plan_md)
        self.assertIn("澄清问题清单", r.stdout)

    def test_new_without_init_bootstraps_state(self):
        with tempfile.TemporaryDirectory(prefix="relay-newspec-") as tmp:
            r = run_relay(["new", "冷启动目标", "--name", "cold"], tmp)
            self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
            self.assertTrue(os.path.exists(os.path.join(tmp, ".relay", "state.json")))
            with open(os.path.join(tmp, ".relay", "plan.json"), encoding="utf-8") as f:
                doc = json.load(f)
            self.assertEqual(doc["stage"], "clarify")

    def test_new_refuses_live_ledger_and_force_resets(self):
        self.assertEqual(self.p.run(["new", "目标一", "--name", "demo"]).returncode, 0)
        self.p.run(["task", "add", "任务", "--verify", "true"])
        r = self.p.run(["new", "目标二", "--name", "demo2"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("已有进行中", r.stderr)
        r = self.p.run(["new", "目标二", "--name", "demo2", "--force"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        doc = self.p.plan()
        self.assertEqual(doc["stage"], "clarify")
        self.assertEqual(doc["spec"], ".relay/spec/demo2/")
        self.assertEqual(doc["tasks"], [])

    def test_new_keeps_existing_spec_and_constitution(self):
        self.p.write(".relay/CONSTITUTION.md", "# 自定义宪法\n不许覆盖。\n")
        self.p.write(".relay/spec/demo/proposal.md", "# 我手写的提案\n")
        r = self.p.run(["new", "目标", "--name", "demo"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(self.p.read(".relay/CONSTITUTION.md"), "# 自定义宪法\n不许覆盖。\n")
        self.assertEqual(self.p.read(".relay/spec/demo/proposal.md"), "# 我手写的提案\n")
        self.assertIn("保留已有", r.stdout)


class GateStateMachineTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        r = self.p.run(["new", "门禁示例", "--name", "demo"])
        assert r.returncode == 0, r.stdout + r.stderr

    def tearDown(self):
        self.p.cleanup()

    def test_gate_order_and_stage_advance(self):
        r = self.p.run(["approve", "plan"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("门1", r.stderr)
        self.assertEqual(self.p.plan()["stage"], "clarify")

        r = self.p.run(["approve", "proposal"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        doc = self.p.plan()
        self.assertEqual(doc["stage"], "design")
        self.assertEqual(doc["gates"]["proposal"], "approved")

        # 首次建任务 = 进入 plan 阶段（门1 已过）
        self.p.run(["task", "add", "实现", "--verify", "true"])
        self.assertEqual(self.p.plan()["stage"], "plan")

        r = self.p.run(["approve", "plan"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        doc = self.p.plan()
        self.assertEqual(doc["stage"], "execute")
        self.assertEqual(doc["gates"]["plan"], "approved")

        # 重复放行与倒序放行都被拒绝
        r = self.p.run(["approve", "plan"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("已批准", r.stderr)
        r = self.p.run(["approve", "proposal"])
        self.assertNotEqual(r.returncode, 0)

    def test_plan_gate_requires_tasks(self):
        self.p.run(["approve", "proposal"])
        r = self.p.run(["approve", "plan"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("账本为空", r.stderr)
        self.assertEqual(self.p.plan()["gates"]["plan"], "pending")

    def test_plan_gate_blocked_by_lint_errors(self):
        self.p.run(["approve", "proposal"])
        self.p.run(["task", "add", "甲", "--verify", "true"])
        self.p.run(["task", "add", "乙", "--verify", "true", "--depends", "T9"])
        r = self.p.run(["approve", "plan"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("lint 未过", r.stderr)
        self.assertEqual(self.p.plan()["gates"]["plan"], "pending")

        doc = self.p.plan()
        doc["tasks"][1]["depends"] = []
        self.p.write(".relay/plan.json",
                     json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
        r = self.p.run(["approve", "plan"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(self.p.plan()["stage"], "execute")

    def test_headless_approve_is_refused(self):
        r = self.p.run(["approve", "proposal"],
                       env_extra={"RELAY_HEADLESS": "1"})
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("人工", r.stderr)
        self.assertEqual(self.p.plan()["gates"]["proposal"], "pending")

    def test_all_tasks_done_moves_to_wrap_and_complete_to_done(self):
        self.p.run(["approve", "proposal"])
        self.p.run(["task", "add", "实现", "--verify", "true"])
        self.p.run(["approve", "plan"])
        r = self.p.run(["task", "verify", "T1"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertEqual(self.p.plan()["stage"], "wrap")
        self.p.run(["complete"])
        self.assertEqual(self.p.plan()["stage"], "done")

    def test_archive_requires_done_tasks_and_copies_material(self):
        self.p.run(["approve", "proposal"])
        self.p.run(["task", "add", "实现", "--verify", "true"])
        self.p.run(["approve", "plan"])
        r = self.p.run(["archive"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("未完成", r.stderr)

        self.p.run(["task", "verify", "T1"])
        r = self.p.run(["archive"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("已归档", r.stdout)
        archive_root = os.path.join(self.p.path, ".relay", "archive")
        dirs = os.listdir(archive_root)
        self.assertEqual(len(dirs), 1)
        dest = os.path.join(archive_root, dirs[0])
        self.assertTrue(os.path.exists(os.path.join(dest, "plan.json")))
        self.assertTrue(os.path.exists(os.path.join(dest, "PLAN.md")))
        self.assertTrue(os.path.exists(os.path.join(dest, "spec", "proposal.md")))
        self.assertTrue(os.path.isdir(os.path.join(dest, "journal")))


if __name__ == "__main__":
    unittest.main()
