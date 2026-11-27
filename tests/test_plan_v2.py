# -*- coding: utf-8 -*-
"""T1 账本 v2：schema 迁移 / task add 新字段 / 规划期 lint / 重复 --depends 回归。"""

import json
import os
import shlex
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import RELAY, TempProject  # noqa: E402

TS = "2026-11-27T00:00:00+08:00"


def v1_doc():
    """已落盘的 0.x 账本（v1，无 stage/gates/新任务字段）。"""
    return {
        "version": 1,
        "project": "测试计划",
        "created": TS,
        "updated": TS,
        "milestones": [
            {"id": "M1", "title": "", "acceptance": "", "status": "active"}
        ],
        "tasks": [{
            "id": "T1",
            "title": "旧任务",
            "milestone": "M1",
            "status": "todo",
            "depends": [],
            "verify": {"type": "shell", "cmd": "true"},
            "attempts": 0,
            "claimed_by": None,
            "claimed_at": None,
            "result": None,
            "created": TS,
            "updated": TS,
        }],
    }


class PlanSchemaV2Tests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def test_new_ledger_is_v2_with_task_defaults(self):
        r = self.p.run(["task", "add", "登录", "--verify", "true"])
        self.assertEqual(r.returncode, 0, r.stderr)
        doc = self.p.plan()
        self.assertEqual(doc["version"], 2)
        self.assertEqual(doc["stage"], "execute")
        self.assertEqual(doc["gates"],
                         {"proposal": "approved", "plan": "approved"})
        self.assertEqual(doc["constitution"], ".relay/CONSTITUTION.md")
        self.assertEqual(doc["budget"], {"max_rounds": 40, "max_restarts": 3})
        self.assertEqual(doc["spec"], "")

        t = doc["tasks"][0]
        self.assertEqual(t["deliver"], [])
        self.assertEqual(t["cleanup"], "rm -rf .relay/work/T1/")
        self.assertEqual(t["audit"],
                         {"status": "none", "notes": "", "rounds": 0})
        self.assertEqual(t["crash_count"], 0)

    def test_v1_ledger_migrates_without_behavior_change(self):
        self.p.write(".relay/plan.json",
                     json.dumps(v1_doc(), ensure_ascii=False, indent=2) + "\n")
        # 任何命令加载即兼容 v1（不要求先手动迁移）
        r = self.p.run(["task", "list"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("T1 旧任务", r.stdout)

        # lint 在锁内把迁移结果落盘
        r = self.p.run(["task", "lint"])
        self.assertEqual(r.returncode, 0, r.stderr)
        doc = self.p.plan()
        self.assertEqual(doc["version"], 2)
        self.assertEqual(doc["stage"], "execute")      # 旧账本视为主持人已放行
        self.assertEqual(doc["gates"],
                         {"proposal": "approved", "plan": "approved"})
        self.assertEqual(doc["budget"]["max_rounds"], 40)
        t = doc["tasks"][0]
        self.assertEqual(t["deliver"], [])
        self.assertEqual(t["cleanup"], "rm -rf .relay/work/T1/")
        self.assertEqual(t["audit"]["status"], "none")
        self.assertEqual(t["crash_count"], 0)
        # 原有字段一个不动
        self.assertEqual(t["title"], "旧任务")
        self.assertEqual(t["verify"]["cmd"], "true")

    def test_explicit_gate_state_is_not_overwritten(self):
        doc = v1_doc()
        doc.update({"version": 2, "stage": "plan",
                    "gates": {"proposal": "approved", "plan": "pending"}})
        self.p.write(".relay/plan.json",
                     json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
        r = self.p.run(["task", "lint"])
        self.assertEqual(r.returncode, 0, r.stderr)
        doc = self.p.plan()
        self.assertEqual(doc["stage"], "plan")
        self.assertEqual(doc["gates"]["plan"], "pending")

    def test_depends_accumulate_and_dedupe(self):
        self.p.run(["task", "add", "甲", "--verify", "true"])
        self.p.run(["task", "add", "乙", "--verify", "true"])
        # 回归：0.7.0 第二个 --depends 会覆盖第一个（T9 曾只挂上 T8）
        r = self.p.run(["task", "add", "丙", "--verify", "true",
                        "--depends", "T1", "--depends", "T2,T1"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(self.p.plan()["tasks"][2]["depends"], ["T1", "T2"])

    def test_verify_command_may_call_relay_itself(self):
        # 回归：验收命令里调用 relay.py（T1 验收含 task lint）时，不能在
        # 持 plan.json.lock 的情况下执行子进程，否则 flock 自锁死。
        cmd = (f"{shlex.quote(sys.executable)} {shlex.quote(RELAY)} "
               "task lint")
        self.p.run(["task", "add", "账本自检", "--verify", cmd])
        r = self.p.run(["task", "verify", "T1"], timeout=30)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("验收通过，已置 done", r.stdout)
        self.assertEqual(self.p.plan()["tasks"][0]["status"], "done")

    def test_verify_pipe_failure_not_swallowed(self):
        # 回归：`… | tail` 在 /bin/sh 下取 tail 的退出码，会把上游失败吞成通过。
        # run_verify 用 bash -o pipefail，真实失败必须让任务 failed。
        self.p.run(["task", "add", "管道失败", "--verify", "false | tail -1"])
        r = self.p.run(["task", "verify", "T1"])
        self.assertIn("失败，已置 failed", r.stdout)
        self.assertEqual(self.p.plan()["tasks"][0]["status"], "failed")

    def test_verify_pipe_success_passes(self):
        self.p.run(["task", "add", "管道成功", "--verify", "true | tail -1"])
        r = self.p.run(["task", "verify", "T1"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("验收通过，已置 done", r.stdout)

    def test_deliver_accumulates_and_cleanup_overrides(self):
        r = self.p.run(["task", "add", "文档", "--verify", "true",
                        "--deliver", "docs/a.md,docs/b.md",
                        "--deliver", "docs/b.md,README.md",
                        "--cleanup", "rm -rf .relay/work/custom/"])
        self.assertEqual(r.returncode, 0, r.stderr)
        t = self.p.plan()["tasks"][0]
        self.assertEqual(t["deliver"],
                         ["docs/a.md", "docs/b.md", "README.md"])
        self.assertEqual(t["cleanup"], "rm -rf .relay/work/custom/")
        self.assertIn("交付：docs/a.md", r.stdout)


class PlanLintTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def lint(self):
        return self.p.run(["task", "lint"])

    def test_clean_ledger_passes(self):
        self.p.run(["task", "add", "甲", "--verify", "true"])
        self.p.run(["task", "add", "乙", "--verify", "true", "--depends", "T1"])
        r = self.lint()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("0 个错误", r.stdout)
        self.assertIn("0 个警告", r.stdout)

    def test_cycle_and_unknown_and_self_are_errors(self):
        self.p.run(["task", "add", "甲", "--verify", "true", "--depends", "T2"])
        self.p.run(["task", "add", "乙", "--verify", "true", "--depends", "T1"])
        self.p.run(["task", "add", "丙", "--verify", "true", "--depends", "T9"])
        self.p.run(["task", "add", "丁", "--verify", "true", "--depends", "T4"])
        r = self.lint()
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("依赖环", r.stdout)
        self.assertIn("依赖的任务不存在：T9", r.stdout)
        self.assertIn("依赖自身：T4", r.stdout)
        self.assertIn("个错误", r.stdout)

    def test_warnings_do_not_block(self):
        long_title = "粗" * 81
        self.p.run(["task", "add", long_title, "--deliver", "src/core/util.py"])
        self.p.run(["task", "add", "乙", "--verify", "true",
                    "--deliver", "src/core/util.py,src/other.py"])
        r = self.lint()
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("无 shell 验收命令", r.stdout)
        self.assertIn("交付路径有交集", r.stdout)
        self.assertIn("粒度过粗", r.stdout)

    def test_duplicate_within_task_is_warned(self):
        # CLI 已保序去重；手改账本写进重复路径时 lint 仍要兜住
        self.p.run(["task", "add", "甲", "--verify", "true"])
        doc = self.p.plan()
        doc["tasks"][0]["deliver"] = ["docs/a.md", "./docs/a.md"]
        self.p.write(".relay/plan.json",
                     json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
        r = self.lint()
        self.assertEqual(r.returncode, 0)
        self.assertIn("deliver 含重复路径", r.stdout)

    def test_sibling_paths_do_not_false_positive(self):
        # src/a 与 src/ab 不是同一路径，前缀判定必须按路径边界
        self.p.run(["task", "add", "甲", "--verify", "true",
                    "--deliver", "src/a"])
        self.p.run(["task", "add", "乙", "--verify", "true",
                    "--deliver", "src/ab"])
        r = self.lint()
        self.assertNotIn("交付路径有交集", r.stdout)


if __name__ == "__main__":
    unittest.main()
