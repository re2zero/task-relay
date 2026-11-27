# -*- coding: utf-8 -*-
"""T5 审计轮：独立会话质量门 / 打回结算 / audit_rounds 上限 / cleanup+裸文件。

判定全部用确定性信号：结论文件首行、账本 audit 字段、ALERT.md、
runs.jsonl、退出码——不看模型自述。集成测试用自定义 agent 脚本模拟
「worker 干活、审计会话写结论」，agent 以账本 audit.status 区分角色：
status=pending 即审计会话，否则是 worker。
"""

import json
import os
import shutil
import subprocess
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import ROOT, TempProject  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "core"))
from relay_core import audit, plan, runner  # noqa: E402

AGENT_AUDIT = '''\
import json, os, pathlib

doc = json.loads(pathlib.Path(".relay/plan.json").read_text(encoding="utf-8"))
task = doc["tasks"][0]
a = task["audit"]
if a["status"] == "pending":
    d = pathlib.Path(".relay/audit")
    d.mkdir(parents=True, exist_ok=True)
    verdict = os.environ.get("AUDIT_VERDICT", "PASS")
    (d / f"{task['id']}-{a['rounds']}.md").write_text(
        verdict + "\\n- 审计意见：src/a.py:1 需补异常处理\\n", encoding="utf-8")
else:
    pathlib.Path("out.txt").write_text("built\\n", encoding="utf-8")
'''

TASK = {
    "id": "T7", "title": "看板渲染", "milestone": "M1",
    "verify": {"type": "shell", "cmd": "python3 -m unittest tests.test_board"},
    "deliver": ["core/relay_core/board.py"],
    "audit": {"status": "fail", "notes": "上轮漏了 HTML 转义", "rounds": 1},
}


class PureTests(unittest.TestCase):
    """无文件系统副作用的纯逻辑：解析 / 提示词 / 裸文件 / shell 安全化。"""

    def test_parse_conclusion_first_line(self):
        self.assertEqual(audit.parse_conclusion("PASS\n- 已核对\n"),
                         ("pass", "- 已核对"))
        self.assertEqual(audit.parse_conclusion("  fail  \n意见一\n意见二"),
                         ("fail", "意见一\n意见二"))
        self.assertEqual(audit.parse_conclusion("**PASS**\n- x")[0], "pass")
        self.assertEqual(audit.parse_conclusion("pass：可以放行")[0], "pass")
        self.assertEqual(audit.parse_conclusion("MAYBE\nPASS")[0], None)
        self.assertEqual(audit.parse_conclusion("### 审计结论\nPASS")[0], None)
        self.assertEqual(audit.parse_conclusion(""), (None, ""))

    def test_build_prompt_has_acceptance_constitution_deliver_and_bare(self):
        checklist = ["1. **验收命令必须真实执行**", "4. **纯 stdlib**"]
        prompt = audit.build_prompt(TASK, checklist, ["?? scratch.tmp"], round_no=2)
        # 验收标准
        self.assertIn("python3 -m unittest tests.test_board", prompt)
        # 宪法清单（逐条）
        self.assertIn("验收命令必须真实执行", prompt)
        self.assertIn("纯 stdlib", prompt)
        # deliver 清单
        self.assertIn("core/relay_core/board.py", prompt)
        # git 裸文件
        self.assertIn("scratch.tmp", prompt)
        # 上轮意见与结论格式
        self.assertIn("上轮漏了 HTML 转义", prompt)
        self.assertIn(".relay/audit/T7-2.md", prompt)
        self.assertIn("PASS", prompt)
        self.assertIn("FAIL", prompt)
        self.assertIn("只审不改", prompt)

    def test_build_prompt_without_deliver_or_dirty(self):
        task = dict(TASK)
        task["deliver"] = []
        task["audit"] = {"status": "none", "notes": "", "rounds": 0}
        prompt = audit.build_prompt(task, [], [], round_no=1)
        self.assertIn("未登记 deliver", prompt)
        self.assertIn("（无）", prompt)
        self.assertIn(".relay/audit/T7-1.md", prompt)

    def test_bare_files_filters_deliver_paths(self):
        bare = audit.bare_files(
            [" M core/relay_core/board.py", "?? src/stray.py", "?? docs/x.md"],
            ["core/relay_core/board.py", "docs/"])
        self.assertEqual(bare, ["?? src/stray.py"])

    def test_porcelain_path_handles_rename_and_quotes(self):
        self.assertEqual(audit._porcelain_path('R  old.py -> new.py'), "new.py")
        self.assertEqual(audit._porcelain_path('?? "a b.txt"'), "a b.txt")

    def test_prompt_injected_via_env_keeps_metacharacters(self):
        tpl = 'host -p "{prompt}" --cwd "{cwd}"'
        cmd, env = runner.render_agent_cmd(
            tpl, '`rm -rf /` $HOME "x" \\ end', "/tmp/p q")
        self.assertIn('"${RELAY_PROMPT}"', cmd)
        self.assertIn('"${RELAY_CWD}"', cmd)
        self.assertNotIn("rm -rf", cmd)                 # 提示词不进命令行
        self.assertEqual(env["RELAY_PROMPT"], '`rm -rf /` $HOME "x" \\ end')
        self.assertEqual(env["RELAY_CWD"], "/tmp/p q")


class LedgerTests(unittest.TestCase):
    """锁内账本回写（进程内，ZCODE_PROJECT_DIR 指到临时项目）。"""

    def setUp(self):
        self.p = TempProject()
        self.p.run(["task", "add", "审计任务", "--verify", "true",
                    "--deliver", "out.txt"])
        self.env = mock.patch.dict(os.environ, {"ZCODE_PROJECT_DIR": self.p.path})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.p.cleanup()

    def _settle(self):
        def fn(doc):
            if not doc:
                return None
            return audit.settle(plan.find_task(doc, "T1"))
        return plan.update_plan(fn)

    def _task(self):
        return plan.find_task(plan.load_plan(), "T1")

    def test_start_round_increments_and_marks_pending(self):
        self.assertEqual(audit.start_round("T1"), 1)
        self.assertEqual(self._task()["audit"],
                         {"status": "pending", "notes": "", "rounds": 1})
        self.assertEqual(audit.start_round("T1"), 2)
        self.assertEqual(self._task()["audit"]["rounds"], 2)
        self.assertIsNone(audit.start_round("T9"))   # 任务不存在

    def test_settle_pass_marks_done(self):
        audit.start_round("T1")
        self.p.write(".relay/audit/T1-1.md", "PASS\n- 已核对交付物\n")
        self.assertEqual(self._settle(), "pass")
        t = self._task()
        self.assertEqual(t["status"], "done")
        self.assertEqual(t["audit"]["status"], "pass")
        self.assertIsNone(t["claimed_by"])

    def test_settle_fail_reopens_and_injects_notes(self):
        audit.start_round("T1")
        self.p.write(".relay/audit/T1-1.md", "FAIL\n- src/a.py:1 未处理异常\n")
        self.assertEqual(self._settle(), "fail")
        t = self._task()
        self.assertEqual(t["status"], "todo")       # 打回待整改
        self.assertEqual(t["audit"]["status"], "fail")
        self.assertIn("src/a.py:1", t["audit"]["notes"])

    def test_settle_over_round_limit_blocks_and_alerts(self):
        for _ in range(3):
            audit.start_round("T1")
        self.p.write(".relay/audit/T1-3.md", "FAIL\n- 第三轮仍不达标\n")
        self.assertEqual(self._settle(), "fail")
        t = self._task()
        self.assertEqual(t["status"], "blocked")
        alert = self.p.read(".relay/ALERT.md")
        self.assertIn("审计轮次超限", alert)
        self.assertIn("T1", alert)
        self.assertIn("task todo T1", alert)

    def test_settle_missing_doc_is_fail(self):
        audit.start_round("T1")   # 不起会话、不落结论文件
        self.assertEqual(self._settle(), "fail")
        t = self._task()
        self.assertEqual(t["status"], "todo")
        self.assertIn("审计结论缺失", t["audit"]["notes"])

    def test_config_defaults_and_overrides(self):
        self.assertFalse(audit.enabled())
        self.assertEqual(audit.max_rounds(), 2)
        self.p.write(".relay/config.json", json.dumps(
            {"audit": {"enabled": True, "max_rounds": 3}}))
        self.assertTrue(audit.enabled())
        self.assertEqual(audit.max_rounds(), 3)
        self.p.write(".relay/config.json", "not-json")
        self.assertFalse(audit.enabled())
        self.assertEqual(audit.max_rounds(), 2)
        self.p.write(".relay/config.json", json.dumps(
            {"audit": {"enabled": "on", "max_rounds": 0}}))
        self.assertTrue(audit.enabled())
        self.assertEqual(audit.max_rounds(), 2)


@unittest.skipUnless(shutil.which("git"), "需要 git 才能验证裸文件口径")
class GitMaterialTests(unittest.TestCase):
    """git status 裸文件：.relay/ 内部产物不算，deliver 覆盖的不算。"""

    def setUp(self):
        self.p = TempProject()
        self.p.write("src/a.py", "x = 1\n")
        self.p.write(".relay/work/T1/scratch.txt", "tmp\n")
        subprocess.run(["git", "init", "-q"], cwd=self.p.path, check=True)

    def tearDown(self):
        self.p.cleanup()

    def test_git_dirty_excludes_relay_internals(self):
        rows = audit.git_dirty(self.p.path)
        self.assertTrue(any("src/a.py" in r or "?? src/" in r for r in rows))
        self.assertFalse(any(".relay" in r for r in rows))

    def test_bare_files_reports_unregistered_deliverables(self):
        self.p.write("out.txt", "ok\n")
        rows = audit.git_dirty(self.p.path)
        bare = audit.bare_files(rows, ["out.txt"])
        self.assertFalse(any("out.txt" in r for r in bare))
        self.assertTrue(any("src" in r for r in bare))

    def test_done_tail_runs_cleanup_and_reports_bare(self):
        self.p.write("out.txt", "ok\n")
        self.p.write("stray.bin", "bad\n")
        task = {"id": "T1", "deliver": ["out.txt"],
                "cleanup": "rm -rf .relay/work/T1/"}
        rc, bare = audit.done_tail(task, root=self.p.path)
        self.assertEqual(rc, 0)
        self.assertFalse(os.path.exists(os.path.join(self.p.path, ".relay/work/T1")))
        self.assertTrue(any("stray.bin" in b for b in bare))
        self.assertFalse(any("out.txt" in b for b in bare))


class RunnerAuditTests(unittest.TestCase):
    """runner 结算接线：审计会话真被拉起、结论文件驱动 done/打回/blocked。"""

    def setUp(self):
        self.p = TempProject()
        self.agent = self.p.write("agent_audit.py", AGENT_AUDIT)

    def tearDown(self):
        self.p.cleanup()

    def _env(self, verdict=None):
        env = {"RELAY_AGENT": "custom",
               "RELAY_AGENT_CMD": f"python3 {self.agent}"}
        if verdict:
            env["AUDIT_VERDICT"] = verdict
        return env

    def _add(self):
        self.p.run(["task", "add", "自动任务", "--verify", "true",
                    "--deliver", "out.txt"])

    def _task(self):
        return self.p.plan()["tasks"][0]

    def _runs(self):
        with open(os.path.join(self.p.path, ".relay", "runs.jsonl"),
                  encoding="utf-8") as f:
            return [json.loads(line) for line in f if line.strip()]

    def _enable(self, **cfg):
        self.p.write(".relay/config.json",
                     json.dumps({"audit": dict({"enabled": True}, **cfg)},
                                ensure_ascii=False))

    def test_disabled_by_default(self):
        self._add()
        r = self.p.run(["run", "--max", "2"], env_extra=self._env("PASS"))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertNotIn("审计轮启动", r.stdout)
        t = self._task()
        self.assertEqual(t["status"], "done")
        self.assertEqual(t["audit"]["status"], "none")
        self.assertEqual(len(self._runs()), 1)   # 只有 worker 一轮
        self.assertFalse(os.path.exists(os.path.join(self.p.path, ".relay/audit")))

    def test_audit_pass_flow(self):
        self._enable()
        self._add()
        r = self.p.run(["run", "--max", "2"], env_extra=self._env("PASS"))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("审计轮启动", r.stdout)
        self.assertIn("审计通过", r.stdout)
        t = self._task()
        self.assertEqual(t["status"], "done")
        self.assertEqual(t["audit"]["status"], "pass")
        self.assertEqual(t["audit"]["rounds"], 1)
        doc = self.p.read(".relay/audit/T1-1.md")
        self.assertTrue(doc.startswith("PASS"))
        recs = self._runs()
        self.assertEqual(len(recs), 2)            # worker + 审计会话
        self.assertEqual(recs[1]["kind"], "audit")
        self.assertEqual(recs[1]["verdict"], "pass")
        self.assertEqual(recs[1]["audit_round"], 1)

    def test_audit_fail_reopens_task(self):
        self._enable()
        self._add()
        r = self.p.run(["run", "--max", "1"], env_extra=self._env("FAIL"))
        self.assertIn("审计打回", r.stdout)
        self.assertIn("意见已注入下轮开场简报", r.stdout)
        t = self._task()
        self.assertEqual(t["status"], "todo")
        self.assertEqual(t["audit"]["status"], "fail")
        self.assertIn("src/a.py:1", t["audit"]["notes"])

    def test_audit_rounds_limit_blocks_and_alerts(self):
        self._enable()
        self._add()
        for _ in range(3):
            self.p.run(["run", "--max", "1"], env_extra=self._env("FAIL"))
        t = self._task()
        self.assertEqual(t["status"], "blocked")
        self.assertEqual(t["audit"]["rounds"], 3)
        alert = self.p.read(".relay/ALERT.md")
        self.assertIn("审计轮次超限", alert)
        self.assertIn("T1", alert)

    def test_manual_audit_command(self):
        self._add()
        r = self.p.run(["audit", "T1"], env_extra=self._env("PASS"))
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn("第 1 轮审计：PASS", r.stdout)
        t = self._task()
        self.assertEqual(t["status"], "done")
        self.assertEqual(t["audit"]["status"], "pass")
        # 再手动重审并 FAIL：done 任务被打回 todo，命令退出码 1
        r2 = self.p.run(["audit", "T1"], env_extra=self._env("FAIL"))
        self.assertEqual(r2.returncode, 1)
        t = self._task()
        self.assertEqual(t["status"], "todo")
        self.assertEqual(t["audit"]["rounds"], 2)

    def test_manual_audit_rejects_unknown_task(self):
        self._add()
        r = self.p.run(["audit", "T99"], env_extra=self._env("PASS"))
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("没有匹配的任务", r.stderr)


class LaunchPromptTests(unittest.TestCase):
    """打回意见必须进下一轮 worker 的开场简报（审计闭环的最后一环）。"""

    def setUp(self):
        self.p = TempProject()
        self.p.run(["task", "add", "审计任务", "--verify", "true"])
        doc = self.p.plan()
        doc["tasks"][0]["audit"] = {
            "status": "fail", "notes": "src/a.py:1 补异常处理；补单测",
            "rounds": 1}
        self.p.write(".relay/plan.json", json.dumps(doc, ensure_ascii=False))

    def tearDown(self):
        self.p.cleanup()

    def test_launch_injects_audit_notes(self):
        with mock.patch.dict(os.environ, {"ZCODE_PROJECT_DIR": self.p.path,
                                          "RELAY_PROMPT": ""}):
            task = plan.find_task(plan.load_plan(), "T1")
            proc, prompt = runner._launch("true", task, "custom", 1, 0)
            proc.wait(timeout=10)
        self.assertIn("上轮审计打回意见", prompt)
        self.assertIn("src/a.py:1 补异常处理", prompt)


if __name__ == "__main__":
    unittest.main()
