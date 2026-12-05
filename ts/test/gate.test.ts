// 0.12.0 专项：门禁执行侧强制 / watchdog gated / 僵尸会话清扫 / 同名遮蔽去重。
// 通道钉死（handoff 代码级拉链）的真 spawn 路径由端到端验证覆盖，这里测回退语义。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as board from "../src/relay_core/board.js";
import * as engine from "../src/relay_core/engine.js";
import * as plan from "../src/relay_core/plan.js";
import * as runner from "../src/relay_core/runner.js";
import * as watchdog from "../src/relay_core/watchdog.js";
import * as st from "../src/relay_core/state.js";
import { setupProject, writeRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject();
});

// --------------------------------------------------------------------------- #
// 门禁执行侧强制（gateBlocked）                                                 #
// --------------------------------------------------------------------------- #

function seedDoc(stage: string, gates?: Record<string, string>): plan.Doc {
  const doc = plan.newPlanDoc("gate 演练");
  doc.stage = stage;
  doc.gates = { proposal: "pending", plan: "pending", ...(gates || {}) };
  doc.spec = ".relay/spec/demo/";
  plan.addTask(doc, "任务一", null, "true");
  plan.savePlan(doc);
  return doc;
}

test("gateBlocked：execute/wrap/done 放行；clarify/design/plan 拦截", () => {
  assert.equal(plan.gateBlocked({ stage: "execute" }), null);
  assert.equal(plan.gateBlocked({ stage: "wrap" }), null);
  assert.equal(plan.gateBlocked({ stage: "done" }), null);
  assert.equal(plan.gateBlocked({}), null); // 缺 stage 视为旧账本 execute

  for (const stage of ["clarify", "design", "plan"]) {
    const msg = plan.gateBlocked({ stage, spec: ".relay/spec/demo/" });
    assert.ok(msg, stage);
    assert.ok(msg!.includes(`阶段 ${stage}`), msg);
    assert.ok(msg!.includes("approve"), msg);
  }
  // clarify 指向门1，design/plan 指向门2
  assert.ok(plan.gateBlocked({ stage: "clarify" })!.includes("proposal"));
  assert.ok(plan.gateBlocked({ stage: "plan" })!.includes("task lint"));
});

test("tryClaim：门2 未过的账本拒绝认领", async () => {
  seedDoc("clarify");
  const [ok, info] = await plan.tryClaim("T1", "tester", 60);
  assert.equal(ok, false);
  assert.ok(info.includes("计划未过门禁"), info);

  // 过门2 后（execute）可认领
  await plan.updatePlan((doc) => {
    doc!.stage = "execute";
    doc!.gates = { proposal: "approved", plan: "approved" };
    return null;
  });
  const [ok2, info2] = await plan.tryClaim("T1", "tester", 60);
  assert.equal(ok2, true);
  assert.equal(info2, "任务一");
});

test("cmdRun：门2 未过拒跑（EXIT_GATE，释放链锁）", async () => {
  seedDoc("clarify");
  writeRelayFile("PLAN.md", "# 计划\n");
  const rc = await runner.cmdRun(["--max", "1"]);
  assert.equal(rc, runner.EXIT_GATE);
  // 链锁必须已释放（否则后续链全挂 EXIT_CHAIN_BUSY）
  assert.equal(st.lockAlive("chain.lock"), false);
});

test("watchdog checkOnce：gated 不拉链不计数", async () => {
  seedDoc("clarify");
  // 心跳超龄 + 链锁空闲，唯一拦的是门禁
  const p = path.join(st.relayDir(), "heartbeat");
  fs.writeFileSync(p, "", "utf-8");
  const old = new Date(Date.now() - 700 * 1000);
  fs.utimesSync(p, old, old);
  const r = await watchdog.checkOnce({ spawn: () => 1 });
  assert.equal(r.action, "gated");
  assert.ok(r.message.includes("门禁"), r.message);
  // 重启计数没被消耗
  const doc = plan.loadPlan()!;
  assert.equal((doc.budget || {}).used_restarts ?? 0, 0);
});

// --------------------------------------------------------------------------- #
// 僵尸会话清扫 + 通道记账（SessionStart）                                       #
// --------------------------------------------------------------------------- //

function payload(sid: string) {
  return {
    event: "session-start" as const,
    raw: {},
    session_id: sid,
    reason: "startup",
    prompt: "",
    tool_name: "",
    tool_input: {},
    permission_mode: "",
    cwd: "",
  };
}

test("session-start：超 24h 僵尸 active 置 skipped；防重位清掉并记账 last_wakeup", async () => {
  await st.updateState((s) => {
    s.pending_auto_relay = true;
    s.sessions = [
      {
        n: 1, session_id: "zombie", started: new Date(Date.now() - 25 * 3600 * 1000).toISOString(),
        ended: null, handoff: null, status: "active",
      },
      {
        // 23h 前的活会话：不到阈值不扫
        n: 2, session_id: "fresh", started: new Date(Date.now() - 23 * 3600 * 1000).toISOString(),
        ended: null, handoff: null, status: "active",
      },
    ];
    return s;
  });
  await engine.hookSessionStart(payload("new-session"), {}, null);
  const state = st.loadState();
  assert.equal(state.pending_auto_relay, false);
  assert.equal(state.sessions[0].status, "skipped"); // 僵尸被扫
  assert.ok(state.sessions[0].ended, "僵尸应有 ended 时间戳");
  assert.equal(state.sessions[1].status, "active"); // 新鲜会话不动
  assert.deepEqual(state.last_wakeup, {
    at: state.last_wakeup.at,
    via: "session-start",
    session_id: "new-session",
  });
});

// --------------------------------------------------------------------------- #
// 同名遮蔽去重（board 发现键 = path）                                           #
// --------------------------------------------------------------------------- //

test("discoverAllProjects：同名不同目录的项目互不遮蔽，注册条目存活", () => {
  const tmpA = fs.mkdtempSync(path.join(os.tmpdir(), "relay-shade-a-"));
  const tmpB = fs.mkdtempSync(path.join(os.tmpdir(), "relay-shade-b-"));
  // A 的子目录放一个同名项目（扫描会命中），B 独立（只能靠注册）
  const twin = path.join(tmpA, "twin");
  const lone = path.join(tmpB, "twin");
  for (const p of [twin, lone]) {
    fs.mkdirSync(path.join(p, ".relay"), { recursive: true });
    fs.writeFileSync(path.join(p, ".relay", "plan.json"), '{"stage":"execute"}');
  }
  const regDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-shade-reg-"));
  const prevReg = process.env.RELAY_BOARD_REGISTRY_DIR;
  process.env.RELAY_BOARD_REGISTRY_DIR = regDir;
  try {
    assert.ok(board.regUpsertProject(lone, "auto"));
    // 扫描根指向 tmpA：twin（扫描）与 lone（注册）同名但不同 path，都应出现
    const cfgDir = path.join(tmpA, ".relay");
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(path.join(cfgDir, "config.json"), JSON.stringify({
      board: { scan_roots: [tmpA], scan_depth: 2 },
    }));
    const rows = board.discoverAllProjects(path.join(tmpA, ".relay"));
    const paths = rows.map((r) => r.path).sort();
    assert.deepEqual(paths, [lone, twin].sort());
    const byPath = new Map(rows.map((r) => [r.path, r]));
    assert.equal(byPath.get(twin)!.source, "scan");
    assert.equal(byPath.get(lone)!.source, "auto");
  } finally {
    if (prevReg === undefined) delete process.env.RELAY_BOARD_REGISTRY_DIR;
    else process.env.RELAY_BOARD_REGISTRY_DIR = prevReg;
    fs.rmSync(tmpA, { recursive: true, force: true });
    fs.rmSync(tmpB, { recursive: true, force: true });
    fs.rmSync(regDir, { recursive: true, force: true });
  }
});

// --------------------------------------------------------------------------- #
// 0.13 T5：next-task 执行通道钉死（mode 分流）                                  #
// --------------------------------------------------------------------------- #

import * as cli from "../src/relay_core/cli.js";

function seedOne(title: string, verify = "true"): void {
  const doc = plan.newPlanDoc("T5 演练");
  plan.addTask(doc, title, null, verify);
  plan.savePlan(doc);
}

function captureStdout(fn: () => unknown): string {
  const chunks: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => chunks.push(a.join(" "));
  try {
    fn();
  } finally {
    console.log = orig;
  }
  return chunks.join("\n");
}

test("next-task：mode=local 返回现行领取文案", async () => {
  seedOne("本地任务");
  const out = await new Promise<string>((resolve) => {
    const orig = console.log;
    const chunks: string[] = [];
    console.log = (...a: unknown[]) => chunks.push(a.join(" "));
    cli.cmdNextTask(["--mode", "local"], null).then(() => {
      console.log = orig;
      resolve(chunks.join("\n"));
    });
  });
  assert.match(out, /【接力·下一任务】/);
  assert.match(out, /task claim T1/);
});

test("next-task：headless 受限环境回退本地指引并注明（不真拉链）", async () => {
  seedOne("受限任务");
  process.env.RELAY_NO_SPAWN = "1";
  try {
    const out = await new Promise<string>((resolve) => {
      const orig = console.log;
      const chunks: string[] = [];
      console.log = (...a: unknown[]) => chunks.push(a.join(" "));
      cli.cmdNextTask(["--mode", "headless"], null).then(() => {
        console.log = orig;
        resolve(chunks.join("\n"));
      });
    });
    assert.match(out, /task claim T1/);
    assert.match(out, /回退本地指引/);
  } finally {
    delete process.env.RELAY_NO_SPAWN;
  }
});

test("next-task：headless 链忙返回「链已在跑」且本会话不实施", async () => {
  seedOne("忙链任务");
  assert.equal(st.tryFileLock("chain.lock"), true);
  try {
    const out = await new Promise<string>((resolve) => {
      const orig = console.log;
      const chunks: string[] = [];
      console.log = (...a: unknown[]) => chunks.push(a.join(" "));
      cli.cmdNextTask(["--mode", "headless"], null).then(() => {
        console.log = orig;
        resolve(chunks.join("\n"));
      });
    });
    assert.match(out, /链已在跑/);
    assert.match(out, /不要实施/);
    // 任务保持 todo：认领权归 runner
    assert.equal(plan.loadPlan()!.tasks[0].status, "todo");
  } finally {
    st.releaseFileLock("chain.lock");
  }
});

test("next-task：非法 mode 报用法错", async () => {
  seedOne("非法任务");
  await assert.rejects(
    () => cli.cmdNextTask(["--mode", "bogus"], null),
    /用法/,
  );
});

// --------------------------------------------------------------------------- #
// 0.13 T8：失败重开一条龙（task reset 全清 / chain reset 清障）                 #
// --------------------------------------------------------------------------- #

test("task reset：failed 任务全清（attempts/审计/崩溃/租约/结果归零）", async () => {
  const doc = plan.newPlanDoc("T8 演练");
  plan.addTask(doc, "反复失败的任务", null, "false");
  plan.savePlan(doc);
  // 造残留：两轮失败 + 审计 blocked + 崩溃计数 + 残租约
  const d1 = plan.loadPlan()!;
  const t = plan.findTask(d1, "T1")!;
  t.status = "failed"; t.attempts = 2;
  t.audit = { status: "fail", notes: "第2轮审计不过", rounds: 3 };
  t.crash_count = 2;
  t.claimed_by = "ghost"; t.claimed_at = "2026-01-01T00:00:00+08:00";
  t.result = { exit: 1, tail: "FAILED" };
  plan.savePlan(d1);
  // next-task 此时不应给出（attempts 耗尽）
  assert.equal(plan.nextActionable(plan.loadPlan()!), null);
  await cli.cmdTask(["reset", "T1"], null);
  const d2 = plan.loadPlan()!;
  const t2 = plan.findTask(d2, "T1")!;
  assert.equal(t2.status, "todo");
  assert.equal(t2.attempts, 0);
  assert.equal(t2.crash_count, 0);
  assert.deepEqual(t2.audit, { status: "none", notes: "", rounds: 0 });
  assert.equal(t2.claimed_by, null);
  assert.equal(t2.result, null);
  // 重置后 next-task 重新可取
  assert.equal(plan.nextActionable(plan.loadPlan()!)!.id, "T1");
});

test("task todo：轻量重开也清残留（对齐 reset 语义）", async () => {
  const doc = plan.newPlanDoc("T8b 演练");
  plan.addTask(doc, "todo 清理任务", null, "true");
  plan.savePlan(doc);
  const d1 = plan.loadPlan()!;
  const t = plan.findTask(d1, "T1")!;
  t.status = "blocked"; t.attempts = 1;
  t.audit = { status: "fail", notes: "", rounds: 9 };
  plan.savePlan(d1);
  await cli.cmdTask(["todo", "T1"], null);
  const t2 = plan.findTask(plan.loadPlan()!, "T1")!;
  assert.equal(t2.status, "todo");
  assert.equal(t2.attempts, 0);
  assert.equal((t2.audit as any).rounds, 0);
});

test("chain reset：预算/ALERT/残锁全清，run 可再启动", async () => {
  const doc = plan.newPlanDoc("T8c 演练");
  plan.addTask(doc, "预算熔断后的任务", null, "true");
  plan.savePlan(doc);
  const d1 = plan.loadPlan()!;
  d1.budget.used_rounds = d1.budget.max_rounds;
  d1.budget.used_restarts = 3;
  plan.savePlan(d1);
  writeRelayFile("ALERT.md", "连续重启无进展");
  // 预算熔断：run 启动即退（无锁状态；死进程残锁经 flock 语义天然不忙，无需造）
  process.env.RELAY_AGENT_CMD = "true";
  assert.equal(await runner.cmdRun(["--once"], null), runner.EXIT_BUDGET);
  // 清障
  await cli.cmdChain(["reset"], null);
  const d2 = plan.loadPlan()!;
  assert.equal(d2.budget.used_rounds, 0);
  assert.equal(d2.budget.used_restarts, 0);
  assert.ok(!fs.existsSync(path.join(st.relayDir(), "ALERT.md")));
  assert.ok(!fs.existsSync(path.join(st.relayDir(), "chain.lock")));
  // 清障后 run 可正常跑完（任务 true 过 → EXIT_DONE）
  const rc = await runner.cmdRun(["--once"], null);
  assert.equal(rc, runner.EXIT_DONE);
});
