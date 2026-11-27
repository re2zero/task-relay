# -*- coding: utf-8 -*-
"""黄金回放：新内核（缺省 generic profile）必须复现 0.x 的逐字节行为。

样本由 tools/make-golden.py 用重构前的 core/relay.py 生成（tests/golden/）；
时间戳做归一化，state.json 做语义对比（剥掉易变时间字段）。
"""

import importlib.util
import json
import os
import re
import sys
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

_spec = importlib.util.spec_from_file_location(
    "make_golden", os.path.join(ROOT, "tools", "make-golden.py"))
mg = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mg)

GOLDEN = os.path.join(ROOT, "tests", "golden")
NEW_RELAY = os.path.join(ROOT, "core", "relay.py")

TS_RE = re.compile(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}")
TMP_RE = re.compile(r"/tmp/relay-(?:golden|replay)-[A-Za-z0-9_]+")
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
VOLATILE_KEYS = {"updated", "created", "started", "ended", "at"}


def normalize(text):
    return DATE_RE.sub("<DATE>", TS_RE.sub("<TS>", TMP_RE.sub("<TMP>", text)))


def scrub(obj):
    if isinstance(obj, dict):
        return {
            k: ("<TS>" if (k in VOLATILE_KEYS and isinstance(v, str)) else scrub(v))
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [scrub(x) for x in obj]
    return obj


def load_golden(name):
    with open(os.path.join(GOLDEN, name), encoding="utf-8") as f:
        return f.read()


def replay(steps, prefix):
    """用新 relay.py 重跑场景，返回 {文件名: 归一化输出}。"""
    mg.RELAY = NEW_RELAY
    outs = {}
    with tempfile.TemporaryDirectory(prefix="relay-replay-") as tmp:
        for i, s in enumerate(steps):
            outs[f"{prefix}{i:02d}-{s['name']}.out"] = normalize(mg.run_step(tmp, s))
        if prefix == "lc-":  # 末态快照只有生命周期场景生成
            try:
                with open(os.path.join(tmp, ".relay", "state.json"), encoding="utf-8") as f:
                    outs["lc-state.json"] = json.dumps(scrub(json.load(f)),
                                                       ensure_ascii=False, sort_keys=True)
            except OSError:
                pass
            try:
                with open(os.path.join(tmp, ".relay", "PLAN.md"), encoding="utf-8") as f:
                    outs["lc-PLAN.md"] = normalize(f.read())
            except OSError:
                pass
    return outs


class GoldenReplay(unittest.TestCase):
    maxDiff = None

    def _check(self, steps, prefix):
        # 参考侧：黄金样本同样归一化；state.json 需做同样的 scrub
        got = replay(steps, prefix)
        for name, value in got.items():
            with self.subTest(step=name):
                if name == "lc-state.json":
                    want = json.dumps(scrub(json.loads(load_golden(name))),
                                      ensure_ascii=False, sort_keys=True)
                elif name == "lc-PLAN.md":
                    want = normalize(load_golden(name))
                else:
                    want = normalize(load_golden(name))
                self.assertEqual(want, value)

    def test_lifecycle(self):
        self._check(mg.LIFECYCLE, "lc-")

    def test_non_strict(self):
        self._check(mg.NONSTRICT, "ns-")

    def test_write_guard(self):
        self._check(mg.GUARD, "gd-")

    def test_legacy_hook_entries(self):
        self._check(mg.LEGACY_HOOK, "lg-")


if __name__ == "__main__":
    unittest.main()
