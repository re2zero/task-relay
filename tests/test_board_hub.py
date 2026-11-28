# -*- coding: utf-8 -*-
"""T12 看板 Hub：多项目发现、路由白名单、守护生命周期（真进程）。"""

import json
import os
import sys
import threading
import time
import unittest
import urllib.request
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from base import TempProject  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)),
                                "..", "core"))
from relay_core import board  # noqa: E402


def _get(url):
    try:
        with urllib.request.urlopen(url, timeout=5) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()
    except (ConnectionError, OSError):
        return 0, b""  # 连接级失败 = 服务已下线


class HubTests(unittest.TestCase):
    def setUp(self):
        self.root = tempfile_root()
        # 隔离注册表（环境变量，进程级含 fork 守护）与端口段，绝不碰真实 Hub
        self._reg_env = os.environ.get("RELAY_BOARD_REGISTRY")
        self._ports = board.PORT_RANGE
        os.environ["RELAY_BOARD_REGISTRY"] = os.path.join(self.root, "registry", "hub.json")
        board.PORT_RANGE = range(18770, 18799)
        board._scan_cache["data"], board._scan_cache["at"] = None, 0.0
        # 两个假项目，各带 .relay/{plan,state,board}.json（真实项目形态）
        for name, percent in (("alpha", 40), ("beta", 100)):
            d = os.path.join(self.root, name, ".relay")
            os.makedirs(d)
            with open(os.path.join(d, "plan.json"), "w") as f:
                json.dump({"project": name, "stage": "execute", "tasks": []}, f)
            with open(os.path.join(d, "state.json"), "w") as f:
                json.dump({"project": name, "status": "active"}, f)
            with open(os.path.join(d, "board.json"), "w") as f:
                json.dump({"project": name, "status": "active", "stage": "execute",
                           "stages": board.STAGES, "percent": percent,
                           "done": percent // 10, "total": 10, "tasks": [],
                           "heartbeat_age": 5, "alert": ""}, f)
        with open(os.path.join(self.root, "alpha", ".relay", "config.json"), "w") as f:
            json.dump({"board": {"scan_roots": [self.root], "scan_depth": 1}}, f)

    def tearDown(self):
        board.hub_stop()
        if self._reg_env is None:
            os.environ.pop("RELAY_BOARD_REGISTRY", None)
        else:
            os.environ["RELAY_BOARD_REGISTRY"] = self._reg_env
        board.PORT_RANGE = self._ports
        board._scan_cache["data"], board._scan_cache["at"] = None, 0.0
        import shutil
        shutil.rmtree(self.root, ignore_errors=True)

    def test_discover_projects(self):
        rows = board.discover_projects(os.path.join(self.root, "alpha", ".relay"))
        names = {r["name"] for r in rows}
        self.assertIn("alpha", names)
        self.assertIn("beta", names)
        beta = next(r for r in rows if r["name"] == "beta")
        self.assertEqual(beta["percent"], 100)

    def test_hub_routes(self):
        srv = board.make_server("127.0.0.1", 0, os.path.join(self.root, "alpha", ".relay"))
        port = srv.server_address[1]
        th = threading.Thread(target=srv.serve_forever, daemon=True)
        th.start()
        try:
            st, body = _get(f"http://127.0.0.1:{port}/hub.json")
            self.assertEqual(st, 200)
            projects = {p["name"] for p in json.loads(body)["projects"]}
            self.assertEqual(projects, {"alpha", "beta"})
            st, body = _get(f"http://127.0.0.1:{port}/board.json?p=beta")
            self.assertEqual(st, 200)
            self.assertEqual(json.loads(body)["project"], "beta")
            st, _ = _get(f"http://127.0.0.1:{port}/board.json?p=missing")
            self.assertEqual(st, 404)
            st, body = _get(f"http://127.0.0.1:{port}/")
            self.assertEqual(st, 200)
            self.assertIn(b"board-data", body)  # 应用页内联数据
            st, _ = _get(f"http://127.0.0.1:{port}/nope.txt")
            self.assertEqual(st, 404)
        finally:
            srv.shutdown()
            srv.server_close()

    def test_daemon_lifecycle(self):
        reg, fresh = board.hub_start(os.path.join(self.root, "alpha", ".relay"))
        self.assertTrue(fresh)
        self.assertTrue(board.hub_registry())
        st, _ = _get(f"http://127.0.0.1:{reg['port']}/hub.json")
        self.assertEqual(st, 200)
        reg2, fresh2 = board.hub_start(os.path.join(self.root, "alpha", ".relay"))
        self.assertFalse(fresh2)                      # 幂等
        self.assertEqual(reg2["port"], reg["port"])
        self.assertTrue(board.hub_stop())             # 停止
        self.assertFalse(board.hub_registry())
        self.assertFalse(board.hub_stop())            # 再停=未运行

    def test_api_stop_graceful(self):
        reg, _ = board.hub_start(os.path.join(self.root, "alpha", ".relay"))
        url = f"http://127.0.0.1:{reg['port']}"
        req = urllib.request.Request(f"{url}/api/stop", method="POST", data=b"")
        with urllib.request.urlopen(req, timeout=5) as r:
            self.assertEqual(r.status, 200)
        # 守护受控退场：注册表被清
        deadline = time.time() + 5
        while board.hub_registry() and time.time() < deadline:
            time.sleep(0.1)
        self.assertFalse(board.hub_registry())
        st, _ = _get(f"{url}/hub.json")               # 服务已下线（连接拒绝/复位）
        self.assertEqual(st, 0)


def tempfile_root():
    import tempfile
    return tempfile.mkdtemp(prefix="relay-hub-test-")


if __name__ == "__main__":
    unittest.main()
