// engine —— 七事件域逻辑：注入/拦截/重锚节流/断链/权限闸接线。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as capsMod from "../src/relay_core/capabilities.js";
import * as engine from "../src/relay_core/engine.js";
import * as st from "../src/relay_core/state.js";
import { setupProject, writeRelayFile, readRelayFile, cleanupEnv } from "./helpers.js";

const CAPS = capsMod.merge();
const HINT = "python3 relay.py";

function payload(over: Record<string, unknown> = {}) {
  return {
    event: "session-start" as const,
    raw: {},
    session_id: "sess_test",
    reason: "startup",
    prompt: "",
    tool_name: "",
    tool_input: {},
    permission_mode: "",
    cwd: "",
    ...over,
  };
}

beforeEach(() => {
  setupProject();
});

test("session-start：无 state 静默；有 state 注入简报并登记", async () => {
  cleanupEnv();
  process.env.ZCODE_PROJECT_DIR = "/nonexistent-xyz";
  process.env.CLAUDE_PROJECT_DIR = "/nonexistent-xyz";
  const r1 = await engine.hookSessionStart(payload(), CAPS, HINT);
  assert.deepEqual(r1, { action: "none", reason: null });

  const tmp = setupProject();
  process.env.ZCODE_PROJECT_DIR = tmp;
  process.env.CLAUDE_PROJECT_DIR = tmp;
  const r2 = await engine.hookSessionStart(payload(), CAPS, HINT);
  assert.equal(r1 && (r2 as any).action, "inject");
  assert.ok((r2 as any).text.includes("【会话接力】项目「测试计划」"));
  assert.ok((r2 as any).text.includes("（已登记为会话 #1。）"));
  const saved = st.loadState();
  assert.equal(saved.sessions[0].session_id, "sess_test");
});

test("session-start：幂等登记 + 新会话清 pending_auto_relay", async () => {
  st.loadState(); // sanity
  await engine.hookSessionStart(payload(), CAPS, HINT);
  await st.updateState((s) => {
    s.pending_auto_relay = true;
  });
  // 同 id 幂等：不新登记、不清防重位
  const rSame = await engine.hookSessionStart(payload(), CAPS, HINT);
  assert.equal((rSame as any).action, "inject");
  assert.equal(st.loadState().pending_auto_relay, true);
  assert.equal(st.loadState().sessions.length, 1);
  // 新会话：新登记 #2 且清防重位
  const rNew = await engine.hookSessionStart(payload({ session_id: "sess_b" }), CAPS, HINT);
  assert.equal((rNew as any).action, "inject");
  assert.ok((rNew as any).text.includes("（已登记为会话 #2。）"));
  assert.equal(st.loadState().pending_auto_relay, false);
});

test("session-start：status 非 active 静默", async () => {
  await st.updateState((s) => {
    s.status = "done";
  });
  const r = await engine.hookSessionStart(payload(), CAPS, HINT);
  assert.equal((r as any).action, "none");
});

test("user-prompt：变化注入/未变静默/5 轮强制重锚", async () => {
  writeRelayFile("PLAN.md", "## 当前焦点\n- 当前里程碑：M1\n- 下一步精确动作：改 a.py\n");
  const pl = payload({ event: "user-prompt" as const });
  const r1 = await engine.hookUserPrompt(pl, CAPS, HINT);
  assert.equal((r1 as any).action, "inject");
  assert.ok((r1 as any).text.startsWith("【接力锚点】测试计划 · 里程碑 M1"));
  const r2 = await engine.hookUserPrompt(pl, CAPS, HINT);
  assert.equal((r2 as any).action, "none");
  const r3 = await engine.hookUserPrompt(pl, CAPS, HINT);
  assert.equal((r3 as any).action, "none");
  // 推到 5 轮边界
  await st.updateState((s) => {
    s.inject.rounds = 5;
  });
  const r4 = await engine.hookUserPrompt(pl, CAPS, HINT);
  assert.equal((r4 as any).action, "inject");
});

test("stop：未交接拦截（strict block）+ skip 后放行", async () => {
  await engine.hookSessionStart(payload(), CAPS, HINT);
  const r = await engine.hookStop(payload({ event: "stop" as const }), CAPS, HINT);
  assert.equal((r as any).action, "block");
  assert.ok((r as any).reason.includes("【会话接力】计划未完成，本会话尚未交接"));
  assert.ok((r as any).reason.includes("二选一"));
  assert.ok((r as any).reason.includes("HANDOFF-002.md")); // "-0"+zfill(2) 双前导是 python 原样怪癖，忠实复现
  await st.updateState((s) => {
    s.sessions[0].status = "skipped";
  });
  const r2 = await engine.hookStop(payload({ event: "stop" as const }), CAPS, HINT);
  assert.equal(r2, null);
});

test("stop：strict_stop 关闭时降级为 inject", async () => {
  await st.updateState((s) => {
    s.strict_stop = false;
  });
  await engine.hookSessionStart(payload(), CAPS, HINT);
  const r = await engine.hookStop(payload({ event: "stop" as const }), CAPS, HINT);
  assert.equal((r as any).action, "inject");
});

test("stop：断链防护（handoff 已登记 + pending_auto_relay）", async () => {
  await engine.hookSessionStart(payload(), CAPS, HINT);
  await st.updateState((s) => {
    s.sessions[0].handoff = ".relay/journal/HANDOFF-01.md";
    s.sessions[0].status = "done";
    s.sessions[0].ended = st.nowIso();
    s.pending_auto_relay = true;
  });
  const r = await engine.hookStop(payload({ event: "stop" as const }), CAPS, HINT);
  assert.equal((r as any).action, "block");
  assert.ok((r as any).reason.includes("接力链尚未启动") || (r as any).reason.includes("续作"));
});

test("compact：清注入记忆 + 压缩简报", async () => {
  await engine.hookSessionStart(payload(), CAPS, HINT);
  await st.updateState((s) => {
    s.inject = { hash: "x", rounds: 3, at: st.nowIso() };
  });
  const r = await engine.hookCompact(payload({ event: "compact" as const }), CAPS, HINT);
  assert.equal((r as any).action, "inject");
  assert.ok((r as any).text.includes("刚经历上下文压缩"));
  assert.deepEqual(st.loadState().inject, {});
});

test("pre-tool：deny 接线（宪法禁区 → deny 响应）", () => {
  const pl = payload({
    event: "pre-tool" as const,
    tool_name: "Bash",
    tool_input: { command: "git push --force origin main" },
  });
  const r = engine.hookGuard(pl, CAPS, HINT);
  assert.deepEqual(r, {
    action: "deny",
    reason: "强制推送（git push --force，宪法禁区）",
  });
});

test("post-tool：WRITE_GUARD 每 3 次写催落盘", async () => {
  process.env.RELAY_WRITE_GUARD = "1";
  const mk = () => payload({ event: "post-tool" as const, tool_name: "Write" });
  assert.equal((engine.hookTool(mk(), CAPS, HINT, "post-tool") as any).action, "none");
  assert.equal((engine.hookTool(mk(), CAPS, HINT, "post-tool") as any).action, "none");
  const r3 = engine.hookTool(mk(), CAPS, HINT, "post-tool");
  assert.equal((r3 as any).action, "inject");
  assert.ok((r3 as any).text.includes("【接力·落盘】"));
  assert.equal(st.loadState().write_guard.count, 3);
  delete process.env.RELAY_WRITE_GUARD;
});
