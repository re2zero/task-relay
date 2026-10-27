# -*- coding: utf-8 -*-
"""P0/P2 并发语义：CAS 认领、多进程抢认领唯一赢家、链锁防双链、lanes 并行分发。"""

import json
import os
import subprocess
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import RELAY, TempProject  # noqa: E402


def _spawn_claims(project, n=6):
    """并发起 n 个 `task claim T1` 子进程，返回 (成功数, 最终 claimed_by)。"""
    procs = [
        subprocess.Popen([sys.executable, RELAY, "task", "claim", "T1", f"race-{i}"],
                         env={**os.environ, "ZCODE_PROJECT_DIR": project.path},
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
        for i in range(1, n + 1)
    ]
    outs = [p.communicate()[0] for p in procs]
    won = sum(1 for o in outs if "已认领" in o)
    return won, project.plan()["tasks"][0].get("claimed_by")


class ClaimCastTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.p.run(["task", "add", "试金石", "--verify", "true"])

    def tearDown(self):
        self.p.cleanup()

    def test_second_claim_rejected_while_lease_fresh(self):
        r = self.p.run(["task", "claim", "T1", "会话A"])
        self.assertIn("已认领", r.stdout)
        r = self.p.run(["task", "claim", "T1", "会话B"])
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("认领被拒", r.stdout + r.stderr)
        self.assertIn("会话A", r.stdout + r.stderr)
        self.assertEqual(self.p.plan()["tasks"][0]["claimed_by"], "会话A")

    def test_force_claim_preempts(self):
        self.p.run(["task", "claim", "T1", "会话A"])
        r = self.p.run(["task", "claim", "T1", "会话B", "--force"])
        self.assertIn("已认领", r.stdout)
        self.assertEqual(self.p.plan()["tasks"][0]["claimed_by"], "会话B")

    def test_concurrent_claims_single_winner(self):
        won, holder = _spawn_claims(self.p, n=6)
        self.assertEqual(won, 1, "并发认领必须恰有一个赢家（CAS）")
        self.assertTrue(holder and holder.startswith("race-"),
                        f"账本持有人应是唯一赢家，实际：{holder}")


class ChainLockTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def test_second_chain_refused(self):
        import fcntl
        lock = open(os.path.join(self.p.path, ".relay", "chain.lock"), "w")
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        try:
            r = self.p.run(["run", "--max", "1"],
                           env_extra={"RELAY_AGENT": "custom", "RELAY_AGENT_CMD": "true"})
            self.assertEqual(r.returncode, 4)
            self.assertIn("防双链", r.stdout)
        finally:
            fcntl.flock(lock.fileno(), fcntl.LOCK_UN)
            lock.close()


class LaneTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()

    def tearDown(self):
        self.p.cleanup()

    def _runs(self):
        with open(os.path.join(self.p.path, ".relay", "runs.jsonl"), encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def test_two_lanes_claim_distinct_tasks_in_one_round(self):
        self.p.run(["task", "add", "左脚", "--verify", "true"])
        self.p.run(["task", "add", "右脚", "--verify", "true"])
        r = self.p.run(["run", "--max", "2", "--lanes", "2"],
                       env_extra={"RELAY_AGENT": "custom", "RELAY_AGENT_CMD": "true"})
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("并行 2 lane", r.stdout)
        recs = self._runs()
        self.assertEqual(len(recs), 2)
        self.assertEqual({rec["round"] for rec in recs}, {1},
                         "两个任务应在同一轮被两条 lane 并行认领")
        self.assertEqual({rec["task"] for rec in recs}, {"T1", "T2"})
        doc = self.p.plan()
        self.assertEqual([t["status"] for t in doc["tasks"]], ["done", "done"])


if __name__ == "__main__":
    unittest.main()
