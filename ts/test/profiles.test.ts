// profiles —— Profile 加载链路联测：缺省 generic / RELAY_PROFILE_PATH 搜索 /
// --profile-file 动态 import / 能力覆盖生效（模拟适配器 scripts/ 目录布局）。

import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as profiles from "../src/relay_core/profiles.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORE_DIST = path.join(HERE, "..", "src", "relay_core");

let tmp: string;
let keepProfilePath: string | undefined;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-profile-"));
  // 模拟适配器布局：relay_core/*.js 与 profile_<name>.mjs 并肩
  const rc = path.join(tmp, "relay_core");
  fs.mkdirSync(rc);
  for (const f of fs.readdirSync(CORE_DIST)) {
    if (f.endsWith(".js")) fs.copyFileSync(path.join(CORE_DIST, f), path.join(rc, f));
  }
  keepProfilePath = process.env.RELAY_PROFILE_PATH;
});

afterEach(() => {
  if (keepProfilePath === undefined) delete process.env.RELAY_PROFILE_PATH;
  else process.env.RELAY_PROFILE_PATH = keepProfilePath;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("缺省 generic：claude/zcode 同形钩子", async () => {
  delete process.env.RELAY_PROFILE;
  const p = await profiles.loadProfile();
  assert.equal(p.name, "generic");
  assert.equal(p.exitCode("stop", { action: "block", reason: "x" }), 0);
  // 出站渲染与 golden 同形（inject 走 hookSpecificOutput）
  const text = p.render("session-start", { action: "inject", text: "hi" });
  assert.match(text!, /"hookEventName": "SessionStart"/);
});

test("RELAY_PROFILE_PATH 搜索：zcode 覆盖生效", async () => {
  fs.copyFileSync(
    path.join(HERE, "..", "..", "..", "adapters", "zcode-plugin", "scripts", "profile_zcode.mjs"),
    path.join(tmp, "profile_zcode.mjs"),
  );
  process.env.RELAY_PROFILE_PATH = tmp;
  const p = await profiles.loadProfile("zcode");
  assert.equal(p.capabilities.schedule_mode, "headless");
  assert.equal(p.capabilities.session_tool, true);
  assert.equal(p.capabilities.cross_session_read, "ReadSessionContext");
  assert.equal(p.capabilities.precompact, false);
});

test("--profile-file：pi 的 render 覆盖直出规范 JSON", async () => {
  fs.copyFileSync(
    path.join(HERE, "..", "..", "..", "adapters", "pi-extension", "profile_pi.mjs"),
    path.join(tmp, "profile_pi.mjs"),
  );
  const p = await profiles.loadProfile(null, path.join(tmp, "profile_pi.mjs"));
  assert.equal(p.capabilities.inject, "prepend");
  assert.equal(p.capabilities.block, false);
  assert.equal(p.name, "pi");
  const injected = p.render("session-start", { action: "inject", text: "续作" });
  assert.equal(injected, '{"action": "inject", "text": "续作"}');
  const blocked = p.render("stop", { action: "block", reason: "未交接" });
  assert.equal(blocked, '{"action": "block", "reason": "未交接"}');
  assert.equal(p.render("stop", { action: "none", reason: null }), "{}");
});

test("找不到 profile 报搜索路径", async () => {
  process.env.RELAY_PROFILE_PATH = tmp;
  await assert.rejects(
    () => profiles.loadProfile("nonexistent"),
    /找不到 profile_nonexistent/,
  );
});
