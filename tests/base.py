# -*- coding: utf-8 -*-
"""测试公共工具：在临时项目里驱动 relay.py。"""

import os
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RELAY = os.path.join(ROOT, "core", "relay.py")

STRIP_ENV = ("CLAUDE_SESSION_ID", "ZCODE_SESSION_ID", "RELAY_CLI",
             "RELAY_WRITE_GUARD", "ZCODE_PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT",
             "RELAY_PROFILE", "RELAY_NO_AUTO", "RELAY_HEADLESS",
             "PROJECT_DIR", "RELAY_PROJECT_DIR")


def run(args, cwd, stdin="", env_extra=None, timeout=None):
    env = dict(os.environ)
    for k in STRIP_ENV:
        env.pop(k, None)
    env["ZCODE_PROJECT_DIR"] = cwd
    # 看板注册表指向不存在的测试路径：金样输出与机器上真实 Hub 状态解耦（确定性）
    env["RELAY_BOARD_REGISTRY"] = os.path.join(
        tempfile.gettempdir(), f"relay-test-registry-{os.getpid()}.json")
    if env_extra:
        env.update(env_extra)
    return subprocess.run([sys.executable, RELAY] + args, input=stdin, env=env,
                          capture_output=True, text=True, cwd=ROOT,
                          timeout=timeout)


class TempProject:
    """临时被接力项目（自动 init）。"""

    def __init__(self, name="测试计划"):
        self._tmp = tempfile.TemporaryDirectory(prefix="relay-test-")
        self.path = self._tmp.name
        r = run(["init", name], self.path)
        assert r.returncode == 0, r.stderr

    def run(self, args, stdin="", env_extra=None, timeout=None):
        return run(args, self.path, stdin, env_extra, timeout)

    def write(self, rel, content):
        p = os.path.join(self.path, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(content)
        return p

    def read(self, rel):
        with open(os.path.join(self.path, rel), encoding="utf-8") as f:
            return f.read()

    def state(self):
        import json
        return json.loads(self.read(".relay/state.json"))

    def plan(self):
        import json
        return json.loads(self.read(".relay/plan.json"))

    def cleanup(self):
        self._tmp.cleanup()
