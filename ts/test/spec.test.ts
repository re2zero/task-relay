// constitution + spec —— 宪法模板/清单与门禁状态机。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import * as constitution from "../src/relay_core/constitution.js";
import * as spec from "../src/relay_core/spec.js";
import * as plan from "../src/relay_core/plan.js";
import { setupProject, readRelayFile, writeRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject();
});

test("constitution：ensure 只建一次 + checklist 抽编号条目", () => {
  const [p1, created1] = constitution.ensure("狗粮项目");
  assert.equal(created1, true);
  assert.ok(readRelayFile("CONSTITUTION.md").includes("# 项目宪法：狗粮项目"));
  const [p2, created2] = constitution.ensure("另一个名");
  assert.equal(created2, false);
  assert.equal(p1, p2);
  // 项目自定义后清单跟着变
  writeRelayFile("CONSTITUTION.md", constitution.DEFAULT_TEMPLATE.replace("{project}", "x") +
    "\n13. 自定义条目：不许删 .relay/\n");
  const list = constitution.checklist();
  assert.ok(list.some((l) => l.startsWith("8. **不可逆操作禁令**")));
  assert.ok(list.some((l) => l.startsWith("13. 自定义条目")));
});

test("new_plan：建变更包 + 双门 pending + 宪法落地", () => {
  const r = spec.newPlan("给看板加 CSRF 防护", "csrf-guard");
  assert.equal(r.stage, "clarify");
  assert.deepEqual(r.gates, { proposal: "pending", plan: "pending" });
  assert.deepEqual(r.created, ["proposal.md", "design.md", "tasks.md"]);
  assert.equal(r.constitution_created, true);
  const doc = plan.loadPlan()!;
  assert.equal(doc.stage, "clarify");
  assert.equal(doc.spec, ".relay/spec/csrf-guard/");
  // 再建不 force 报错
  assert.throws(() => spec.newPlan("另一个目标"), /已有进行中的任务账本/);
  // 模板不覆盖人改过的内容：删掉 design/tasks 再 force 重建，proposal 应 kept
  writeRelayFile("spec/csrf-guard/proposal.md", "# 人改过的提案");
  fs.unlinkSync(path.join(process.env.ZCODE_PROJECT_DIR!, ".relay/spec/csrf-guard/design.md"));
  fs.unlinkSync(path.join(process.env.ZCODE_PROJECT_DIR!, ".relay/spec/csrf-guard/tasks.md"));
  const r2 = spec.newPlan("重建目标", "csrf-guard", true);
  assert.deepEqual(r2.kept, ["proposal.md"]);
  assert.deepEqual(r2.created, ["design.md", "tasks.md"]);
  assert.ok(readRelayFile("spec/csrf-guard/proposal.md").includes("# 人改过的提案"));
});

test("new_plan：非法名拒绝（显式传名才校验；中文目标缺省落时间戳名）", () => {
  const r = spec.newPlan("只有中文的目标"); // 缺省 slug 为空 → 时间戳名，合法
  assert.match(r.name, /^plan-\d{8}-\d{6}$/);
  assert.throws(() => spec.newPlan("x", "bad name!", true), /变更包名只能用/);
});

test("approve：状态机全流转 + 无人值守拒绝 + lint 拦门2", async () => {
  process.env.RELAY_HEADLESS = "1";
  await assert.rejects(() => spec.approve("proposal"), /必须人工/);
  delete process.env.RELAY_HEADLESS;

  await assert.rejects(() => spec.approve("bogus" as any), /approve proposal\|plan/);
  await assert.rejects(() => spec.approve("proposal"), /未找到任务账本/);

  spec.newPlan("门禁流转", "gate-flow");
  await assert.rejects(() => spec.approve("plan"), /门1（proposal）未批准/);
  const g1 = await spec.approve("proposal");
  assert.deepEqual(g1, { gate: "proposal", from: "clarify", to: "design" });
  await assert.rejects(() => spec.approve("proposal"), /无需重复/);

  // 首次 task add → design → plan（note_task_added）
  await plan.updatePlan((doc) => {
    plan.addTask(doc!, "唯一任务", null, "true");
    spec.noteTaskAdded(doc!);
  });
  assert.equal(plan.loadPlan()!.stage, "plan");

  // 门2 前账本非空 + lint 无 error → 过
  const g2 = await spec.approve("plan");
  assert.deepEqual(g2, { gate: "plan", from: "plan", to: "execute" });
  await assert.rejects(() => spec.approve("plan"), /无需重复/);
});

test("approve 门2：lint 有 error 拒绝", async () => {
  spec.newPlan("带环计划", "cyclic");
  await spec.approve("proposal");
  await plan.updatePlan((doc) => {
    plan.addTask(doc!, "环1", null, "true", ["T2"]);
    plan.addTask(doc!, "环2", null, "true", ["T1"]);
    spec.noteTaskAdded(doc!);
  });
  await assert.rejects(() => spec.approve("plan"), /lint 未过/);
});

test("note_tasks_settled：execute 全 done → wrap", async () => {
  spec.newPlan("结算流转", "settle");
  await spec.approve("proposal");
  await plan.updatePlan((doc) => {
    plan.addTask(doc!, "事", null, "true");
    spec.noteTaskAdded(doc!);
  });
  await spec.approve("plan");
  await plan.updatePlan((doc) => {
    doc!.tasks[0].status = "done";
    spec.noteTasksSettled(doc!);
  });
  assert.equal(plan.loadPlan()!.stage, "wrap");
  assert.equal(await spec.complete(), true);
  assert.equal(plan.loadPlan()!.stage, "done");
});

test("archive：未 done 拒绝；全 done 收纳计划/账本/宪法/交接", async () => {
  spec.newPlan("归档演练", "arch");
  await spec.approve("proposal");
  await plan.updatePlan((doc) => {
    plan.addTask(doc!, "事", null, "true");
    plan.addTask(doc!, "未完事", null, "true");
    spec.noteTaskAdded(doc!);
  });
  await spec.approve("plan");
  await plan.updatePlan((doc) => {
    doc!.tasks[0].status = "done";
  });
  assert.throws(() => spec.archive(), /不能归档：T2/);
  await plan.updatePlan((doc) => {
    doc!.tasks[1].status = "done";
    spec.noteTasksSettled(doc!);
  });
  writeRelayFile("journal/HANDOFF-001.md", "# HANDOFF-001\n");
  const { dest, copied } = spec.archive();
  assert.ok(fs.existsSync(path.join(dest, "plan.json")));
  assert.ok(copied.includes("plan.json"));
  assert.ok(copied.includes(".relay/journal/"));
  assert.ok(fs.existsSync(path.join(dest, "journal", "HANDOFF-001.md")));
});
