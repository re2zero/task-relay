// 黄金回放（tests/golden/ 43 份）：TS 入口必须复现 0.x 的逐字节行为。
// 样本由 tools/make-golden.py 用 0.x 的 relay.py 生成；时间戳归一化，
// state.json 剥易变字段做语义对比。对齐 tests/test_replay.py。

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { pyJson } from "../src/relay_core/pyjson.js";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // ts/dist/test
const REPO = path.resolve(HERE, "..", "..", ".."); // 仓库根
const GOLDEN = path.join(REPO, "tests", "golden");
const RELAY_JS = path.join(HERE, "..", "src", "relay.js");

const TS_RE = /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/g;
const TMP_RE = /\/tmp\/relay-(?:golden|replay)-[A-Za-z0-9_]+/g;
const DATE_RE = /\d{4}-\d{2}-\d{2}/g;
const VOLATILE_KEYS = new Set(["updated", "created", "started", "ended", "at"]);

function normalize(text: string): string {
  return text.replace(TMP_RE, "<TMP>").replace(TS_RE, "<TS>").replace(DATE_RE, "<DATE>");
}

function scrub(obj: unknown): unknown {
  if (Array.isArray(obj)) return obj.map(scrub);
  if (obj && typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = VOLATILE_KEYS.has(k) && typeof v === "string" ? "<TS>" : scrub(v);
    }
    return out;
  }
  return obj;
}

// python json.dumps(obj, ensure_ascii=False, sort_keys=True)
function sortedDump(obj: unknown): string {
  const sortKeys = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(sortKeys);
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(x as object).sort()) {
        out[k] = sortKeys((x as Record<string, unknown>)[k]);
      }
      return out;
    }
    return x;
  };
  return pyJson(sortKeys(obj));
}

// --------------------------------------------------------------------------- #
// 场景步骤（逐字对齐 tools/make-golden.py）                                     #
// --------------------------------------------------------------------------- #

interface Step {
  name: string;
  args?: string[];
  stdin?: string;
  env?: Record<string, string>;
  patch_state?: Record<string, unknown>;
  files?: Record<string, string>;
}

const HANDOFF_MD = `# HANDOFF-01（会话 #1 → 会话 #2）
会话：sB  日期：2026-10-24  基线：test

## 一句话状态
黄金样本场景。

## 已完成（含证据）
- fixtures 目录就绪。

## 关键决策与死路
- 无。

## 下一步精确动作
- 继续测试。

## 风险与阻塞
- 无。

## 上下文指针
- 无。
`;

const LIFECYCLE: Step[] = [
  { name: "ss-no-state", args: ["hook", "session-start"],
    stdin: '{"session_id":"sA","reason":"startup"}' },
  { name: "init", args: ["init", "测试计划"] },
  { name: "ss-new", args: ["hook", "session-start"],
    stdin: '{"session_id":"sB","reason":"startup"}' },
  ...Array.from({ length: 8 }, (_, i) => ({
    name: `up-${i + 1}`, args: ["hook", "user-prompt"],
    stdin: '{"session_id":"sB","prompt":"hi"}',
  })),
  { name: "note", args: ["note", "发现一（黄金样本场景）"] },
  { name: "phase-add", args: ["phase", "add", "P1 第一步"] },
  { name: "phase-list", args: ["phase", "list"] },
  { name: "digest", args: ["digest"] },
  { name: "handoff-write", files: { "journal/HANDOFF-01.md": HANDOFF_MD } },
  { name: "handoff", args: ["handoff"] },
  { name: "stop-broken-chain", args: ["hook", "stop"], stdin: '{"session_id":"sB"}' },
  { name: "ss-next", args: ["hook", "session-start"],
    stdin: '{"session_id":"sC","reason":"startup"}' },
  { name: "stop-active", args: ["hook", "stop"], stdin: '{"session_id":"sC"}' },
  { name: "milestone", args: ["milestone", "M2"] },
  { name: "auto-off", args: ["auto", "off"] },
  { name: "skip", args: ["skip"] },
  { name: "stop-skipped", args: ["hook", "stop"], stdin: '{"session_id":"sB"}' },
  { name: "complete", args: ["complete"] },
  { name: "stop-done", args: ["hook", "stop"], stdin: '{"session_id":"sD"}' },
];

const NONSTRICT: Step[] = [
  { name: "init", args: ["init", "非严格场景"] },
  { name: "strict-off", patch_state: { strict_stop: false } },
  { name: "ss", args: ["hook", "session-start"],
    stdin: '{"session_id":"sX","reason":"startup"}' },
  { name: "stop-soft", args: ["hook", "stop"], stdin: '{"session_id":"sX"}' },
];

const GUARD: Step[] = [
  { name: "init", args: ["init", "写守卫场景"] },
  { name: "ss", args: ["hook", "session-start"],
    stdin: '{"session_id":"sW","reason":"startup"}' },
  ...Array.from({ length: 6 }, (_, i) => ({
    name: `post-${i + 1}`, args: ["hook", "post-tool"],
    stdin: '{"session_id":"sW","tool_name":"Write"}',
    env: { RELAY_WRITE_GUARD: "1" },
  })),
];

const LEGACY_HOOK: Step[] = [
  { name: "init", args: ["init", "旧接口场景"] },
  { name: "hook-ss-legacy", args: ["hook-session-start"],
    stdin: '{"session_id":"sL","reason":"startup"}' },
  { name: "hook-stop-legacy", args: ["hook-stop"], stdin: '{"session_id":"sL"}' },
];

// --------------------------------------------------------------------------- #
// 回放驱动                                                                     #
// --------------------------------------------------------------------------- #

function baseEnv(tmp: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of ["CLAUDE_SESSION_ID", "ZCODE_SESSION_ID", "RELAY_CLI",
    "RELAY_WRITE_GUARD", "ZCODE_PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT",
    "RELAY_PROFILE", "RELAY_NO_AUTO", "RELAY_HEADLESS",
    "PROJECT_DIR", "RELAY_PROJECT_DIR"]) {
    delete env[k];
  }
  env.ZCODE_PROJECT_DIR = tmp;
  // 看板注册表指向不存在的路径：金样输出与机器上真实 Hub 解耦（确定性）
  env.RELAY_BOARD_REGISTRY = path.join(os.tmpdir(), "relay-golden-registry.json");
  // 0.12.0 handoff 代码级拉链的测试逃生口：回放绝不真 spawn runner 链
  env.RELAY_NO_SPAWN = "1";
  return env;
}

function runStep(tmp: string, s: Step): string {
  if (s.patch_state) {
    const p = path.join(tmp, ".relay", "state.json");
    const st = JSON.parse(fs.readFileSync(p, "utf-8"));
    Object.assign(st, s.patch_state);
    fs.writeFileSync(p, JSON.stringify(st, null, 2), "utf-8");
    return "<<patched>>";
  }
  if (s.files) {
    for (const [rel, content] of Object.entries(s.files)) {
      const p = path.join(tmp, ".relay", rel);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content, "utf-8");
    }
    return "<<wrote files>>";
  }
  const env = baseEnv(tmp);
  Object.assign(env, s.env || {});
  const r = spawnSync(process.execPath, [RELAY_JS, ...(s.args || [])], {
    input: s.stdin ?? "",
    env: env as NodeJS.ProcessEnv,
    encoding: "utf-8",
    cwd: tmp,
  });
  let out = r.stdout || "";
  if ((r.stderr || "").trim()) out += "\n<<stderr>>\n" + r.stderr;
  if (r.status) out += `\n<<exit ${r.status}>>`;
  return out;
}

function loadGolden(name: string): string {
  return fs.readFileSync(path.join(GOLDEN, name), "utf-8");
}

function checkScenario(steps: Step[], prefix: string): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-replay-"));
  try {
    steps.forEach((s, i) => {
      const name = `${prefix}${String(i).padStart(2, "0")}-${s.name}.out`;
      const got = normalize(runStep(tmp, s));
      const want = normalize(loadGolden(name));
      assert.equal(
        want,
        got,
        `黄金失配：${name}\n--- want ---\n${want}\n--- got ---\n${got}`,
      );
    });
    // 末态快照只有生命周期场景生成
    if (prefix === "lc-") {
      const stateRaw = fs.readFileSync(path.join(tmp, ".relay", "state.json"), "utf-8");
      assert.equal(
        sortedDump(scrub(JSON.parse(loadGolden("lc-state.json")))),
        sortedDump(scrub(JSON.parse(stateRaw))),
        "黄金失配：lc-state.json（语义）",
      );
      const planRaw = fs.readFileSync(path.join(tmp, ".relay", "PLAN.md"), "utf-8");
      assert.equal(normalize(loadGolden("lc-PLAN.md")), normalize(planRaw),
        "黄金失配：lc-PLAN.md");
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("黄金回放：生命周期 lc-*", () => {
  checkScenario(LIFECYCLE, "lc-");
});

test("黄金回放：非严格 ns-*", () => {
  checkScenario(NONSTRICT, "ns-");
});

test("黄金回放：写守卫 gd-*", () => {
  checkScenario(GUARD, "gd-");
});

test("黄金回放：旧钩子入口 lg-*", () => {
  checkScenario(LEGACY_HOOK, "lg-");
});
