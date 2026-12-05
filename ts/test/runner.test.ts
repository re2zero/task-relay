// runner —— 无人值守执行闭环：解析/模板渲染/链锁/预算/熔断/mock agent 全轮。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as runner from "../src/relay_core/runner.js";
import * as plan from "../src/relay_core/plan.js";
import * as st from "../src/relay_core/state.js";
import * as cli from "../src/relay_core/cli.js";
import { setupProject, writeRelayFile, readRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject();
  delete process.env.RELAY_AGENT_CMD;
  delete process.env.RELAY_AGENT;
  delete process.env.RELAY_PROMPT;
});

function seedPlan(tasks: Record<string, unknown>[] = []): plan.Doc {
  const doc = plan.newPlanDoc("runner 演练");
  for (const t of tasks) plan.addTask(doc, String(t.title ?? "任务"), null, t.verify as string | undefined);
  plan.savePlan(doc);
  return doc;
}

test("parseRun：缺省/选项/位置参数/非法", () => {
  assert.deepEqual(runner.parseRun([]), { max: 8, agent: null, once: false, lease: 60, fuse: 3, project: null, lanes: 1 });
  assert.equal(runner.parseRun(["5"]).max, 5); // 位置参数（`run 8` 简写）
  assert.equal(runner.parseRun(["--lanes", "3"]).lanes, 3);
  assert.equal(runner.parseRun(["--once"]).once, true);
  assert.throws(() => runner.parseRun(["--nope"]), runner.RunUsageError);
  assert.throws(() => runner.parseRun(["--lanes", "9"]), runner.RunUsageError); // > MAX_LANES
  assert.throws(() => runner.parseRun(["--max", "0"]), runner.RunUsageError);
});

test("renderAgentCmd：占位符收敛为环境变量单 argv（防注入）", () => {
  const tpl = 'node "cli.cjs" -p "{prompt}" --cwd "{cwd}"';
  const [cmd, env] = runner.renderAgentCmd(tpl, '标题 `$(`rm)` "引号" \\斜杠', "/x/y");
  assert.equal(cmd, 'node "cli.cjs" -p "${RELAY_PROMPT}" --cwd "${RELAY_CWD}"');
  assert.equal(env.RELAY_PROMPT, '标题 `$(`rm)` "引号" \\斜杠'); // 原样注入 env，不经 shell 解析
  assert.equal(env.RELAY_CWD, "/x/y");
  // 无引号占位符同样收敛
  const [cmd2] = runner.renderAgentCmd("run {prompt} {cwd}", "p", "c");
  assert.equal(cmd2, 'run "${RELAY_PROMPT}" "${RELAY_CWD}"');
});

test("templateFor：预设/环境覆盖/未知报错", () => {
  const [tpl1, a1] = runner.templateFor({}, { profile: { name: "zcode" } });
  assert.equal(a1, "zcode");
  assert.ok(tpl1.includes("zcode.cjs"));
  process.env.RELAY_AGENT_CMD = 'true "{prompt}"';
  const [tpl2, a2] = runner.templateFor({}, { profile: { name: "zcode" } });
  assert.equal(tpl2, 'true "{prompt}"');
  assert.equal(a2, "zcode");
  delete process.env.RELAY_AGENT_CMD;
  process.env.RELAY_AGENT = "custom";
  assert.throws(() => runner.templateFor({}, null), /未知 RELAY_AGENT/);
});

test("cmdRun：链锁互斥（第二链 EXIT_CHAIN_BUSY）", async () => {
  assert.equal(st.tryFileLock("chain.lock"), true);
  const rc = await runner.cmdRun([], null);
  assert.equal(rc, runner.EXIT_CHAIN_BUSY);
  st.releaseFileLock("chain.lock");
});

test("cmdRun：EXIT 标记优先（零轮退出）", async () => {
  writeRelayFile("PLAN.md", "# 计划\n<!-- RELAY:EXIT -->\n");
  process.env.RELAY_AGENT_CMD = "true";
  const rc = await runner.cmdRun(["--once"], null);
  assert.equal(rc, runner.EXIT_DONE);
});

test("cmdRun：预算熔断（used>=max，启动前判）", async () => {
  seedPlan([{ title: "任务", verify: "true" }]);
  const doc = plan.loadPlan()!;
  doc.budget.used_rounds = doc.budget.max_rounds;
  plan.savePlan(doc);
  process.env.RELAY_AGENT_CMD = "true";
  const rc = await runner.cmdRun([], null);
  assert.equal(rc, runner.EXIT_BUDGET);
});

test("cmdRun：mock agent 全轮闭环（verify 过 → done → EXIT_DONE）", async () => {
  seedPlan([{ title: "真任务", verify: "true" }]);
  process.env.RELAY_AGENT_CMD = "true";
  const rc = await runner.cmdRun(["--max", "4"], null);
  assert.equal(rc, runner.EXIT_DONE);
  const doc = plan.loadPlan()!;
  assert.equal(doc.tasks[0].status, "done");
  assert.equal(doc.budget.used_rounds, 1);
  // 心跳与逐轮日志落地
  assert.ok(fs.existsSync(path.join(st.relayDir(), "heartbeat")));
  const runs = readRelayFile("runs.jsonl").trim().split("\n").map((l) => JSON.parse(l));
  assert.ok(runs.some((r) => r.task === "T1" && r.exit === 0));
  // 链锁用后释放
  assert.ok(!fs.existsSync(path.join(st.relayDir(), "chain.lock")));
});

test("cmdRun：0.13 详情落盘（runs/T#-N.log + runs.jsonl 扩展 prompt_head/out_tail/log）", async () => {
  seedPlan([{ title: "落盘任务", verify: "true" }]);
  // 假 agent 往 stdout 写标记行，验证 tee 落盘
  process.env.RELAY_AGENT_CMD = 'sh -c "echo relay-log-marker; true"';
  const rc = await runner.cmdRun(["--max", "4"], null);
  assert.equal(rc, runner.EXIT_DONE);
  const logPath = path.join(st.relayDir(), "runs", "T1-1.log");
  assert.ok(fs.existsSync(logPath), "轮日志文件应落盘");
  assert.ok(fs.readFileSync(logPath, "utf-8").includes("relay-log-marker"), "stdout 应 tee 进日志");
  const runs = readRelayFile("runs.jsonl").trim().split("\n").map((l) => JSON.parse(l));
  const rec = runs.find((r) => r.task === "T1" && !r.kind);
  assert.ok(rec, "实施轮记录存在");
  assert.equal(rec.log, path.join("runs", "T1-1.log"));
  assert.ok(String(rec.prompt_head).includes("[relay 第1轮]"), "prompt_head 落前 200 字");
  assert.ok(String(rec.out_tail).includes("relay-log-marker"), "out_tail 落日志尾部");
});

test("cmdRun：验收失败 → failed（不再认领，--max 1 退 EXIT_MAX_ROUNDS）", async () => {
  seedPlan([{ title: "坏任务", verify: "false" }]);
  process.env.RELAY_AGENT_CMD = "true";
  const rc = await runner.cmdRun(["--max", "1"], null);
  assert.equal(rc, runner.EXIT_MAX_ROUNDS);
  assert.equal(plan.loadPlan()!.tasks[0].status, "failed");
});

test("cmdRun：手动验收未确认 → 释放重试", async () => {
  seedPlan([{ title: "手动任务" }]); // 无 --verify
  process.env.RELAY_AGENT_CMD = "true";
  await runner.cmdRun(["--max", "1"], null);
  const t = plan.loadPlan()!.tasks[0];
  assert.equal(t.status, "todo");
  assert.equal(t.claimed_by, null);
  assert.equal(t.attempts, 1);
});

test("cmdRun：轮超时 → 崩溃计数 + 退避可配 0", async () => {
  seedPlan([{ title: "慢任务", verify: "true" }]);
  writeRelayFile("config.json", JSON.stringify({
    runner: { round_timeout_secs: 1, backoff_secs: [0] },
  }));
  process.env.RELAY_AGENT_CMD = "sleep 30";
  const rc = await runner.cmdRun(["--max", "1"], null);
  assert.equal(rc, runner.EXIT_MAX_ROUNDS);
  const t = plan.loadPlan()!.tasks[0];
  assert.equal(t.status, "todo"); // 崩溃 <3 次 → 释放回 todo
  assert.equal(t.crash_count, 1);
  assert.equal(t.claimed_by, null);
});

test("cmdRun：无账本纯里程碑轮 + 无进展熔断", async () => {
  // 无 plan.json：单会话推进轮，fingerprint 恒定 → fuse 触发
  process.env.RELAY_AGENT_CMD = "true";
  const rc = await runner.cmdRun(["--max", "8", "--fuse", "2"], null);
  assert.equal(rc, runner.EXIT_NO_PROGRESS);
});

test("cmdRun：崩溃计数超限 → blocked 绕行", async () => {
  seedPlan([{ title: "必崩任务", verify: "true" }]);
  writeRelayFile("config.json", JSON.stringify({
    runner: { round_timeout_secs: 1, backoff_secs: [0] },
  }));
  process.env.RELAY_AGENT_CMD = "sleep 30";
  const rc = await runner.cmdRun(["--max", "4"], null);
  assert.equal(rc, runner.EXIT_MAX_ROUNDS);
  const t = plan.loadPlan()!.tasks[0];
  assert.equal(t.status, "blocked");
  assert.ok(t.crash_count > runner.MAX_TASK_CRASHES);
});

test("waitProc 无进展检测：CPU 零增长的静默进程被记 idle 击杀", async () => {
  const { waitProc } = await import("../src/relay_core/runner.js");
  const { spawn } = await import("node:child_process");
  const child = spawn("/bin/sleep", ["300"], {
    detached: process.platform !== "win32",
    stdio: "ignore",
  });
  const t0 = Date.now();
  const { rec, crash } = await waitProc(child, 60_000, 700, 200);
  assert.equal(rec, "idle");
  assert.equal(crash, true);
  assert.ok(Date.now() - t0 < 15_000, "idle 判定应秒级触发而非等总时长");
});

test("waitProc 总时长安全网仍生效（timeout 记录）", async () => {
  const { waitProc } = await import("../src/relay_core/runner.js");
  const { spawn } = await import("node:child_process");
  const child = spawn("/bin/sleep", ["300"], {
    detached: process.platform !== "win32",
    stdio: "ignore",
  });
  const { rec } = await waitProc(child, 500, 0, 100);
  assert.equal(rec, "timeout");
});

// --------------------------------------------------------------------------- #
// 0.13 T9：健康检查（假完成兜底）                                               #
// --------------------------------------------------------------------------- #

test("healthVerdict：特征行计数与阈值/自定义 patterns/坏正则", () => {
  const log = path.join(st.relayDir(), "runs", "h.log");
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, Array.from({ length: 6 }, () => "boom AI_APICallError: upstream 500").join("\n"), "utf-8");
  const v = runner.healthVerdict(log, {});
  assert.equal(v.health, "api_error");
  assert.equal(v.hits, 6);
  // 3 行不过阈值
  fs.writeFileSync(log, Array.from({ length: 3 }, () => "x ECONNRESET y").join("\n"), "utf-8");
  assert.equal(runner.healthVerdict(log, {}).health, null);
  // 自定义 patterns + 坏正则跳过
  fs.writeFileSync(log, Array.from({ length: 5 }, () => "custom-flake").join("\n"), "utf-8");
  const v2 = runner.healthVerdict(log, { health_patterns: ["custom-flake", "([bad"] });
  assert.equal(v2.health, "api_error");
  // 缺日志 → null
  assert.deepEqual(runner.healthVerdict(null, {}), { health: null, hits: 0 });
});

test("settleTask：验收过但健康命中 → 作废回 todo 不置 done", async () => {
  const doc = plan.newPlanDoc("T9 演练");
  plan.addTask(doc, "假完成任务", null, "true"); // verify 恒过
  plan.savePlan(doc);
  const d1 = plan.loadPlan()!;
  const t = plan.findTask(d1, "T1")!;
  t.status = "doing"; t.claimed_by = "runner"; t.claimed_at = st.nowIso();
  plan.savePlan(d1);
  // 造本轮日志：5+ 行 API 错误
  const logAbs = path.join(st.relayDir(), "runs", "T1-1.log");
  fs.mkdirSync(path.dirname(logAbs), { recursive: true });
  fs.writeFileSync(logAbs, Array.from({ length: 6 }, () => "AI_APICallError at provider").join("\n"), "utf-8");
  await runner.settleTask("T1", null, "zcode", 600, 1, "api_error");
  const t2 = plan.findTask(plan.loadPlan()!, "T1")!;
  assert.equal(t2.status, "todo", "健康命中不得置 done");
  assert.equal(t2.attempts, 1);
});

test("settleTask：健康干净 → 正常置 done（对照）", async () => {
  const doc = plan.newPlanDoc("T9b 演练");
  plan.addTask(doc, "正常任务", null, "true");
  plan.savePlan(doc);
  const d1 = plan.loadPlan()!;
  const t = plan.findTask(d1, "T1")!;
  t.status = "doing"; t.claimed_by = "runner"; t.claimed_at = st.nowIso();
  plan.savePlan(d1);
  await runner.settleTask("T1", null, "zcode", 600, 1, null);
  assert.equal(plan.findTask(plan.loadPlan()!, "T1")!.status, "done");
});

test("自报 done：审计开启时置 pending 不静默放行", async () => {
  const doc = plan.newPlanDoc("T9c 演练");
  plan.addTask(doc, "自报任务", null, "true");
  plan.savePlan(doc);
  const d1 = plan.loadPlan()!;
  const t = plan.findTask(d1, "T1")!;
  t.status = "doing"; t.claimed_by = "me"; t.claimed_at = st.nowIso();
  plan.savePlan(d1);
  writeRelayFile("config.json", JSON.stringify({ audit: { enabled: true, max_rounds: 2 } }));
  await cli.cmdTask(["done", "T1"], null);
  const t2 = plan.findTask(plan.loadPlan()!, "T1")!;
  assert.equal(t2.status, "done");
  assert.equal((t2.audit as any).status, "pending");
  // 审计关闭（缺省）：照旧放行不置 pending（覆盖掉前半段留下的 config）
  writeRelayFile("config.json", "{}");
  const doc2 = plan.newPlanDoc("T9d 演练");
  plan.addTask(doc2, "自报任务二", null, "true");
  plan.savePlan(doc2);
  const d3 = plan.loadPlan()!;
  const t3 = plan.findTask(d3, "T1")!;
  t3.status = "doing"; t3.claimed_by = "me"; t3.claimed_at = st.nowIso();
  plan.savePlan(d3);
  await cli.cmdTask(["done", "T1"], null);
  const t4 = plan.findTask(plan.loadPlan()!, "T1")!;
  assert.equal((t4.audit as any).status, "none");
});
