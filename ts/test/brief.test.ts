// brief —— 简报/自动接力指引/断链文案：能力分流与关键铁律（对齐 python test_brief）。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as capsMod from "../src/relay_core/capabilities.js";
import * as brief from "../src/relay_core/brief.js";
import { setupProject, cleanupEnv } from "./helpers.js";

const ZCODE_CAPS = capsMod.merge({
  schedule_mode: "headless",
  session_tool: true,
});
const GENERIC_CAPS = capsMod.merge();

beforeEach(() => {
  setupProject();
});

test("relayBriefing：初始化态（无交接）", () => {
  const state = { project: "写守卫场景", current_milestone: "M1", sessions: [] };
  const text = brief.relayBriefing(state, "startup", false, GENERIC_CAPS, null);
  assert.ok(text.includes("【会话接力】项目「写守卫场景」处于接力协议中（当前里程碑 M1）"));
  assert.ok(text.includes("计划刚初始化：读 .relay/PLAN.md"));
  assert.ok(text.includes("skip，Stop 钩子即不再提醒"));
});

test("relayBriefing：有交接 + 跨会话读取工具", () => {
  const state = {
    project: "p", current_milestone: "M2", sessions: [
      { n: 1, session_id: "s1", status: "done", ended: "2026-01-02T10:00:00+08:00", handoff: ".relay/journal/HANDOFF-002.md" },
    ],
  };
  const text = brief.relayBriefing(state, "startup", false, GENERIC_CAPS, null);
  assert.ok(text.includes("上一会话交接：.relay/journal/HANDOFF-002.md（session_id: s1）"));
  assert.ok(text.includes('ReadSessionContext(strategy="handoff", sessionId="s1")'));
});

test("relayBriefing：无头会话无读取工具（降级）", () => {
  process.env.RELAY_HEADLESS = "1";
  const state = {
    project: "p", current_milestone: "M2", sessions: [
      { n: 1, session_id: "s1", status: "done", ended: "2026-01-02T10:00:00+08:00", handoff: "H2" },
    ],
  };
  const text = brief.relayBriefing(state, "startup", false, GENERIC_CAPS, null);
  assert.ok(!text.includes("ReadSessionContext"));
  assert.ok(text.includes("从交接文档的「下一步精确动作」直接继续"));
});

test("relayBriefing：compact 压缩重锚文案", () => {
  const state = { project: "p", current_milestone: "M1", sessions: [] };
  const text = brief.relayBriefing(state, "compact", false, GENERIC_CAPS, null);
  assert.ok(text.includes("刚经历上下文压缩"));
  assert.ok(text.includes("核对最后一篇 HANDOFF 之后的进展"));
});

test("autoRelayNotice：headless 主通道（ZCode）", () => {
  const state = { project: "p", current_milestone: "M1", sessions: [], auto_relay_delay: 2 };
  const text = brief.autoRelayNotice(state, ZCODE_CAPS, "node relay.js");
  assert.ok(text.includes("【自动接力】"));
  assert.ok(text.includes("nohup node relay.js run --max 8 >> .relay/chain.log 2>&1 &"));
  assert.ok(text.includes("续链通道优先级"));
});

test("autoRelayNotice：manual 宿主降级", () => {
  const state = { project: "p", current_milestone: "M1", sessions: [] };
  const text = brief.autoRelayNotice(state, GENERIC_CAPS, null);
  assert.ok(text.includes("暂无可编程的开新会话通道"));
  assert.ok(!text.includes("nohup"));
});

test("brokenChainText：NO_AUTO 交给 runner", () => {
  process.env.RELAY_NO_AUTO = "1";
  const state = { project: "p", current_milestone: "M1", sessions: [] };
  const text = brief.brokenChainText(state, ZCODE_CAPS, null);
  assert.ok(text.includes("由无人值守执行器（run 循环）负责"));
});

test("brokenChainText：headless 无头链是第一指令（0.12.0 铁律）", () => {
  const state = { project: "p", current_milestone: "M1", sessions: [] };
  const text = brief.brokenChainText(state, ZCODE_CAPS, "node relay.js");
  // 无头链指令在前，session-tool/cron 指引绝不出现——Stop 压力下第一动作必须拉链
  assert.ok(text.includes("nohup node relay.js run --max 8 >> .relay/chain.log 2>&1 &"));
  assert.ok(text.includes("不要用 CronCreate/排程工具自续链"));
  assert.ok(text.includes("不要调 CreateSession 开桌面会话"));
  assert.ok(!text.includes("【session-tool】"));
});

test("brokenChainText：cron-tool 宿主保留单跳辅助分支", () => {
  const state = { project: "p", current_milestone: "M1", sessions: [] };
  const caps = capsMod.merge({ schedule_mode: "cron-tool", session_tool: false });
  const text = brief.brokenChainText(state, caps, "node relay.js");
  assert.ok(text.includes("run --once"));
  assert.ok(text.includes("CronCreate"));
});

test("brokenChainText：generic 宿主无可编程排程", () => {
  const state = { project: "p", current_milestone: "M1", sessions: [] };
  const text = brief.brokenChainText(state, GENERIC_CAPS, null);
  assert.ok(text.includes("无可编程排程"));
  assert.ok(!text.includes("逐字重放"));
});
