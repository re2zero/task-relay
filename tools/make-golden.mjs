#!/usr/bin/env node
// make-golden —— 用指定的 relay 入口生成黄金样本（tests/golden/）。
//
// 用法：
//   node tools/make-golden.mjs [relay入口路径] [输出目录，默认 tests/golden]
// 缺省源 = ts/dist/src/relay.js（0.10.0 起 TS 是规范实现；python 版工具已随 core 退役）。
//
// 样本 = 一条完整生命周期的每一步 stdout（逐字节）+ 末态 state.json / PLAN.md 快照。
// 回放测试（ts/test/replay.test.ts）用同一入口重跑并对比；时间戳会做归一化。

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const RELAY = path.resolve(
  process.argv[2] || path.join(ROOT, "ts", "dist", "src", "relay.js"),
);
const OUT = path.resolve(process.argv[3] || path.join(ROOT, "tests", "golden"));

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

function baseEnv(tmp) {
  const env = { ...process.env };
  for (const k of ["CLAUDE_SESSION_ID", "ZCODE_SESSION_ID", "RELAY_CLI",
    "RELAY_WRITE_GUARD", "ZCODE_PLUGIN_ROOT", "CLAUDE_PLUGIN_ROOT",
    "RELAY_PROFILE", "RELAY_NO_AUTO", "RELAY_HEADLESS",
    "PROJECT_DIR", "RELAY_PROJECT_DIR"]) {
    delete env[k];
  }
  env.ZCODE_PROJECT_DIR = tmp;
  // 看板注册表指向不存在的路径：金样输出与机器上真实 Hub 解耦（确定性）
  env.RELAY_BOARD_REGISTRY = path.join(os.tmpdir(), "relay-golden-registry.json");
  return env;
}

function runStep(tmp, s) {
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
  const r = spawnSync(process.execPath, [RELAY, ...s.args], {
    input: s.stdin ?? "",
    env,
    encoding: "utf-8",
    cwd: tmp,
  });
  let out = r.stdout || "";
  if ((r.stderr || "").trim()) out += "\n<<stderr>>\n" + r.stderr;
  if (r.status) out += `\n<<exit ${r.status}>>`;
  return out;
}

const LIFECYCLE = [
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

const NONSTRICT = [
  { name: "init", args: ["init", "非严格场景"] },
  { name: "strict-off", patch_state: { strict_stop: false } },
  { name: "ss", args: ["hook", "session-start"],
    stdin: '{"session_id":"sX","reason":"startup"}' },
  { name: "stop-soft", args: ["hook", "stop"], stdin: '{"session_id":"sX"}' },
];

const GUARD = [
  { name: "init", args: ["init", "写守卫场景"] },
  { name: "ss", args: ["hook", "session-start"],
    stdin: '{"session_id":"sW","reason":"startup"}' },
  ...Array.from({ length: 6 }, (_, i) => ({
    name: `post-${i + 1}`, args: ["hook", "post-tool"],
    stdin: '{"session_id":"sW","tool_name":"Write"}',
    env: { RELAY_WRITE_GUARD: "1" },
  })),
];

const LEGACY_HOOK = [ // 旧钩子入口兼容
  { name: "init", args: ["init", "旧接口场景"] },
  { name: "hook-ss-legacy", args: ["hook-session-start"],
    stdin: '{"session_id":"sL","reason":"startup"}' },
  { name: "hook-stop-legacy", args: ["hook-stop"], stdin: '{"session_id":"sL"}' },
];

function capture(tmp, steps, prefix, results) {
  steps.forEach((s, i) => {
    results[`${prefix}${String(i).padStart(2, "0")}-${s.name}.out`] = runStep(tmp, s);
  });
}

const results = {};
let tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-golden-"));
capture(tmp, LIFECYCLE, "lc-", results);
results["lc-state.json"] = fs.readFileSync(path.join(tmp, ".relay", "state.json"), "utf-8");
results["lc-PLAN.md"] = fs.readFileSync(path.join(tmp, ".relay", "PLAN.md"), "utf-8");
fs.rmSync(tmp, { recursive: true, force: true });

tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-golden-"));
capture(tmp, NONSTRICT, "ns-", results);
fs.rmSync(tmp, { recursive: true, force: true });

tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-golden-"));
capture(tmp, GUARD, "gd-", results);
fs.rmSync(tmp, { recursive: true, force: true });

tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-golden-"));
capture(tmp, LEGACY_HOOK, "lg-", results);
fs.rmSync(tmp, { recursive: true, force: true });

fs.mkdirSync(OUT, { recursive: true });
for (const name of Object.keys(results).sort()) {
  fs.writeFileSync(path.join(OUT, name), results[name], "utf-8");
}
console.log(`黄金样本已写入 ${OUT}（${Object.keys(results).length} 份，源：${RELAY}）`);
