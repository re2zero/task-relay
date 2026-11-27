# -*- coding: utf-8 -*-
"""T3 runner L1 加固：轮超时杀进程组 / 崩溃计数退避 / 心跳 / 预算熔断。

判定全部用确定性信号：runs.jsonl 的 exit、账本 crash_count/status、
heartbeat mtime、进程退出码——不看模型自述。
"""

import json
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import ROOT, TempProject  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "core"))
from relay_core import runner  # noqa: E402

AGENT_SLEEP = "import time\ntime.sleep(60)\n"


class ConfigParseTests(unittest.TestCase):
    """config.json runner 段的防御性解析（坏值回退缺省，不让链条停摆）。"""

    def test_round_timeout_fallbacks(self):
        d = runner.ROUND_TIMEOUT_DEFAULT
        self.assertEqual(runner._round_timeout({}), d)
        self.assertEqual(runner._round_timeout({"round_timeout_secs": "oops"}), d)
        self.assertEqual(runner._round_timeout({"round_timeout_secs": 0}), d)
        self.assertEqual(runner._round_timeout({"round_timeout_secs": 2.5}), 2.5)

    def test_backoff_fallbacks(self):
        self.assertEqual(runner._backoff_schedule({}), runner.BACKOFF_DEFAULT)
        self.assertEqual(runner._backoff_schedule({"backoff_secs": "oops"}),
                         runner.BACKOFF_DEFAULT)
        self.assertEqual(runner._backoff_schedule({"backoff_secs": ["x", -1]}),
                         runner.BACKOFF_DEFAULT)
        self.assertEqual(runner._backoff_schedule({"backoff_secs": [0, 2]}), (0.0, 2.0))


class RunnerGuardTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.sleep_agent = self.p.write("agent_sleep.py", AGENT_SLEEP)

    def tearDown(self):
        self.p.cleanup()

    def _run(self, *extra, agent=None):
        env = {"RELAY_AGENT": "custom",
               "RELAY_AGENT_CMD": agent or f"python3 {self.sleep_agent}"}
        return self.p.run(["run", *extra], env_extra=env)

    def _config(self, **runner_cfg):
        self.p.write(".relay/config.json",
                     json.dumps({"runner": runner_cfg}, ensure_ascii=False))

    def _runs(self):
        with open(os.path.join(self.p.path, ".relay", "runs.jsonl"),
                  encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def test_round_timeout_kills_and_records(self):
        """超时 → 杀进程组 → exit:"timeout" + crash_count；不跑验收。"""
        self._config(round_timeout_secs=0.4, backoff_secs=[0])
        self.p.run(["task", "add", "慢任务", "--verify", "true"])
        r = self._run("--max", "1", "--fuse", "5")
        self.assertEqual(r.returncode, 2)
        self.assertIn("轮超时", r.stdout)
        t = self.p.plan()["tasks"][0]
        self.assertEqual(t["status"], "todo")     # 未验收，释放待重试
        self.assertIsNone(t["claimed_by"])
        self.assertEqual(t["crash_count"], 1)
        self.assertEqual(self._runs()[0]["exit"], "timeout")

    def test_heartbeat_touched(self):
        """每轮结束 touch .relay/heartbeat（L2 watchdog 判据）。"""
        self.p.run(["task", "add", "手动任务"])
        self.assertEqual(self._run("--max", "1", agent="true").returncode, 2)
        hb = os.path.join(self.p.path, ".relay", "heartbeat")
        self.assertTrue(os.path.exists(hb))
        self.assertLess(time.time() - os.path.getmtime(hb), 120)

    def test_signal_crash_counts(self):
        """异常终止（负返回码）同样走崩溃计数，不跑验收。"""
        self._config(backoff_secs=[0])
        self.p.run(["task", "add", "自杀任务", "--verify", "true"])
        r = self._run("--max", "1", "--fuse", "5", agent="kill -9 $$")
        self.assertEqual(r.returncode, 2)
        self.assertIn("异常退出", r.stdout)
        t = self.p.plan()["tasks"][0]
        self.assertEqual(t["crash_count"], 1)
        self.assertEqual(t["status"], "todo")
        self.assertEqual(self._runs()[0]["exit"], -9)

    def test_crash_does_not_trigger_stall_fuse(self):
        """crash 与 stall 分离：--fuse 1 下连续崩溃仍跑满轮次，不判无进展。"""
        self._config(round_timeout_secs=0.3, backoff_secs=[0])
        self.p.run(["task", "add", "崩溃任务", "--verify", "true"])
        r = self._run("--max", "2", "--fuse", "1")
        self.assertEqual(r.returncode, 2)          # 跑满轮数，而不是 EXIT_NO_PROGRESS(3)
        self.assertNotIn("无进展第", r.stdout)
        self.assertIn("第 2/2 轮", r.stdout)
        t = self.p.plan()["tasks"][0]
        self.assertEqual(t["crash_count"], 2)
        self.assertEqual(t["status"], "todo")

    def test_crash_threshold_blocks_and_backoff(self):
        """累计崩溃 >2 → blocked；连续崩溃轮按 backoff_secs 退避。"""
        self._config(round_timeout_secs=0.3, backoff_secs=[0.2])
        self.p.run(["task", "add", "崩溃任务", "--verify", "true"])
        r = self._run("--max", "3", "--fuse", "1")
        self.assertEqual(r.returncode, 2)
        self.assertIn("崩溃退避", r.stdout)
        self.assertIn("blocked", r.stdout)
        t = self.p.plan()["tasks"][0]
        self.assertEqual(t["status"], "blocked")
        self.assertEqual(t["crash_count"], 3)
        self.assertEqual(len(self._runs()), 3)
        self.assertTrue(all(x["exit"] == "timeout" for x in self._runs()))

    def test_blocked_task_is_bypassed(self):
        """blocked 任务不再被认领，后续轮绕行到其它可执行任务。"""
        self._config(round_timeout_secs=0.25, backoff_secs=[0])
        self.p.run(["task", "add", "崩溃任务", "--verify", "true"])
        self.p.run(["task", "add", "正常任务", "--verify", "true"])
        r1 = self._run("--max", "3", "--fuse", "5")
        self.assertEqual(r1.returncode, 2)
        doc = self.p.plan()
        self.assertEqual(doc["tasks"][0]["status"], "blocked")
        self.assertEqual(doc["tasks"][1]["status"], "todo")

        r2 = self._run("--max", "1", agent="true")
        self.assertEqual(r2.returncode, 2)
        doc = self.p.plan()
        self.assertEqual(doc["tasks"][0]["status"], "blocked")  # 不被重试
        self.assertEqual(doc["tasks"][1]["status"], "done")     # 绕行后正常结算

    def test_budget_fuse_priority_and_persistence(self):
        """预算熔断优先于 stall；used_rounds 跨链持久（重启不清零）。"""
        self.p.run(["task", "add", "手动任务"])
        doc = self.p.plan()
        doc["budget"]["max_rounds"] = 2
        self.p.write(".relay/plan.json",
                     json.dumps(doc, ensure_ascii=False, indent=2))
        # fuse=1：第 2 轮本会 stall 熔断，但预算先到 → EXIT_BUDGET(5)
        r = self._run("--max", "5", "--fuse", "1", agent="true")
        self.assertEqual(r.returncode, 5)
        self.assertIn("预算熔断", r.stdout)
        self.assertNotIn("无进展第", r.stdout)
        doc = self.p.plan()
        self.assertEqual(doc["budget"]["used_rounds"], 2)
        self.assertEqual(len(self._runs()), 2)
        # 下一条链启动前即熔断，不再消耗任何轮次
        r2 = self._run("--max", "5", agent="true")
        self.assertEqual(r2.returncode, 5)
        self.assertIn("启动前", r2.stdout)
        self.assertEqual(len(self._runs()), 2)


if __name__ == "__main__":
    unittest.main()
