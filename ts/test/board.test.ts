// board —— 三件套投影一致性、XSS 防线、runs/audit/alert 采集、Hub 发现与守护生命周期。
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import * as board from "../src/relay_core/board.js";
import * as plan from "../src/relay_core/plan.js";
import * as st from "../src/relay_core/state.js";
import { setupProject, writeRelayFile, readRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject();
});

function seedTwoTasks(): void {
  const doc = plan.newPlanDoc("测试计划");
  doc.stage = "execute";
  const a = plan.addTask(doc, "登录", null, "true");
  const b = plan.addTask(doc, "支付", null, "true");
  plan.savePlan(doc);
}

test("md/html/json 同源投影", () => {
  seedTwoTasks();
  const [mdPath, htmlPath] = board.render();
  const md = fs.readFileSync(mdPath, "utf-8");
  const html = fs.readFileSync(htmlPath, "utf-8");
  assert.ok(md.includes("# 看板：测试计划"));
  assert.ok(md.includes("T1"));
  assert.ok(md.includes("支付"));
  assert.ok(md.includes("阶段：execute"));
  assert.ok(md.includes("0/2 done"));
  assert.ok(md.includes("| ID | 任务 | 状态 |"));
  assert.ok(html.includes("<!doctype html>"));
  assert.ok(html.includes("<style>")); // 单文件内联 CSS
  assert.ok(html.includes('id="board-data"')); // 内联数据
  assert.ok(html.includes('"stage": "execute"'));
  assert.ok(html.includes('"clarify"'));
  assert.ok(html.includes('"done": 0'));
  assert.ok(html.includes('"total": 2'));
  // board.json（indent=1）与刷新口
  const jj = JSON.parse(readRelayFile("board.json"));
  assert.equal(jj.total, 2);
  assert.ok("budget" in jj);
  assert.ok("watchdog_restarts" in jj);
});

test("html XSS 防线：payload </ 转义，原文保留由 JS 端 esc 展示", async () => {
  seedTwoTasks();
  await plan.updatePlan((doc) => {
    doc!.tasks[0].title = "<script>alert(1)</script>";
  });
  const [, htmlPath] = board.render();
  const html = fs.readFileSync(htmlPath, "utf-8");
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("<\\/script>"));
  assert.ok(html.includes("alert(1)"));
});

test("采集：runs/audit/alert/heartbeat 进投影", () => {
  seedTwoTasks();
  writeRelayFile("ALERT.md", "# ALERT\n链停了");
  writeRelayFile("runs.jsonl", [
    '{"round":2,"ts":"t","task":null,"exit":3,"secs":0.4}',
    '{"round":3,"ts":"t","task":"T1","exit":0,"secs":1.5}',
  ].join("\n") + "\n");
  writeRelayFile("audit/T1-1.md", "PASS\n核对完成");
  const data = board.collect();
  assert.ok(data.alert.includes("链停了"));
  assert.equal(data.runs.length, 2);
  assert.deepEqual(data.runs[1], { round: 3, ts: "t", task: "T1", exit: 0, secs: 1.5 });
  assert.equal(data.audits[0].verdict, "PASS");
  const md = board.renderMd(data);
  assert.ok(md.includes("⚠ ALERT"));
  assert.ok(md.includes("链停了"));
  assert.ok(md.includes("T1-1.md"));
  assert.ok(md.includes("PASS"));
  assert.ok(md.includes("| 3 | t | T1 | 0 | 1.5 |"));
  assert.ok(md.includes("心跳："));
  const html = board.renderHtml(data);
  assert.ok(html.includes("链停了"));
});

test("verify 后渲染：1/2 done", async () => {
  seedTwoTasks();
  await plan.updatePlan((doc) => {
    doc!.tasks[0].status = "done";
  });
  board.render();
  const md = readRelayFile("board.md");
  assert.ok(md.includes("1/2 done"));
  assert.ok(md.includes("| T1 | 登录 | done |"));
});

test("refresh 失败不抛（投影层与主流程隔离）", () => {
  const keep = process.env.ZCODE_PROJECT_DIR;
  process.env.ZCODE_PROJECT_DIR = "/nonexistent-for-board";
  assert.equal(board.refresh(), null);
  process.env.ZCODE_PROJECT_DIR = keep;
});

// --------------------------------------------------------------------------- #
// Hub：发现 / 注册表 / 守护生命周期 / 路由                                      #
// --------------------------------------------------------------------------- #

function makeLabProject(name: string, percent: number): string {
  const labRoot = path.join(os.tmpdir(), "relay-board-lab");
  fs.mkdirSync(labRoot, { recursive: true });
  const dir = path.join(labRoot, name);
  fs.mkdirSync(path.join(dir, ".relay"), { recursive: true });
  const doc = plan.newPlanDoc(name);
  const t = plan.addTask(doc, "唯一任务", null, "true");
  t.status = percent === 100 ? "done" : "todo";
  // 注意：plan.savePlan 落到「当前项目」的 .relay——lab 项目必须直写自己的账本
  fs.writeFileSync(path.join(dir, ".relay", "plan.json"), JSON.stringify(doc, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, ".relay", "state.json"),
    JSON.stringify({ status: percent === 100 ? "done" : "active", sessions: [], project: name }));
  board.render(path.join(dir, ".relay"));
  return dir;
}

test("discoverProjects：扫描根发现 alpha/beta 且概要正确", () => {
  const labRoot = path.join(os.tmpdir(), "relay-board-lab");
  fs.rmSync(labRoot, { recursive: true, force: true });
  const alpha = makeLabProject("alpha", 100);
  makeLabProject("beta", 0);
  writeRelayFile("config.json", JSON.stringify({ board: { scan_roots: [labRoot], scan_depth: 2 } }));
  const rows = board.discoverProjects();
  const names = rows.map((r) => r.name);
  assert.ok(names.includes("alpha"));
  assert.ok(names.includes("beta"));
  const beta = rows.find((r) => r.name === "beta")!;
  assert.equal(beta.percent, 0);
  assert.equal(rows.find((r) => r.name === "alpha")!.percent, 100);
  cleanupEnv();
  setupProject();
  writeRelayFile("config.json", JSON.stringify({ board: { scan_roots: [labRoot] } }));
});

test("hub 生命周期：start 幂等 / http 路由 / api/stop 受控停机", async () => {
  const labRoot = path.join(os.tmpdir(), "relay-board-lab");
  const regFile = path.join(os.tmpdir(), `relay-hub-reg-${process.pid}.json`);
  process.env.RELAY_BOARD_REGISTRY = regFile;
  const rdir = path.join(labRoot, "beta", ".relay");
  // 守护是独立进程：扫描配置必须写进 Hub 所属项目的 .relay（守护读那里）
  writeRelayFile("config.json", JSON.stringify({ board: { scan_roots: [labRoot] } }));
  fs.writeFileSync(path.join(rdir, "config.json"),
    JSON.stringify({ board: { scan_roots: [labRoot] } }));

  const [reg, fresh] = await board.hubStart();
  assert.equal(fresh, true);
  assert.ok(board.hubRegistry());

  const get = (p: string): Promise<{ status: number | undefined; body: Buffer }> =>
    new Promise((resolve, reject) => {
      http.get({ host: "127.0.0.1", port: reg.port, path: p }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
      }).on("error", reject);
    });

  const hub = JSON.parse((await get("/hub.json")).body.toString("utf-8"));
  const names = hub.projects.map((p: any) => p.name).sort();
  assert.deepEqual(names, ["alpha", "beta"]);
  const bjson = JSON.parse((await get("/board.json?p=beta")).body.toString("utf-8"));
  assert.equal(bjson.project, "beta");
  assert.equal((await get("/board.json?p=missing")).status, 404);
  const page = await get("/board.html");
  assert.equal(page.status, 200);
  assert.ok(page.body.includes("board-data"));

  // api/stop：受控停机 + 注册表清理
  const stopRes = await new Promise<{ status: number | undefined }>((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: reg.port, path: "/api/stop", method: "POST" },
      (res) => resolve({ status: res.statusCode }),
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(stopRes.status, 200);
  const deadline = Date.now() + 5000;
  while (board.hubRegistry() && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(board.hubRegistry(), null);
  assert.equal(board.hubStop(), false); // 再停=未运行
  delete process.env.RELAY_BOARD_REGISTRY;
});

after(() => {
  fs.rmSync(path.join(os.tmpdir(), "relay-board-lab"), { recursive: true, force: true });
});
