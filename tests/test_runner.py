# -*- coding: utf-8 -*-
"""P2 执行闭环：run 的退出条件、验收结算、熔断与 runs.jsonl。"""

import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import TempProject  # noqa: E402

AGENT_DONE = ("import json\n"
              "p = json.load(open('.relay/state.json'))\n"
              "p['status'] = 'done'\n"
              "json.dump(p, open('.relay/state.json', 'w'))\n")


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.agent = self.p.write("agent_done.py", AGENT_DONE)

    def tearDown(self):
        self.p.cleanup()

    def _run(self, *extra, agent=None):
        env = {"RELAY_AGENT": "custom",
               "RELAY_AGENT_CMD": agent or f"python3 {self.agent}"}
        return self.p.run(["run", *extra], env_extra=env)

    def test_exit_on_done(self):
        r = self._run("--max", "3")
        self.assertEqual(r.returncode, 0)
        self.assertIn("共 1 轮", r.stdout)
        recs = self._runs()
        self.assertEqual(len(recs), 1)
        self.assertEqual(recs[0]["round"], 1)

    def test_exit_marker(self):
        self.p.write(".relay/PLAN.md",
                     "<!-- RELAY:EXIT -->\n" + self.p.read(".relay/PLAN.md"))
        r = self._run("--max", "3")
        self.assertEqual(r.returncode, 0)
        self.assertIn("共 0 轮", r.stdout)

    def test_max_rounds_fuse(self):
        r = self._run("--max", "2", agent="true")
        self.assertEqual(r.returncode, 2)
        self.assertIn("达到最大轮数 2", r.stdout)

    def test_no_progress_fuse(self):
        r = self._run("--max", "5", "--fuse", "2", agent="true")
        self.assertEqual(r.returncode, 3)
        self.assertIn("无进展", r.stdout)

    def test_task_closed_loop(self):
        self.p.run(["task", "add", "自动任务", "--verify", "true"])
        self.p.run(["task", "add", "挡路任务", "--depends", "T1", "--verify", "false"])
        r = self._run("--max", "2", agent="true")
        doc = self.p.plan()
        self.assertEqual(doc["tasks"][0]["status"], "done")   # 轮后验收闭环
        self.assertEqual(doc["tasks"][1]["status"], "failed")  # false → failed
        self.assertEqual(doc["tasks"][1]["attempts"], 1)
        # 认领与验收都进了日志
        recs = self._runs()
        self.assertEqual(recs[0]["task"], "T1")
        self.assertEqual(recs[1]["task"], "T2")
        # 本轮提示词里带了目标任务
        self.assertIn("T1 自动任务", r.stdout)

    def test_manual_verify_released(self):
        self.p.run(["task", "add", "手动任务"])
        r = self._run("--max", "1", "--fuse", "1", agent="true")
        t = self.p.plan()["tasks"][0]
        self.assertEqual(t["status"], "todo")      # 手动验收未确认 → 释放重试
        self.assertEqual(t["attempts"], 1)
        self.assertIn("释放认领", r.stdout)

    def test_all_tasks_done_exits(self):
        self.p.run(["task", "add", "甲", "--verify", "true"])
        self.p.run(["task", "done", "T1"])
        r = self._run("--max", "3", agent="true")
        self.assertEqual(r.returncode, 0)
        self.assertIn("全部完成", r.stdout)

    def _runs(self):
        with open(os.path.join(self.p.path, ".relay", "runs.jsonl"),
                  encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]


class LaunchInjectionTests(unittest.TestCase):
    """worker 提示词经 env 注入：任务标题里的 shell 元字符必须原样到达宿主 CLI。"""

    CAPTURE = ('import json, sys\n'
               'with open(".relay/captured.json", "w", encoding="utf-8") as f:\n'
               '    json.dump(sys.argv[1:], f, ensure_ascii=False)\n')

    def setUp(self):
        self.p = TempProject()
        self.cap = self.p.write("capture.py", self.CAPTURE)

    def tearDown(self):
        self.p.cleanup()

    def test_task_title_metacharacters_are_literal_argv(self):
        title = '标题$(touch PWNED) `touch PWNED2` $HOME "q" \\ end'
        self.p.run(["task", "add", title, "--verify", "true"])
        tpl = f'python3 {self.cap} "{{prompt}}" "{{cwd}}"'
        r = self.p.run(["run", "--max", "1"], env_extra={
            "RELAY_AGENT": "custom", "RELAY_AGENT_CMD": tpl})
        self.assertIn("达到最大轮数 1", r.stdout)
        argv = json.loads(self.p.read(".relay/captured.json"))
        self.assertEqual(len(argv), 2)
        self.assertIn(title, argv[0])              # 元字符原样保留
        self.assertEqual(argv[1], self.p.path)     # cwd 也按一个词注入
        for pwned in ("PWNED", "PWNED2"):
            self.assertFalse(os.path.exists(os.path.join(self.p.path, pwned)))


class NoAutoTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.p.write(".relay/journal/HANDOFF-01.md", "# HANDOFF-01\n\n## 一句话状态\nx\n")

    def tearDown(self):
        self.p.cleanup()

    def test_no_auto_suppresses_scheduling(self):
        r = self.p.run(["handoff"], env_extra={"RELAY_NO_AUTO": "1"})
        self.assertNotIn("【自动接力】", r.stdout)
        self.assertFalse(self.p.state().get("pending_auto_relay"))
        r = self.p.run(["handoff"])  # 不带环境变量 → 照常置位
        self.assertIn("【自动接力】", r.stdout)
        self.assertTrue(self.p.state().get("pending_auto_relay"))


if __name__ == "__main__":
    unittest.main()
