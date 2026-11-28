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
        self.assertIn("阶段：execute", md)
        # v2 html 为内联 JSON + JS 渲染：阶段在 payload 与阶段流水条里
        self.assertIn('"stage": "execute"', html)
        self.assertIn('"clarify"', html)
        self.assertIn("0/2 done", md)
        # v2 html 进度由 JS 现算：静态层断言数据投影
        self.assertIn('"done": 0', html)
        self.assertIn('"total": 2', html)
        self.assertIn("| ID | 任务 | 状态 |", md)
        self.assertIn("<!doctype html>", html)
        self.assertIn("<style>", html)   # 单文件内联 CSS
        self.assertIn('id="board-data"', html)  # 内联数据（file:// 直开=静态快照）

    def test_html_escapes_task_text(self):
        self.p.run(["task", "add", "<script>alert(1)</script>", "--verify", "true"])
        _, html = self.render()
        # v2 契约：payload 内 `</` 必须转义为 `<\/`（防提前闭合 script 标签），
        # JS 端 esc() 在插入 DOM 前转义——服务端不出现可闭合标签的原样序列
        self.assertNotIn("<script>alert(1)</script>", html)
        self.assertIn("<\\/script>", html)
        self.assertIn("alert(1)", html)  # 原文保留在数据里，由 JS 端转义展示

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

    def test_v3_kanban_drawer_budget(self):
        _, html = self.render()
        # 泳道 kanban 五列 + 任务详情抽屉 + Hub 探测入口
        for marker in ('class="kanban"', "待办", "进行中", "已完成", "drawer(", "hub.json"):
            self.assertIn(marker, html)
        d = json.loads(self.p.read(".relay/board.json"))
        self.assertIn("budget", d)
        self.assertIn("watchdog_restarts", d)


if __name__ == "__main__":
    unittest.main()
