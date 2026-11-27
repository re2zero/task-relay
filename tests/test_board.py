# -*- coding: utf-8 -*-
"""T7 看板：md/html 双输出、账本投影、HTML 转义、结算侧刷新。"""

import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import TempProject  # noqa: E402


class BoardTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.p.run(["task", "add", "登录", "--verify", "true"])
        self.p.run(["task", "add", "支付", "--verify", "true", "--depends", "T1"])

    def tearDown(self):
        self.p.cleanup()

    def render(self):
        r = self.p.run(["board"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        return self.p.read(".relay/board.md"), self.p.read(".relay/board.html")

    def test_md_and_html_are_same_projection(self):
        md, html = self.render()
        for text in (md, html):
            self.assertIn("测试计划", text)
            self.assertIn("T1", text)
            self.assertIn("支付", text)
            self.assertIn("阶段：execute", text)
        self.assertIn("0/2 done", md)
        self.assertIn("0/2 done", html)
        self.assertIn("| ID | 任务 | 状态 |", md)
        self.assertIn("<!doctype html>", html)
        self.assertIn("<style>", html)   # 单文件内联 CSS

    def test_html_escapes_task_text(self):
        self.p.run(["task", "add", "<script>alert(1)</script>", "--verify", "true"])
        _, html = self.render()
        self.assertNotIn("<script>alert(1)</script>", html)
        self.assertIn("&lt;script&gt;", html)

    def test_reads_runs_audit_alert_and_heartbeat(self):
        self.p.write(".relay/heartbeat", "")
        self.p.write(".relay/ALERT.md", "# ALERT\n链停了\n")
        self.p.write(".relay/runs.jsonl", "\n".join([
            json.dumps({"round": 3, "ts": "T", "task": "T1", "exit": 0, "secs": 1.5}),
            "not-json",
        ]) + "\n")
        self.p.write(".relay/audit/T1-1.md", "PASS\n- 验收真实执行\n")
        md, html = self.render()
        self.assertIn("⚠ ALERT", md)
        self.assertIn("链停了", md)
        self.assertIn("T1-1.md", md)
        self.assertIn("PASS", md)
        self.assertIn("| 3 | T | T1 | 0 | 1.5 |", md)
        self.assertIn("心跳：", md)
        self.assertIn("链停了", html)

    def test_verify_refreshes_board(self):
        self.p.run(["board"])
        r = self.p.run(["task", "verify", "T1"])
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        md = self.p.read(".relay/board.md")
        self.assertIn("1/2 done", md)
        self.assertIn("| T1 | 登录 | done |", md)


if __name__ == "__main__":
    unittest.main()
