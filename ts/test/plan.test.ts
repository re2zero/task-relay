// plan —— 任务账本：ID/依赖/CAS 认领/过期回收/验收/lint/刮取渲染。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import * as plan from "../src/relay_core/plan.js";
import { newPlanDoc } from "../src/relay_core/plan.js";
import { setupProject, writeRelayFile, readRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject();
});

test("addTask：T 序号自增 + depends 去重 + 默认字段", () => {
  const doc = newPlanDoc("p");
  const t1 = plan.addTask(doc, "第一件事", "M1", "true", ["T1", "T1", "t1 "]);
  const t2 = plan.addTask(doc, "第二件事", "M1", "true");
  assert.equal(t1.id, "T1");
  assert.equal(t2.id, "T2");
  assert.deepEqual(t1.depends, ["T1"]); // 依赖自身被去重保序
  assert.equal(t1.verify.type, "shell");
  assert.equal(t2.cleanup, "rm -rf .relay/work/T2/");
  assert.equal(t2.audit.status, "none");
});

test("findTask：精确/唯一前缀/多义返回 null", () => {
  const doc = newPlanDoc("p");
  plan.addTask(doc, "A");
  plan.addTask(doc, "B");
  plan.addTask(doc, "C");
  assert.equal(plan.findTask(doc, "t2")!.id, "T2");
  assert.equal(plan.findTask(doc, "T")!, null); // 多义
  assert.equal(plan.findTask(doc, "zz"), null);
});

test("next_actionable：依赖解析 + 租约新鲜跳过 + failed 重试上限", () => {
  const doc = newPlanDoc("p");
  const a = plan.addTask(doc, "A");
  const b = plan.addTask(doc, "B", null, "true", ["T1"]);
  assert.equal(plan.nextActionable(doc)!.id, "T1");
  a.status = "done";
  assert.equal(plan.nextActionable(doc)!.id, "T2");
  // B 被新鲜租约持有 → 无可做
  plan.claimTask(b, "someone-else");
  assert.equal(plan.nextActionable(doc), null);
  // 租约过期 → 回收后可做
  b.claimed_at = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  assert.deepEqual(plan.releaseStaleClaims(doc), ["T2"]);
  assert.equal(b.status, "todo");
  // failed：attempts < 2 可重试，≥2 不再选
  b.status = "failed";
  b.attempts = 0;
  assert.equal(plan.nextActionable(doc)!.id, "T2");
  b.attempts = 2;
  assert.equal(plan.nextActionable(doc), null);
});

test("tryClaim：CAS 并发互斥 + force 抢占", async () => {
  const doc = newPlanDoc("p");
  plan.addTask(doc, "争议任务");
  plan.savePlan(doc); // CAS 走磁盘账本（update_plan 从 plan.json 读）
  const [ok1, info1] = await plan.tryClaim("T1", "alice");
  assert.deepEqual([ok1, info1], [true, "争议任务"]);
  const [ok2, info2] = await plan.tryClaim("T1", "bob");
  assert.deepEqual([ok2, info2], [false, "alice"]);
  const [ok3] = await plan.tryClaim("T1", "bob", 60, true);
  assert.equal(ok3, true);
  const saved = JSON.parse(readRelayFile("plan.json"));
  assert.equal(saved.tasks[0].claimed_by, "bob");
});

test("runVerify：pipefail 传播 + timeout + manual", () => {
  const doc = newPlanDoc("p");
  const t1 = plan.addTask(doc, "过", null, "true");
  assert.deepEqual(plan.runVerify(t1, process.cwd()), [true, ""]);
  const t2 = plan.addTask(doc, "败", null, "false");
  const [passed2, detail2] = plan.runVerify(t2, process.cwd());
  assert.equal(passed2, false);
  assert.equal(t2.result.exit, 1);
  const t3 = plan.addTask(doc, "管吞", null, "false | tail -n 1"); // pipefail 不许 tail 吞掉
  const [passed3] = plan.runVerify(t3, process.cwd());
  assert.equal(passed3, false);
  const t4 = plan.addTask(doc, "手"); // 无 --verify
  assert.deepEqual(plan.runVerify(t4, process.cwd()), [null, "manual"]);
  const t5 = plan.addTask(doc, "超", null, "sleep 5");
  const [passed5] = plan.runVerify(t5, process.cwd(), 1);
  assert.equal(passed5, false);
  assert.equal(t5.result.exit, "timeout");
});

test("runVerify：默认超时按秒计（回归：曾按毫秒直传 spawnSync，600 变 0.6s）", () => {
  const doc = newPlanDoc("p");
  // sleep 1.5 > 0.6s（bug 在场必 ETIMEDOUT），≪ 600s（修复后必须跑完）
  const t1 = plan.addTask(doc, "秒级命令", null, "sleep 1.5");
  const [passed] = plan.runVerify(t1, process.cwd());
  assert.equal(passed, true);
  assert.equal(t1.result.exit, 0);
});

test("lint_plan：依赖环/未知依赖/自依赖为 error；无验收为 warn", () => {
  const doc = newPlanDoc("p");
  plan.addTask(doc, "环1", null, "true", ["T2"]);
  plan.addTask(doc, "环2", null, "true", ["T1"]);
  plan.addTask(doc, "未知", null, null, ["T9"]);
  const issues = plan.lintPlan(doc);
  const errors = issues.filter((i) => i.level === "error");
  const codes = errors.map((e) => e.code).sort();
  // 环 {T1,T2} 按节点集合去重只报一次
  assert.deepEqual(codes, ["dep-cycle", "unknown-depend"]);
  assert.ok(issues.some((i) => i.code === "no-verify" && i.level === "warn"));
  assert.equal(plan.lintHasErrors(issues), true);
});

test("self-depend 为 error；干净账本零 error", () => {
  const doc = newPlanDoc("p");
  plan.addTask(doc, "自环", null, "true", ["T1"]);
  const issues = plan.lintPlan(doc);
  // 自依赖同时命中 self-depend 与 dep-cycle（环 [T1]）
  assert.deepEqual(
    issues.filter((i) => i.level === "error").map((i) => i.code).sort(),
    ["dep-cycle", "self-depend"],
  );
  const clean = newPlanDoc("p");
  plan.addTask(clean, "正常", null, "true");
  assert.equal(plan.lintPlan(clean).filter((i) => i.level === "error").length, 0);
});

test("deliver 路径交集检测（祖先目录边界）", () => {
  const doc = newPlanDoc("p");
  plan.addTask(doc, "甲", null, "true", null, ["src/a"]);
  plan.addTask(doc, "乙", null, "true", null, ["src/ab"]);
  plan.addTask(doc, "丙", null, "true", null, ["src/a/b"]);
  const overlaps = plan.lintPlan(doc).filter((i) => i.code === "deliver-overlap");
  assert.equal(overlaps.length, 1); // src/a ↔ src/a/b 冲突；src/a 与 src/ab 不算
  assert.ok(overlaps[0].message.includes("src/a ↔ src/a/b"));
});

test("scrapePlanMd：里程碑与阶段条目", () => {
  writeRelayFile("PLAN.md", [
    "# 项目计划：刮取",
    "",
    "## 里程碑",
    "- [x] M1 完成的事 —— 验收：测试全绿",
    "- [ ] M2 未完成",
    "",
    "## 当前焦点",
    "- 当前里程碑：M2",
    "- 下一步精确动作：改 foo.py:12",
    "",
    "## 阶段拆解（当前里程碑内，可选）",
    "- [x] P1 已完成阶段",
    "- [ ] P2 待做阶段",
    "",
    "## 决策与死路（追加式）",
  ].join("\n") + "\n");
  const [milestones, tasks, cur] = plan.scrapePlanMd();
  assert.equal(milestones.length, 2);
  assert.equal(milestones[0].status, "done");
  assert.equal(milestones[0].acceptance, "测试全绿");
  assert.equal(tasks.length, 2);
  assert.deepEqual(tasks[1], { title: "P2 待做阶段", done: false });
  assert.equal(cur, "M2");
  assert.equal(plan.planFocusHint(), "（当前里程碑：M2；下一步精确动作：改 foo.py:12）");
});

test("renderPlanMd：渲染回 PLAN.md 两段", () => {
  writeRelayFile("PLAN.md", [
    "# 项目计划：渲染",
    "## 里程碑",
    "- [ ] M1 旧内容",
    "## 阶段拆解（当前里程碑内，可选）",
    "- [ ] 旧条目",
    "## 决策与死路（追加式）",
    "- 散文保留",
  ].join("\n") + "\n");
  const doc = newPlanDoc("p");
  doc.milestones = [{ id: "M1", title: "新名", acceptance: "", status: "done" }];
  plan.addTask(doc, "任务甲", "M1");
  doc.tasks[0].status = "doing";
  plan.renderPlanMd(doc, { current_milestone: "M1" } as any);
  const md = readRelayFile("PLAN.md");
  assert.ok(md.includes("- [x] M1 新名"));
  assert.ok(md.includes("- [ ] T1 任务甲（进行中）"));
  assert.ok(md.includes("- 散文保留")); // 散文段不动
  assert.ok(!md.includes("旧条目"));
});

test("migrate_doc：v1 补默认（幂等）", () => {
  const v1: Record<string, any> = { version: 1, project: "p", tasks: [{ id: "T1", title: "旧" }] };
  plan.migrateDoc(v1);
  assert.equal(v1.version, 2);
  assert.equal(v1.stage, "execute");
  assert.equal(v1.gates.proposal, "approved");
  assert.equal(v1.tasks[0].deliver.length, 0);
  assert.equal(v1.tasks[0].audit.status, "none");
  assert.equal(v1.budget.max_rounds, 40);
  // 幂等
  plan.migrateDoc(v1);
  assert.equal(v1.version, 2);
});

test("clip：空白折叠与截断", () => {
  assert.equal(plan.clip("a  b\n c"), "a b c");
  assert.equal(plan.clip("x".repeat(50), 10), "xxxxxxxxx…");
});
