// audit —— 审计轮：开关/结论解析/回写/超限 ALERT/prompt 构成/裸文件。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as audit from "../src/relay_core/audit.js";
import * as constitution from "../src/relay_core/constitution.js";
import * as plan from "../src/relay_core/plan.js";
import * as st from "../src/relay_core/state.js";
import { setupProject, writeRelayFile, readRelayFile, cleanupEnv } from "./helpers.js";

beforeEach(() => {
  setupProject({ project: "审计演练" });
  constitution.ensure("审计演练");
});

function seedTask(over: Record<string, unknown> = {}): plan.Task {
  const doc = plan.newPlanDoc("审计演练");
  const t = plan.addTask(doc, "被审任务", "M1", "true", [], ["src/feature.py"]);
  Object.assign(t, over);
  plan.savePlan(doc);
  return t;
}

test("开关：缺省关；字符串真值/坏值回退", () => {
  assert.equal(audit.enabled(), false);
  writeRelayFile("config.json", JSON.stringify({ audit: { enabled: "yes", max_rounds: 3 } }));
  assert.equal(audit.enabled(), true);
  assert.equal(audit.maxRounds(), 3);
  writeRelayFile("config.json", JSON.stringify({ audit: { max_rounds: 0 } }));
  assert.equal(audit.maxRounds(), 2); // 坏值回退
});

test("parseConclusion：PASS/FAIL/无结论/markdown 前缀", () => {
  assert.deepEqual(audit.parseConclusion("PASS\n核对了一二三"), ["pass", "核对了一二三"]);
  assert.deepEqual(audit.parseConclusion("FAIL\n1. 缺测试 src/x.py:1"), ["fail", "1. 缺测试 src/x.py:1"]);
  assert.deepEqual(audit.parseConclusion("# PASS\nok"), ["pass", "ok"]); // markdown 头
  assert.deepEqual(audit.parseConclusion("looks fine"), [null, ""]);
  assert.deepEqual(audit.parseConclusion(""), [null, ""]);
  assert.deepEqual(audit.parseConclusion(null), [null, ""]);
});

test("startRound：轮次递增 + pending", async () => {
  seedTask();
  assert.equal(await audit.startRound("T1"), 1);
  assert.equal(await audit.startRound("T1"), 2);
  const doc = plan.loadPlan()!;
  assert.equal(doc.tasks[0].audit.rounds, 2);
  assert.equal(doc.tasks[0].audit.status, "pending");
  assert.equal(await audit.startRound("T99"), null);
});

test("apply：pass→done / fail→todo / 超限→blocked+ALERT", () => {
  const t = seedTask();
  t.audit.rounds = 1;
  assert.equal(audit.apply(t, "pass", "全核对"), "done");
  assert.equal(t.status, "done");
  assert.equal(t.audit.status, "pass");

  const t2 = seedTask();
  t2.audit.rounds = 1;
  assert.equal(audit.apply(t2, "fail", "补测试"), "todo");
  assert.equal(t2.status, "todo");
  assert.equal(t2.audit.notes, "补测试");
  assert.equal(t2.claimed_by, null);

  const t3 = seedTask();
  t3.audit.rounds = audit.maxRounds() + 1;
  assert.equal(audit.apply(t3, "fail", "第1条\n第2条\n第3条\n第4条"), "blocked");
  assert.equal(t3.status, "blocked");
  const alert = readRelayFile("ALERT.md");
  assert.ok(alert.includes("审计轮次超限：T1 被审任务"));
  assert.ok(alert.includes("第2条\n第3条\n第4条".split("\n").join("，"))); // 末 3 行
  assert.ok(alert.includes("relay.js task todo T1"));
});

test("settle：文件缺失 = FAIL（确定性，不猜）", () => {
  const t = seedTask();
  t.audit.rounds = 1;
  assert.equal(audit.settle(t), "fail");
  assert.equal(t.status, "todo");
  assert.ok(t.audit.notes.includes("审计结论缺失"));
});

test("settle：PASS 文件 → done；FAIL 文件 → todo", () => {
  const t = seedTask();
  t.audit.rounds = 1;
  writeRelayFile("audit/T1-1.md", "PASS\n- 验收命令复跑通过\n- 宪法条目逐条核对");
  assert.equal(audit.settle(t), "pass");
  assert.equal(t.status, "done");

  const t2 = seedTask();
  t2.audit.rounds = 1;
  writeRelayFile("audit/T1-1.md", "FAIL\n- 裸文件未归属");
  assert.equal(audit.settle(t2), "fail");
  assert.equal(t2.status, "todo");
});

test("buildPrompt：验收/交付/宪法/裸文件/结论格式齐备", () => {
  const t = seedTask();
  const rows = ["?? src/feature.py", "?? stray.bin"]; // gitDirty 已过滤 .relay
  const prompt = audit.buildPrompt(t, constitution.checklist(), rows, 1);
  assert.ok(prompt.includes("# 独立审计轮（只审不改）"));
  assert.ok(prompt.includes("真实执行（可复跑）：`true`"));
  assert.ok(prompt.includes("- `src/feature.py`"));
  assert.ok(prompt.includes("8. **不可逆操作禁令**"));
  assert.ok(prompt.includes("?? stray.bin")); // 裸文件
  assert.ok(prompt.includes(".relay/audit/T1-1.md"));
  assert.ok(prompt.includes("第 1 行只能是 `PASS` 或 `FAIL`"));
  // 手动验收措辞
  const t2 = seedTask({ verify: { type: "manual", cmd: null } });
  assert.ok(audit.buildPrompt(t2, [], [], 1).includes("手动验收：对照交付物逐项检查"));
});

test("bare_files：deliver 覆盖判定 + 改名行/引号路径", () => {
  const dirty = [
    " M src/feature.py",
    ' R  "old name.py" -> "src/new name.py"',
    "?? stray.bin",
  ];
  const bare = audit.bareFiles(dirty, ["src"]);
  assert.deepEqual(bare, ["?? stray.bin"]);
});

test("gitDirty：真实 git 仓库剔除 .relay", () => {
  const root = process.env.ZCODE_PROJECT_DIR!;
  spawnSync("git", ["init", "-q"], { cwd: root });
  fs.writeFileSync(path.join(root, "a.py"), "x\n");
  fs.writeFileSync(path.join(root, ".relay", "scratch.tmp"), "y\n");
  const rows = audit.gitDirty(root);
  assert.ok(rows.some((l) => l.includes("a.py")));
  assert.ok(!rows.some((l) => l.includes(".relay")));
});

test("doneTail：cleanup 执行 + 裸文件计数", () => {
  const t = seedTask();
  fs.mkdirSync(path.join(st.relayDir(), "work", "T1"), { recursive: true });
  t.cleanup = "rm -rf .relay/work/T1/";
  const [rc, bare] = audit.doneTail(t);
  assert.equal(rc, 0);
  assert.ok(!fs.existsSync(path.join(st.relayDir(), "work", "T1")));
  assert.ok(Array.isArray(bare));
});

test("runSession+readConclusion：mock 审计会话写 PASS 文件", async () => {
  fs.mkdirSync(audit.auditDir(), { recursive: true });
  await audit.startRound("T1");
  // mock 宿主模板：模拟审计会话把结论落盘（提示词经 env 注入，不经 shell 展开）
  const mockTpl = 'printf "PASS\\nmock\\n" > .relay/audit/T1-1.md';
  const exitRec = await audit.runSession("提示词（含 $ ` 引号）", mockTpl, "custom", 30);
  assert.equal(exitRec, 0);
  const [verdict, notes] = audit.readConclusion("T1", 1);
  assert.equal(verdict, "pass");
  assert.equal(notes, "mock");
  cleanupEnv();
});
