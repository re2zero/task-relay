# -*- coding: utf-8 -*-
"""P1 任务账本：task / next-task / verify / migrate / PLAN 渲染 / phase 兼容。"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import TempProject  # noqa: E402


class TaskLedgerTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def test_add_list_done_cycle(self):
        r = self.p.run(["task", "add", "登录", "--verify", "true"])
        self.assertIn("T1", r.stdout)
        r = self.p.run(["task", "add", "支付", "--depends", "T1", "--verify", "false"])
        self.assertIn("T2", r.stdout)
        r = self.p.run(["task", "list"])
        self.assertIn("T1", r.stdout)
        self.assertIn("依赖 T1", r.stdout)
        # 依赖解析：T2 被 T1 挡住
        r = self.p.run(["next-task"])
        self.assertIn("T1 登录", r.stdout)
        # 认领后 T1 不再分配
        self.p.run(["task", "claim", "T1"])
        r = self.p.run(["next-task"])
        self.assertNotIn("T1 登录", r.stdout)
        # 验收通过 → done，T2 解锁
        r = self.p.run(["task", "verify", "T1"])
        self.assertIn("done", r.stdout)
        self.assertEqual(self.p.plan()["tasks"][0]["status"], "done")
        r = self.p.run(["next-task"])
        self.assertIn("T2 支付", r.stdout)
        # 验收失败 → failed，但 attempts<2 可重试
        r = self.p.run(["task", "verify", "T2"])
        self.assertIn("failed", r.stdout)
        r = self.p.run(["next-task"])
        self.assertIn("T2 支付", r.stdout)
        # 手动确认完成
        r = self.p.run(["task", "done", "T2"])
        self.assertIn("已完成", r.stdout)
        r = self.p.run(["next-task"])
        self.assertIn("全部任务已完成", r.stdout)

    def test_manual_verify_gate(self):
        self.p.run(["task", "add", "写文档"])
        r = self.p.run(["task", "verify", "T1"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("手动验收", r.stdout + r.stderr)
        r = self.p.run(["task", "done", "T1"])
        self.assertIn("已完成", r.stdout)

    def test_milestone_auto_done_and_render(self):
        self.p.run(["task", "add", "甲"])
        self.p.run(["task", "add", "乙"])
        self.p.run(["task", "done", "T1"])
        doc = self.p.plan()
        self.assertEqual(doc["milestones"][0]["status"], "active")
        self.p.run(["task", "done", "T2"])
        doc = self.p.plan()
        self.assertEqual(doc["milestones"][0]["status"], "done")
        plan_md = self.p.read(".relay/PLAN.md")
        self.assertIn("- [x] T1 甲", plan_md)
        self.assertIn("- [x] T2 乙", plan_md)
        # 散文段不被渲染触碰
        self.assertIn("## 决策与死路（追加式）", plan_md)

    def test_blocked_reopens(self):
        self.p.run(["task", "add", "甲"])
        self.p.run(["task", "blocked", "T1", "等上游接口"])
        self.assertEqual(self.p.plan()["tasks"][0]["status"], "blocked")
        r = self.p.run(["next-task"])
        self.assertIn("受阻：T1（blocked）", r.stdout)
        self.p.run(["task", "todo", "T1"])
        self.assertEqual(self.p.plan()["tasks"][0]["status"], "todo")

    def test_migrate_from_legacy_plan(self):
        self.p.write(".relay/PLAN.md", """# 项目计划：迁移场景

## 目标与范围
旧版计划。

## 里程碑
- [x] M1 地基 —— 验收：测试过
- [ ] M2 上层 —— 验收：验收过

## 当前焦点
- 当前里程碑：M2
- 下一步精确动作：先做第二步

## 阶段拆解（当前里程碑内，可选）

<!-- 注释行 -->
- [x] P1 已完成的步骤
- [ ] P2 待做的步骤

## 决策与死路（追加式）
- 2026-10-24 初始化计划。
""")
        r = self.p.run(["migrate"])
        self.assertIn("已生成", r.stdout)
        doc = self.p.plan()
        self.assertEqual([m["id"] for m in doc["milestones"]], ["M1", "M2"])
        self.assertEqual(doc["milestones"][0]["status"], "done")
        titles = [t["title"] for t in doc["tasks"]]
        self.assertEqual(titles, ["P1 已完成的步骤", "P2 待做的步骤"])
        self.assertEqual(doc["tasks"][0]["status"], "done")
        self.assertEqual(doc["tasks"][1]["milestone"], "M2")
        # 渲染回 PLAN：切到 M2 触发重渲染（任务按当前里程碑入看板）
        self.p.run(["milestone", "M2"])
        self.p.run(["task", "todo", "T2"])
        plan_md = self.p.read(".relay/PLAN.md")
        self.assertIn("- [x] M1 地基 —— 验收：测试过", plan_md)
        self.assertIn("- [x] T1 P1 已完成的步骤", plan_md)
        self.assertIn("- [ ] T2 P2 待做的步骤", plan_md)
        self.assertIn("先做第二步", plan_md)

    def test_phase_alias_routes_to_tasks(self):
        self.p.run(["task", "add", "第一步"])
        r = self.p.run(["phase", "add", "P2 另一步"])
        self.assertIn("T2", r.stdout)
        doc = self.p.plan()
        self.assertEqual(doc["tasks"][1]["title"], "另一步")
        r = self.p.run(["phase", "done", "另一步"])
        self.assertIn("已完成", r.stdout)
        r = self.p.run(["phase", "list"])
        self.assertIn("T1", r.stdout)

    def test_digest_uses_ledger(self):
        self.p.run(["task", "add", "登录"])
        r = self.p.run(["digest"])
        self.assertIn("未完成任务：T1 登录", r.stdout)
        self.assertIn("task done <T#>", r.stdout)


if __name__ == "__main__":
    unittest.main()
