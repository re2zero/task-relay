# -*- coding: utf-8 -*-
"""T6 watchdog：心跳判据组合 / 休眠免疫 / ALERT / systemd install 文案。

判定全部走确定性信号（心跳 mtime、chain.lock、账本 budget.used_restarts、
watchdog.json 采样）；拉起链条用 mock 注入，测试绝不真的启动 runner。
"""

import contextlib
import io
import json
import os
import sys
import time
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import ROOT, TempProject  # noqa: E402

sys.path.insert(0, os.path.join(ROOT, "core"))
from relay_core import watchdog  # noqa: E402


def _touch(path, age_secs=0):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a", encoding="utf-8"):
        pass
    t = time.time() - age_secs
    os.utime(path, (t, t))


class WatchdogCase(unittest.TestCase):
    """临时项目 + 进程内 watchdog（env 指向临时 .relay，拉起链条 mock）。"""

    def setUp(self):
        self.p = TempProject("watchdog测试")
        self.env = mock.patch.dict(os.environ, {"ZCODE_PROJECT_DIR": self.p.path})
        self.env.start()
        self.spawn_patch = mock.patch.object(watchdog, "_spawn_chain",
                                             return_value=4242)
        self.spawn = self.spawn_patch.start()
        self.relay_dir = os.path.join(self.p.path, ".relay")

    def tearDown(self):
        self.spawn_patch.stop()
        self.env.stop()
        self.p.cleanup()

    def add_task(self, title="任务"):
        r = self.p.run(["task", "add", title, "--verify", "true"])
        self.assertEqual(r.returncode, 0, r.stderr)

    def heartbeat(self, age_secs):
        _touch(os.path.join(self.relay_dir, "heartbeat"), age_secs)

    def edit_plan(self, fn):
        doc = self.p.plan()
        fn(doc)
        self.p.write(".relay/plan.json",
                     json.dumps(doc, ensure_ascii=False, indent=2))

    def write_wd_state(self, data):
        self.p.write(".relay/watchdog.json",
                     json.dumps(data, ensure_ascii=False))


class CheckCriteriaTests(WatchdogCase):
    def test_restart_when_stale_heartbeat(self):
        """计划未完 + 链锁空闲 + 心跳超龄 → 拉链并计一次重启。"""
        self.add_task()
        self.heartbeat(3600)
        res = watchdog.check_once()
        self.assertEqual(res["action"], "restart")
        self.spawn.assert_called_once_with(["run", "--max", "8"])
        self.assertEqual(self.p.plan()["budget"]["used_restarts"], 1)
        self.assertFalse(os.path.exists(os.path.join(self.relay_dir, "ALERT.md")))
        self.assertIn("拉起链条", self.p.read(".relay/watchdog.log"))

    def test_idle_when_heartbeat_fresh(self):
        """心跳新鲜（链条刚死或交互会话在跑）→ 不动作。"""
        self.add_task()
        self.heartbeat(0)
        res = watchdog.check_once()
        self.assertEqual(res["action"], "idle")
        self.spawn.assert_not_called()
        self.assertEqual(self.p.plan()["budget"].get("used_restarts", 0), 0)

    def test_missing_heartbeat_counts_as_stale(self):
        self.add_task()
        res = watchdog.check_once()
        self.assertEqual(res["action"], "restart")

    def test_busy_when_chain_lock_held(self):
        """chain.lock 被 runner 持有 → 心跳再老也不抢拉。"""
        self.add_task()
        self.heartbeat(3600)
        import fcntl
        f = open(os.path.join(self.relay_dir, "chain.lock"), "a+")
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            res = watchdog.check_once()
        finally:
            fcntl.flock(f.fileno(), fcntl.LOCK_UN)
            f.close()
        self.assertEqual(res["action"], "busy")
        self.spawn.assert_not_called()

    def test_overlap_lock_skips(self):
        """上一次检查未结束（watchdog.lock 被占）→ 本次跳过。"""
        self.add_task()
        self.heartbeat(3600)
        import fcntl
        f = open(os.path.join(self.relay_dir, "watchdog.lock"), "a+")
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            res = watchdog.check_once()
        finally:
            fcntl.flock(f.fileno(), fcntl.LOCK_UN)
            f.close()
        self.assertEqual(res["action"], "overlap")
        self.spawn.assert_not_called()

    def test_done_plan_no_action(self):
        self.add_task()
        self.p.run(["task", "done", "T1"])
        self.heartbeat(3600)
        res = watchdog.check_once()
        self.assertEqual(res["action"], "done")
        self.spawn.assert_not_called()

    def test_exit_marker_no_action(self):
        self.add_task()
        self.p.write(".relay/PLAN.md",
                     self.p.read(".relay/PLAN.md") + "\n<!-- RELAY:EXIT -->\n")
        self.heartbeat(3600)
        res = watchdog.check_once()
        self.assertEqual(res["action"], "done")
        self.spawn.assert_not_called()

    def test_no_plan_no_action(self):
        res = watchdog.check_once()   # TempProject init 后尚无 plan.json
        self.assertEqual(res["action"], "noplan")
        self.spawn.assert_not_called()

    def test_config_stale_threshold_override(self):
        """config.json watchdog.heartbeat_stale_secs 可收紧阈值。"""
        self.add_task()
        self.heartbeat(120)
        self.p.write(".relay/config.json",
                     json.dumps({"watchdog": {"heartbeat_stale_secs": 60}}))
        res = watchdog.check_once()
        self.assertEqual(res["action"], "restart")

    def test_launch_args_override(self):
        self.add_task()
        self.heartbeat(3600)
        self.p.write(".relay/config.json",
                     json.dumps({"watchdog": {"launch_args": ["run", "--once"]}}))
        watchdog.check_once()
        self.spawn.assert_called_once_with(["run", "--once"])

    def test_spawn_failure_is_reported_and_counted(self):
        """拉起失败不抛栈：记 error + 消耗一次重启额度，下次检查重试。"""
        self.add_task()
        self.heartbeat(3600)
        self.spawn.side_effect = OSError("no such binary")
        res = watchdog.check_once()
        self.assertEqual(res["action"], "error")
        self.assertIn("no such binary", res["message"])
        self.assertEqual(self.p.plan()["budget"]["used_restarts"], 1)
        self.assertIn("拉起链条失败", self.p.read(".relay/watchdog.log"))

    def test_cli_check_dry_run(self):
        """CLI --dry-run 只报告，不消耗重启计数、不拉链。"""
        self.add_task()
        self.heartbeat(3600)
        r = self.p.run(["watchdog", "check", "--dry-run"])
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertIn("dry-run", r.stdout)
        self.assertEqual(self.p.plan()["budget"].get("used_restarts", 0), 0)


class SleepImmunityTests(WatchdogCase):
    def test_slept_skips_even_if_heartbeat_stale(self):
        """墙钟走了 1h 但 uptime 只走 10s（系统睡过）→ 跳过判定。"""
        self.add_task()
        self.heartbeat(7200)
        self.write_wd_state({"last_uptime": 100.0, "last_wall": 1000.0})
        with mock.patch.object(watchdog, "_read_uptime", return_value=110.0):
            res = watchdog.check_once(now_wall=4600.0)
        self.assertEqual(res["action"], "slept")
        self.spawn.assert_not_called()
        st = json.loads(self.p.read(".relay/watchdog.json"))
        self.assertEqual(st["last_uptime"], 110.0)
        self.assertEqual(st["last_wall"], 4600.0)
        self.assertIn("休眠免疫", self.p.read(".relay/watchdog.log"))

    def test_slept_pure_thresholds(self):
        self.assertFalse(watchdog._slept(None, None, 1.0, 2.0, 60))
        self.assertFalse(watchdog._slept(100.0, 1000.0, 110.0, 1065.0, 60))
        self.assertTrue(watchdog._slept(100.0, 1000.0, 110.0, 3700.0, 60))
        self.assertFalse(watchdog._slept(100.0, 1000.0, 110.0, 900.0, 60))  # 时钟回拨

    def test_normal_uptime_not_slept(self):
        self.add_task()
        self.heartbeat(3600)
        # 模拟时钟也是墙钟推进的：心跳 mtime 相对模拟 now 超龄
        now = 1305.0
        hb = os.path.join(self.relay_dir, "heartbeat")
        os.utime(hb, (now - 3600, now - 3600))
        self.write_wd_state({"last_uptime": 100.0, "last_wall": 1000.0})
        with mock.patch.object(watchdog, "_read_uptime", return_value=400.0):
            res = watchdog.check_once(now_wall=now)
        self.assertEqual(res["action"], "restart")


class RestartBudgetTests(WatchdogCase):
    def test_progress_resets_restart_budget(self):
        """上次检查后任务状态有变化 → 重启计数清零，额度恢复。"""
        self.add_task()
        self.edit_plan(lambda d: d["budget"].update(
            {"max_restarts": 3, "used_restarts": 3}))
        self.write_wd_state({"progress_fp": json.dumps({"T1": "done"},
                                                       sort_keys=True)})
        self.heartbeat(3600)
        res = watchdog.check_once()
        self.assertEqual(res["action"], "restart")
        self.assertEqual(self.p.plan()["budget"]["used_restarts"], 1)

    def test_alert_when_restart_budget_exhausted(self):
        """无进展且 used_restarts 达上限 → 写 ALERT.md 停手，不拉链。"""
        self.add_task()
        self.edit_plan(lambda d: d["budget"].update(
            {"max_restarts": 3, "used_restarts": 3}))
        self.write_wd_state({"progress_fp": json.dumps({"T1": "todo"},
                                                       sort_keys=True)})
        self.heartbeat(3600)
        res = watchdog.check_once()
        self.assertEqual(res["action"], "alert")
        self.spawn.assert_not_called()
        alert = self.p.read(".relay/ALERT.md")
        self.assertIn("ALERT", alert)
        self.assertIn("重启", alert)
        self.assertIn("watchdog reset", alert)
        self.assertEqual(self.p.plan()["budget"]["used_restarts"], 3)

    def test_alert_is_idempotent_and_logged(self):
        """ALERT 已存在时不重复写盘，只追加日志。"""
        self.add_task()
        self.edit_plan(lambda d: d["budget"].update(
            {"max_restarts": 0, "used_restarts": 0}))
        self.heartbeat(3600)
        watchdog.check_once()
        first = self.p.read(".relay/ALERT.md")
        watchdog.check_once()
        self.assertEqual(first, self.p.read(".relay/ALERT.md"))
        self.assertIn("ALERT.md 已存在", self.p.read(".relay/watchdog.log"))


class InstallTests(WatchdogCase):
    def test_dry_run_prints_systemd_units(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = watchdog.cmd_install(["--dry-run"])
        text = out.getvalue()
        self.assertEqual(rc, 0)
        self.assertIn("OnUnitActiveSec=5min", text)
        self.assertIn("WorkingDirectory=", text)
        self.assertIn("Environment=PATH=", text)   # systemd PATH 不含 nvm node 目录
        self.assertIn("watchdog check", text)
        self.assertIn("linger", text)
        timer = os.path.join(watchdog._systemd_dir(), watchdog._unit_base() + ".timer")
        self.assertFalse(os.path.exists(timer))   # dry-run 不落盘

    def test_cron_fallback_without_systemd(self):
        out = io.StringIO()
        with mock.patch.object(watchdog, "_systemd_available", return_value=False), \
                contextlib.redirect_stdout(out):
            rc = watchdog.cmd_install([])
        text = out.getvalue()
        self.assertEqual(rc, 1)
        self.assertIn("*/5 * * * *", text)
        self.assertIn("watchdog check", text)
        self.assertIn("systemd", text)

    def test_install_writes_units_when_systemd_available(self):
        """systemd 可用路径：写单元 + daemon-reload/enable（mock 掉 systemctl）。"""
        with mock.patch.object(watchdog, "_systemd_available", return_value=True), \
                mock.patch.object(watchdog, "_systemctl") as systemctl, \
                mock.patch.dict(os.environ, {
                    "SESSION_RELAY_SYSTEMD_DIR":
                        os.path.join(self.p.path, "units")}), \
                contextlib.redirect_stdout(io.StringIO()):
            systemctl.return_value = mock.Mock(returncode=0, stderr="")
            rc = watchdog.cmd_install([])
            self.assertEqual(rc, 0)
            timer = os.path.join(self.p.path, "units",
                                 watchdog._unit_base() + ".timer")
            service = os.path.join(self.p.path, "units",
                                   watchdog._unit_base() + ".service")
            self.assertTrue(os.path.exists(timer))
            self.assertTrue(os.path.exists(service))
            self.assertIn("WorkingDirectory=", self.p.read("units/"
                                                           + watchdog._unit_base() + ".service"))
            self.assertEqual(systemctl.call_count, 2)

    def test_uninstall_removes_units(self):
        with mock.patch.object(watchdog, "_systemd_available", return_value=True), \
                mock.patch.object(watchdog, "_systemctl") as systemctl, \
                mock.patch.dict(os.environ, {
                    "SESSION_RELAY_SYSTEMD_DIR":
                        os.path.join(self.p.path, "units")}), \
                contextlib.redirect_stdout(io.StringIO()):
            systemctl.return_value = mock.Mock(returncode=0, stderr="")
            watchdog.cmd_install([])
            watchdog.cmd_uninstall([])
        self.assertFalse(os.path.exists(os.path.join(
            self.p.path, "units", watchdog._unit_base() + ".timer")))


class StatusResetTests(WatchdogCase):
    def test_status_reports_criteria(self):
        self.add_task()
        self.heartbeat(30)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            rc = watchdog.cmd_status([])
        text = out.getvalue()
        self.assertEqual(rc, 0)
        self.assertIn("心跳", text)
        self.assertIn("重启计数", text)
        self.assertIn("定时器", text)

    def test_reset_clears_alert_and_counter(self):
        self.add_task()
        self.edit_plan(lambda d: d["budget"].update({"used_restarts": 5}))
        self.p.write(".relay/ALERT.md", "alert")
        self.write_wd_state({"checks": 2})
        with contextlib.redirect_stdout(io.StringIO()):
            rc = watchdog.cmd_reset([])
        self.assertEqual(rc, 0)
        self.assertEqual(self.p.plan()["budget"]["used_restarts"], 0)
        self.assertFalse(os.path.exists(os.path.join(self.relay_dir, "ALERT.md")))
        self.assertFalse(os.path.exists(os.path.join(self.relay_dir,
                                                     "watchdog.json")))


class HookHeartbeatTests(unittest.TestCase):
    """钩子侧心跳：SessionStart/UserPromptSubmit/Stop 只 utime，必须极轻。"""

    def setUp(self):
        self.p = TempProject("钩子心跳测试")

    def tearDown(self):
        self.p.cleanup()

    def test_session_start_touches_heartbeat(self):
        hb = os.path.join(self.p.path, ".relay", "heartbeat")
        self.assertFalse(os.path.exists(hb))
        r = self.p.run(["hook", "session-start"],
                       stdin=json.dumps({"session_id": "sess_hb",
                                         "reason": "startup"}))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertTrue(os.path.exists(hb))
        self.assertLess(time.time() - os.path.getmtime(hb), 60)

    def test_user_prompt_and_stop_touch_heartbeat(self):
        hb = os.path.join(self.p.path, ".relay", "heartbeat")
        _touch(hb, 3600)
        r = self.p.run(["hook", "user-prompt"],
                       stdin=json.dumps({"session_id": "sess_hb"}))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertLess(time.time() - os.path.getmtime(hb), 60)
        _touch(hb, 3600)
        r = self.p.run(["hook", "stop"],
                       stdin=json.dumps({"session_id": "sess_hb"}))
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertLess(time.time() - os.path.getmtime(hb), 60)

    def test_heartbeat_not_created_outside_relay_project(self):
        """非接力项目（无 .relay/state.json）钩子不落心跳文件。"""
        import subprocess
        import tempfile

        with tempfile.TemporaryDirectory(prefix="relay-noproj-") as d:
            env = dict(os.environ)
            env["ZCODE_PROJECT_DIR"] = d
            subprocess.run([sys.executable, os.path.join(ROOT, "core", "relay.py"),
                            "hook", "session-start"],
                           input=json.dumps({"session_id": "sess_x"}),
                           env=env, capture_output=True, text=True)
            self.assertFalse(os.path.exists(os.path.join(d, ".relay", "heartbeat")))


if __name__ == "__main__":
    unittest.main()
