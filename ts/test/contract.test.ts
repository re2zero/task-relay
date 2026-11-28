// contract —— 规范事件归一与响应形状。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  block, deny, inject, silent, canonicalEvent,
  CANONICAL_EVENTS,
} from "../src/relay_core/contract.js";

test("七个规范事件", () => {
  assert.deepEqual([...CANONICAL_EVENTS], [
    "session-start", "user-prompt", "compact", "stop",
    "pre-tool", "post-tool", "permission",
  ]);
});

test("事件名归一：大小写/连字符/下划线/点号不敏感", () => {
  assert.equal(canonicalEvent("SessionStart"), "session-start");
  assert.equal(canonicalEvent("session-start"), "session-start");
  assert.equal(canonicalEvent("pre_tool_use"), "pre-tool");
  assert.equal(canonicalEvent("PRECOMPACT"), "compact");
  assert.equal(canonicalEvent("UserPromptSubmit"), "user-prompt");
  assert.equal(canonicalEvent("permission.request"), "permission");
  assert.equal(canonicalEvent("resume"), "session-start");
  assert.equal(canonicalEvent("unknown"), null);
  assert.equal(canonicalEvent(""), null);
  assert.equal(canonicalEvent(null), null);
});

test("规范响应形状", () => {
  assert.deepEqual(inject("hi"), { action: "inject", text: "hi" });
  assert.deepEqual(block("r"), { action: "block", reason: "r" });
  assert.deepEqual(deny("d"), { action: "deny", reason: "d" });
  assert.deepEqual(silent(), { action: "none", reason: null });
});
