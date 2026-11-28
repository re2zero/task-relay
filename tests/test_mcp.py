# -*- coding: utf-8 -*-
"""Node MCP 控制面（relay-mcp.mjs）：协议握手、工具面、守卫与账本接线。

本服务器是 ZCode 适配器私有的「结构化工具壳」（node 单文件、零依赖），
每个工具 shell 出已验证的 relay.py——本测试驱动真实进程做 JSON-RPC 往返。
node 不可用的环境整文件跳过（CI ubuntu 自带 node 必跑）。
"""

import json
import os
import queue
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import TempProject  # noqa: E402

MCP_SERVER = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "adapters", "zcode-plugin", "scripts", "relay-mcp.mjs")

STRIP_ENV = ("CLAUDE_SESSION_ID", "ZCODE_SESSION_ID", "RELAY_CLI",
             "RELAY_WRITE_GUARD", "ZCODE_PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT",
             "RELAY_PROFILE", "RELAY_NO_AUTO", "RELAY_HEADLESS")


class McpClient:
    """最小 stdio JSON-RPC 客户端：驱动 relay-mcp.mjs 真进程。"""

    def __init__(self, cwd):
        env = dict(os.environ)
        for k in STRIP_ENV:
            env.pop(k, None)
        env["ZCODE_PROJECT_DIR"] = cwd  # 同 base.run：环境变量优先于 cwd
        # 看板注册表隔离（同 base.run），且 cwd 即被接力项目根（ZCode 装机形态）
        env["RELAY_BOARD_REGISTRY"] = os.path.join(
            tempfile.gettempdir(), f"relay-mcp-test-{os.getpid()}.json")
        self.proc = subprocess.Popen(
            [shutil.which("node"), MCP_SERVER], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, cwd=cwd,
            env=env, text=True)
        self._lines = queue.Queue()
        threading.Thread(target=self._pump, daemon=True).start()
        self._id = 0
        result = self.rpc("initialize", {"protocolVersion": "2024-11-05",
                                         "capabilities": {},
                                         "clientInfo": {"name": "t", "version": "0"}})["result"]
        self.server_info = result["serverInfo"]
        self.protocol_version = result["protocolVersion"]
        self.notify("notifications/initialized")

    def _pump(self):
        for line in self.proc.stdout:
            self._lines.put(line)

    def rpc(self, method, params=None):
        self._id += 1
        rid = self._id
        self.proc.stdin.write(json.dumps(
            {"jsonrpc": "2.0", "id": rid, "method": method, "params": params}) + "\n")
        self.proc.stdin.flush()
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                line = self._lines.get(timeout=0.2)
            except queue.Empty:
                continue
            msg = json.loads(line)
            if msg.get("id") == rid:
                return msg
        raise AssertionError(f"MCP 往返超时：{method}")

    def notify(self, method):
        self.proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": method}) + "\n")
        self.proc.stdin.flush()

    def call(self, name, arguments=None):
        msg = self.rpc("tools/call", {"name": name, "arguments": arguments or {}})
        content = msg["result"]["content"][0]["text"]
        return msg["result"], content

    def close(self):
        self.proc.kill()
        self.proc.wait(timeout=5)


@unittest.skipUnless(shutil.which("node"), "node 不可用，跳过 MCP 控制面测试")
class McpProtocolTests(unittest.TestCase):
    def setUp(self):
        self.p = TempProject()
        self.client = McpClient(self.p.path)

    def tearDown(self):
        self.client.close()
        self.p.cleanup()

    def test_handshake(self):
        self.assertEqual(self.client.server_info["name"], "relay")
        self.assertTrue(self.client.protocol_version)

    def test_tools_list_has_nine_tools(self):
        tools = self.client.rpc("tools/list")["result"]["tools"]
        names = {t["name"] for t in tools}
        self.assertEqual(names, {
            "relay_status", "relay_next_task", "relay_task_add",
            "relay_task_claim", "relay_task_verify", "relay_task_set",
            "relay_note", "relay_handoff", "relay_digest"})
        for t in tools:
            self.assertIn("description", t)
            self.assertEqual(t["inputSchema"]["type"], "object")

    def test_unknown_method_is_32601(self):
        msg = self.client.rpc("resources/list")
        self.assertEqual(msg["error"]["code"], -32601)

    def test_status_reads_real_ledger(self):
        self.p.run(["task", "add", "写章节", "--verify", "true"])
        _, text = self.client.call("relay_status")
        self.assertIn("测试计划", text)   # 项目名（status 不列任务标题，只报计数）
        self.assertIn("任务账本：0/1", text)

    def test_next_task_and_claim_roundtrip(self):
        self.p.run(["task", "add", "首个任务", "--verify", "true"])
        _, text = self.client.call("relay_next_task")
        self.assertIn("首个任务", text)
        result, text = self.client.call("relay_task_claim", {"task_id": "T1"})
        self.assertNotIn("isError", result)
        self.assertIn("T1", text)

    def test_blocked_requires_reason(self):
        result, text = self.client.call(
            "relay_task_set", {"task_id": "T1", "state": "blocked"})
        self.assertTrue(result.get("isError"))
        self.assertIn("reason", text)

    def test_note_appends_findings(self):
        _, text = self.client.call("relay_note", {"text": "MCP 往返回写验证"})
        self.assertFalse(text.startswith("spawn"))
        findings = open(os.path.join(self.p.path, ".relay", "findings.md"),
                        encoding="utf-8").read()
        self.assertIn("MCP 往返回写验证", findings)

    def test_missing_relay_dir_guard(self):
        result, text = self.client.call(
            "relay_status", {"project_root": tempfile.gettempdir()})
        self.assertTrue(result.get("isError"))
        self.assertIn(".relay", text)


if __name__ == "__main__":
    unittest.main()
