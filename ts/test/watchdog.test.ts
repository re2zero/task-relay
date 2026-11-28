// watchdog —— L2 判据：三条件决策表、休眠免疫、重启预算/ALERT、reset。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as watchdog from "../src/relay_core/watchdog.js";
import * as plan from "../src/relay_core/plan.js";
import * as st from "../src/relay_core/state.js";
import { setupProject, writeRelayFile, readRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject();
});

function seedActivePlan(): void {
  const doc = plan.newPlanDoc("watchdog 演练");
  plan.addTask(doc, "长任务", null, "true");
  plan.savePlan(doc);
}

function touchHeartbeat(ageSecs: number): void {
  const p = path.join(st.relayDir(), "heartbeat");
  fs.writeFileSync(p, "", "utf-8");
  const old = new Date(Date.now() - ageSecs * 1000);
  fs.utimesSync(p, old, old);
}

test("heartbeat_age：缺失 null；超龄取正", () => {
  assert.equal(watchdog.heartbeatAge(), null);
  touchHeartbeat(700);
  const age = watchdog.heartbeatAge();
  assert.ok(age !== null && 690 <= age && age <= 710, String(age));
});

test("slept：纯函数决策（墙钟增量 > uptime 增量 + 容差）", () => {
  assert.equal(watchdog.slept(100, 1000, 160, 1600, 60), true);  // 睡了 ~440s
  assert.equal(watchdog.slept(100, 1000, 690, 1590, 60), false); // 正常流逝（增量相抵）
  assert.equal(watchdog.slept(null, 1000, 690, 1590, 60), false); // 无基线不判
  assert.equal(watchdog.slept(100, 1000, 590, 900, 60), false);  // 墙钟倒退不判
});

test("check_once：noplan/notasks/done 三态不动作", async () => {
  let r = await watchdog.checkOnce();
  assert.equal(r.action, "noplan");
  const doc = plan.newPlanDoc("x");
  plan.savePlan(doc);
  r = await watchdog.checkOnce();
  assert.equal(r.action, "notasks");
  plan.addTask(doc, "事", null, "true");
  (doc.tasks as any[])[0].status = "done";
  plan.savePlan(doc);
  r = await watchdog.checkOnce();
  assert.equal(r.action, "done");
});

test("check_once：心跳新鲜 → idle；链活着 → busy", async () => {
  seedActivePlan();
  touchHeartbeat(10);
  let r = await watchdog.checkOnce();
  assert.equal(r.action, "idle");
  // 链锁被活进程持有 → busy（哪怕心跳超龄）
  touchHeartbeat(2000);
  assert.equal(st.tryFileLock("chain.lock"), true);
  r = await watchdog.checkOnce();
  assert.equal(r.action, "busy");
  st.releaseFileLock("chain.lock");
  // 锁释放且心跳超龄 → dry-run 给出拉链预告
  r = await watchdog.checkOnce({ dryRun: true });
  assert.equal(r.action, "dry-run");
  assert.ok(r.message.includes("将拉起链条（1/3）"));
});

test("check_once：拉链注入 + 计数 + watchdog.json 采样", async () => {
  seedActivePlan();
  touchHeartbeat(2000);
  const pids: string[][] = [];
  const r = await watchdog.checkOnce({
    spawn: (cmd: string[]) => {
      pids.push(cmd);
      return 4321;
    },
  });
  assert.equal(r.action, "restart");
  assert.ok(r.message.includes("第 1/3 次重启，pid=4321"));
  assert.deepEqual(pids[0], ["run", "--max", "8"]);
  assert.ok(readRelayFile("watchdog.log").includes("拉起链条"));
  assert.ok(readRelayFile("watchdog.log").includes("pid=4321"));
  const wd = JSON.parse(readRelayFile("watchdog.json"));
  assert.equal(wd.last_action, "restart");
  assert.equal(wd.checks, 1);
  assert.equal(plan.loadPlan()!.budget.used_restarts, 1);
  // watchdog.lock 已释放（可再次抢）
  assert.equal(st.tryFileLock("watchdog.lock"), true);
  st.releaseFileLock("watchdog.lock");
});

test("check_once：连拉无进展到上限 → ALERT 停手", async () => {
  seedActivePlan();
  touchHeartbeat(2000);
  const spawnNoop = () => 999;
  await watchdog.checkOnce({ spawn: spawnNoop });
  await watchdog.checkOnce({ spawn: spawnNoop });
  await watchdog.checkOnce({ spawn: spawnNoop }); // 3/3
  const r = await watchdog.checkOnce({ spawn: spawnNoop }); // 4 次 → alert
  assert.equal(r.action, "alert");
  const alert = readRelayFile("ALERT.md");
  assert.ok(alert.includes("# ALERT：无人值守链连续重启仍无进展"));
  assert.ok(alert.includes("预算耗尽") || alert.includes("处置步骤"));
  assert.ok(alert.includes("budget.max_restarts=3"));
});

test("check_once：有进展 → 计数清零再拉", async () => {
  seedActivePlan();
  await plan.updatePlan((doc) => {
    plan.addTask(doc!, "另一件事", null, "true");
  });
  touchHeartbeat(2000);
  await watchdog.checkOnce({ spawn: () => 1 });
  await watchdog.checkOnce({ spawn: () => 2 });
  // 计划进展：第一件 done（仍留一件活任务，计划未完成）
  await plan.updatePlan((doc) => {
    doc!.tasks[0].status = "done";
  });
  touchHeartbeat(2000);
  const r = await watchdog.checkOnce({ spawn: () => 3 });
  assert.equal(r.action, "restart");
  assert.ok(r.message.includes("第 1/3 次重启")); // 清零后重新从 1 起
  assert.equal(plan.loadPlan()!.budget.used_restarts, 1);
});

test("check_once：休眠免疫跳过判定", async () => {
  seedActivePlan();
  // 建立基线采样
  touchHeartbeat(10);
  await watchdog.checkOnce({ nowUptime: 100, nowWall: 1000 });
  touchHeartbeat(2000); // 心跳超龄
  // uptime 只涨 100s，墙钟涨 1000s → 睡了 900s → 本轮跳过
  const r = await watchdog.checkOnce({ nowUptime: 200, nowWall: 2000 });
  assert.equal(r.action, "slept");
});

test("cmd_reset：清 ALERT/采样/计数", async () => {
  seedActivePlan();
  touchHeartbeat(2000);
  await watchdog.checkOnce({ spawn: () => 1 });
  await watchdog.checkOnce({ spawn: () => 2 });
  await watchdog.checkOnce({ spawn: () => 3 });
  await watchdog.checkOnce({ spawn: () => 4 }); // alert
  assert.ok(fs.existsSync(path.join(st.relayDir(), "ALERT.md")));
  await watchdog.cmdReset([], null);
  assert.ok(!fs.existsSync(path.join(st.relayDir(), "ALERT.md")));
  assert.ok(!fs.existsSync(path.join(st.relayDir(), "watchdog.json")));
  assert.equal(plan.loadPlan()!.budget.used_restarts, 0);
});

test("cmd_watchdog：help 与未知子命令", async () => {
  const buf: string[] = [];
  const origLog = console.log;
  console.log = (m: string) => buf.push(m);
  await watchdog.cmdWatchdog(["--help"], null);
  console.log = origLog;
  assert.ok(buf.join("\n").includes("watchdog <check|install|uninstall|status|reset>"));
  await assert.rejects(
    () => watchdog.cmdWatchdog(["wat"], null),
    (err: any) => err instanceof watchdog.UsageError && err.message.includes("reset        清 ALERT.md"),
  );
});

test("unitFiles：单元文本含 node 入口与 PATH 探测", () => {
  const [sp, st_text, tp, tt] = watchdog.unitFiles();
  assert.ok(sp.endsWith(".service") && tp.endsWith(".timer"));
  assert.ok(sp.includes(watchdog.unitBase()));
  assert.ok(st_text.includes("ExecStart=") && st_text.includes("relay.js watchdog check"));
  assert.ok(st_text.includes("ZCODE_PROJECT_DIR="));
  assert.ok(tt.includes("OnUnitActiveSec=5min"));
  writeRelayFile("config.json", JSON.stringify({ watchdog: { check_interval_secs: 120 } }));
  const [, , , tt2] = watchdog.unitFiles();
  assert.ok(tt2.includes("OnUnitActiveSec=2min"));
});

test("cmd_install：dry-run 不落盘", async () => {
  process.env.SESSION_RELAY_SYSTEMD_DIR = path.join(st.relayDir(), "systemd-test");
  const rc = await watchdog.cmdInstall(["--dry-run"], null);
  assert.equal(rc, 0);
  assert.ok(!fs.existsSync(process.env.SESSION_RELAY_SYSTEMD_DIR));
  delete process.env.SESSION_RELAY_SYSTEMD_DIR;
});
