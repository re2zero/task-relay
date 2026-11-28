// spec —— 变更包（proposal/design/tasks）与门禁状态机。
//
// 阶段机（真相在 plan.json 的 stage/gates）：
//     clarify --approve proposal--> design --首次 task add--> plan
//             --approve plan(lint 无 error)--> execute
//             --任务全 done--> wrap --complete--> done
//
// 门禁铁律：门1/门2 只能人工放行——无人值守会话（RELAY_HEADLESS=1 或
// RELAY_NO_AUTO=1）一律拒绝 approve；门2 前必须跑规划期 lint 且无 error。
// 变更包目录布局：`.relay/spec/<plan-name>/{proposal,design,tasks}.md`；模板
// 只在缺失时写入，绝不覆盖人已经改过的内容。

import fs from "node:fs";
import path from "node:path";
import * as constitution from "./constitution.js";
import * as plan from "./plan.js";
import * as st from "./state.js";

export const STAGES = ["clarify", "design", "plan", "execute", "wrap", "done"] as const;
export const GATES = ["proposal", "plan"] as const;
export type Gate = (typeof GATES)[number];

export const CLARIFY_QUESTIONS = [
  "目标用户与使用场景是什么？",
  "必须达成的验收条件是什么（尽量给可执行命令）？",
  "硬约束：技术栈/兼容性/性能/安全/权限？",
  "与现有功能或其他计划有何冲突、依赖与迁移要求？",
  "失败与回滚策略是什么？哪些明确不做（Out of scope）？",
];

export class SpecError extends Error {}

export const PROPOSAL_TEMPLATE = `# 变更提案：{goal}

> 阶段：clarify（门1 审核材料）。答完「澄清问题与答复」后由负责人
> \`/relay approve proposal\` 过门1；未过门1 不进入设计/实施。

## 目标
{goal}

## 背景与现状
<!-- 为什么现在做；相关代码/文档/提交指针 -->

## 范围（In scope）
-

## 不做（Out of scope）
-

## 澄清问题与答复
<!-- 逐条答复，不允许留空；答不了就是范围没定清楚 -->
1. 目标用户与使用场景？
2.
3.

## 验收概览
<!-- 用可执行命令描述；门2 的 tasks.md 展开成逐任务验收 -->

## 风险与未决
-
`;

export const DESIGN_TEMPLATE = `# 技术设计：{goal}

> 阶段：design（门1 通过后）。设计定稿、任务账本建好并通过 lint 后，
> 由负责人 \`/relay approve plan\` 过门2；过门2 前禁止无人值守实施。

## 架构总览
<!-- 组件/数据流；必要时 ASCII 图 -->

## 数据与接口
<!-- schema、协议、外部依赖 -->

## 模块拆解
<!-- 文件级改动清单；标注归属任务 -->

## 状态机与错误处理
<!-- 关键流程与失败分支 -->

## 测试矩阵
<!-- 单测/集成/E2E；验收命令 -->

## 实施波次（依赖/并行）
<!-- 哪些任务可并行，哪些必须串行 -->

## 已知限制
<!-- 如实记录，不粉饰 -->
`;

export const TASKS_TEMPLATE = `# 任务清单：{goal}

> 真相源 \`.relay/plan.json\`；本文件是门2 审查视图。
> 验收命令必须真实执行；全测试绿才叫 done。

## 门2 审查点

1. 任务切分与依赖是否合理（波次见 design.md）
2. 验收命令是否足够硬（每卡都有可执行命令）
3. 预算（轮数/重试）是否合适

## 任务表

| ID | 任务 | 依赖 | 验收（真实执行） |
|----|------|------|------------------|

## 并行波次

-
`;

function slug(text: string | null | undefined): string {
  const s = (text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.slice(0, 40);
}

function nowName(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `plan-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

function syncPlanMd(goal: string, nextAction: string): void {
  // 把目标与下一步写进 PLAN.md 散文段（模板占位符才替换）
  const lines = plan.planLines();
  if (!lines.length) return;
  const span = plan.sectionSpan(lines, "目标与范围");
  if (span) {
    for (let i = span[0] + 1; i < span[1]; i++) {
      if (lines[i].trim().startsWith("<")) {
        lines[i] = goal.trim();
        break;
      }
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().startsWith("- 下一步精确动作：")) {
      lines[i] = `- 下一步精确动作：${nextAction}`;
      break;
    }
  }
  plan.writePlan(lines);
}

export interface NewPlanResult {
  goal: string;
  name: string;
  spec: string;
  stage: string;
  gates: Record<string, string>;
  created: string[];
  kept: string[];
  constitution: string;
  constitution_created: boolean;
}

export function newPlan(goalRaw: string, nameRaw?: string | null, force = false): NewPlanResult {
  // 建立变更包 + 规划期账本（stage=clarify，双门 pending）
  const goal = (goalRaw || "").trim();
  if (!goal) throw new SpecError('用法：new "<目标>" [--name <变更包名>] [--force]');
  const state = st.loadState();
  let doc = plan.loadPlan();
  if (
    doc !== null &&
    !force &&
    (doc.tasks || (doc.stage !== undefined && doc.stage !== null && doc.stage !== "done"))
  ) {
    throw new SpecError(
      "已有进行中的任务账本：要弃用当前计划请 new --force 重建" +
        "（旧账本/变更包请先自行归档）",
    );
  }
  if (doc === null || force) {
    doc = plan.newPlanDoc(state.project || path.basename(st.projectRoot()));
  } else {
    plan.migrateDoc(doc);
  }

  const name = (nameRaw || slug(goal) || nowName()).trim();
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new SpecError("变更包名只能用字母/数字/._-（中文目标请用 --name 指定）：" + name);
  }
  const specRel = `.relay/spec/${name}/`;
  doc.stage = "clarify";
  doc.gates = { proposal: "pending", plan: "pending" };
  doc.spec = specRel;
  doc.constitution = ".relay/CONSTITUTION.md";
  plan.savePlan(doc);

  const root = path.join(st.relayDir(), "spec", name);
  fs.mkdirSync(root, { recursive: true });
  const created: string[] = [];
  const kept: string[] = [];
  const templates: [string, string][] = [
    ["proposal.md", PROPOSAL_TEMPLATE],
    ["design.md", DESIGN_TEMPLATE],
    ["tasks.md", TASKS_TEMPLATE],
  ];
  for (const [fname, tpl] of templates) {
    const target = path.join(root, fname);
    if (fs.existsSync(target)) {
      kept.push(fname);
    } else {
      st.atomicWrite(target, tpl.replaceAll("{goal}", goal));
      created.push(fname);
    }
  }

  const [cpath, cnew] = constitution.ensure(state.project);
  const nextAction = "答完 proposal.md 的澄清问题，然后由负责人 /relay approve proposal 过门1";
  syncPlanMd(goal, nextAction);
  return {
    goal,
    name,
    spec: specRel,
    stage: doc.stage,
    gates: { ...(doc.gates as Record<string, string>) },
    created,
    kept,
    constitution: cpath,
    constitution_created: cnew,
  };
}

export interface GateResult {
  gate: Gate;
  from: string;
  to: string;
}

export async function approve(gate: Gate | string): Promise<GateResult> {
  // 人工放行门1（proposal）或门2（plan）；非法流转抛 SpecError
  if (gate !== "proposal" && gate !== "plan") {
    throw new SpecError("用法：approve proposal|plan");
  }
  if (process.env.RELAY_HEADLESS === "1" || process.env.RELAY_NO_AUTO === "1") {
    throw new SpecError(
      "门禁放行必须人工：无人值守会话内禁止 approve" +
        "（RELAY_HEADLESS/RELAY_NO_AUTO 已置位）",
    );
  }

  return plan.updatePlan((doc) => {
    if (doc === null) throw new SpecError('未找到任务账本：先 /relay new "<目标>"');
    let gates = doc.gates;
    if (!gates || typeof gates !== "object") {
      gates = {};
      doc.gates = gates;
    }
    const stage = doc.stage || "execute";

    if (gate === "proposal") {
      if (gates.proposal === "approved") {
        throw new SpecError("门1（proposal）已批准，无需重复");
      }
      if (stage !== "clarify") {
        throw new SpecError(`当前阶段 ${stage}：门1 只能在 clarify 阶段批准`);
      }
      gates.proposal = "approved";
      doc.stage = "design";
      return { gate, from: stage, to: "design" };
    }

    if (gates.proposal !== "approved") {
      throw new SpecError("门1（proposal）未批准，不能过门2");
    }
    if (gates.plan === "approved") {
      throw new SpecError("门2（plan）已批准，无需重复");
    }
    if (stage !== "design" && stage !== "plan") {
      throw new SpecError(`当前阶段 ${stage}：门2 只能在 design/plan 阶段批准`);
    }
    if (!(doc.tasks || []).length) {
      throw new SpecError("任务账本为空：先用 task add 建立计划");
    }
    const errors = plan.lintPlan(doc).filter((i) => i.level === "error");
    if (errors.length) {
      const detail = errors
        .slice(0, 5)
        .map((i) => `${i.task}：${i.message}`)
        .join("；");
      throw new SpecError(`计划 lint 未过，禁止过门2：${detail}`);
    }
    gates.plan = "approved";
    doc.stage = "execute";
    return { gate, from: stage, to: "execute" };
  });
}

export function noteTaskAdded(doc: plan.Doc): void {
  // 首次建任务 = 方案已定稿进入 plan 阶段（门1 已过才允许前移）
  if (doc.stage === "design" && (doc.gates || {}).proposal === "approved") {
    doc.stage = "plan";
  }
}

export function noteTasksSettled(doc: plan.Doc): void {
  // execute 阶段任务全 done → wrap（收尾/归档）
  const tasks = doc.tasks || [];
  if (doc.stage === "execute" && tasks.length && tasks.every((t: any) => t.status === "done")) {
    doc.stage = "wrap";
  }
}

export async function complete(): Promise<boolean> {
  // 计划收尾：stage → done（配合 relay.js complete 的 state.status=done）
  return plan.updatePlan((doc) => {
    if (doc === null) return false;
    doc.stage = "done";
    return true;
  });
}

export function archive(): { dest: string; copied: string[] } {
  // 全任务 done 后归档：archive/<date>-<plan>/ 收纳计划、账本、变更包与交接
  const doc = plan.loadPlan();
  if (doc === null) throw new SpecError("未找到任务账本，无法归档");
  const pending = (doc.tasks || [])
    .filter((t: any) => t.status !== "done")
    .map((t: any) => t.id);
  if (pending.length) {
    throw new SpecError("还有未完成任务，不能归档：" + pending.join("、"));
  }
  const name = path.basename(((doc.spec as string) || "").replace(/\/+$/, "")) || "plan";
  const d = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const date = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const base = path.join(st.relayDir(), "archive", `${date}-${name}`);
  let dest = base;
  let n = 2;
  while (fs.existsSync(dest)) {
    dest = `${base}-${n}`;
    n += 1;
  }
  fs.mkdirSync(dest, { recursive: true });
  const copied: string[] = [];
  for (const rel of ["PLAN.md", "plan.json", "CONSTITUTION.md", "findings.md"]) {
    const src = path.join(st.relayDir(), rel);
    if (fs.existsSync(src)) {
      fs.copyFileSync(src, path.join(dest, rel));
      copied.push(rel);
    }
  }
  const specRel = ((doc.spec as string) || "").replace(/\/+$/, "");
  if (specRel) {
    const src = path.join(st.projectRoot(), specRel);
    if (fs.statSync(src, { throwIfNoEntry: false })?.isDirectory()) {
      fs.cpSync(src, path.join(dest, "spec"), { recursive: true });
      copied.push(specRel);
    }
  }
  const journal = path.join(st.relayDir(), "journal");
  if (fs.statSync(journal, { throwIfNoEntry: false })?.isDirectory()) {
    fs.cpSync(journal, path.join(dest, "journal"), { recursive: true });
    copied.push(".relay/journal/");
  }
  return { dest, copied };
}
