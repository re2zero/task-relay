# -*- coding: utf-8 -*-
"""spec —— 变更包（proposal/design/tasks）与门禁状态机。

阶段机（真相在 plan.json 的 stage/gates）：

    clarify --approve proposal--> design --首次 task add--> plan
            --approve plan(lint 无 error)--> execute
            --任务全 done--> wrap --complete--> done

门禁铁律：门1/门2 只能人工放行——无人值守会话（RELAY_HEADLESS=1 或
RELAY_NO_AUTO=1）一律拒绝 approve；门2 前必须跑规划期 lint 且无 error。
变更包目录布局：`.relay/spec/<plan-name>/{proposal,design,tasks}.md`；模板
只在缺失时写入，绝不覆盖人已经改过的内容。
"""

import os
import re
import shutil
from datetime import datetime

from . import constitution, plan
from . import state as st

STAGES = ("clarify", "design", "plan", "execute", "wrap", "done")
GATES = ("proposal", "plan")

CLARIFY_QUESTIONS = (
    "目标用户与使用场景是什么？",
    "必须达成的验收条件是什么（尽量给可执行命令）？",
    "硬约束：技术栈/兼容性/性能/安全/权限？",
    "与现有功能或其他计划有何冲突、依赖与迁移要求？",
    "失败与回滚策略是什么？哪些明确不做（Out of scope）？",
)


class SpecError(Exception):
    """门禁/变更包操作被拒绝（CLI 直接打印并退出非零）。"""


PROPOSAL_TEMPLATE = """# 变更提案：{goal}

> 阶段：clarify（门1 审核材料）。答完「澄清问题与答复」后由负责人
> `/relay approve proposal` 过门1；未过门1 不进入设计/实施。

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
"""

DESIGN_TEMPLATE = """# 技术设计：{goal}

> 阶段：design（门1 通过后）。设计定稿、任务账本建好并通过 lint 后，
> 由负责人 `/relay approve plan` 过门2；过门2 前禁止无人值守实施。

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
"""

TASKS_TEMPLATE = """# 任务清单：{goal}

> 真相源 `.relay/plan.json`；本文件是门2 审查视图。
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
"""


def _slug(text):
    s = re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")
    return s[:40]


def _now_name():
    return "plan-" + datetime.now().strftime("%Y%m%d-%H%M%S")


def _sync_plan_md(goal, next_action):
    """把目标与下一步写进 PLAN.md 散文段（模板占位符才替换）。"""
    lines = plan.plan_lines()
    if not lines:
        return
    span = plan.section_span(lines, "目标与范围")
    if span:
        for i in range(span[0] + 1, span[1]):
            s = lines[i].strip()
            if s.startswith("<"):
                lines[i] = goal.strip()
                break
    for i, line in enumerate(lines):
        s = line.strip()
        if s.startswith("- 下一步精确动作："):
            lines[i] = f"- 下一步精确动作：{next_action}"
            break
    plan.write_plan(lines)


def new_plan(goal, name=None, force=False):
    """建立变更包 + 规划期账本（stage=clarify，双门 pending）。"""
    goal = (goal or "").strip()
    if not goal:
        raise SpecError('用法：new "<目标>" [--name <变更包名>] [--force]')
    state = st.load_state()
    doc = plan.load_plan()
    if doc is not None and not force and (
            doc.get("tasks") or doc.get("stage") not in (None, "done")):
        raise SpecError("已有进行中的任务账本：要弃用当前计划请 new --force 重建"
                        "（旧账本/变更包请先自行归档）")
    if doc is None or force:
        doc = plan.new_plan_doc(
            state.get("project") or os.path.basename(st.project_root()))
    else:
        plan.migrate_doc(doc)

    name = (name or _slug(goal) or _now_name()).strip()
    if not re.match(r"^[A-Za-z0-9._-]+$", name):
        raise SpecError("变更包名只能用字母/数字/._-（中文目标请用 --name 指定）：" + name)
    spec_rel = f".relay/spec/{name}/"
    doc["stage"] = "clarify"
    doc["gates"] = {"proposal": "pending", "plan": "pending"}
    doc["spec"] = spec_rel
    doc["constitution"] = ".relay/CONSTITUTION.md"
    plan.save_plan(doc)

    root = os.path.join(st.relay_dir(), "spec", name)
    os.makedirs(root, exist_ok=True)
    created, kept = [], []
    for fname, tpl in (("proposal.md", PROPOSAL_TEMPLATE),
                       ("design.md", DESIGN_TEMPLATE),
                       ("tasks.md", TASKS_TEMPLATE)):
        target = os.path.join(root, fname)
        if os.path.exists(target):
            kept.append(fname)
        else:
            st.atomic_write(target, tpl.replace("{goal}", goal))
            created.append(fname)

    cpath, cnew = constitution.ensure(state.get("project"))
    next_action = "答完 proposal.md 的澄清问题，然后由负责人 /relay approve proposal 过门1"
    _sync_plan_md(goal, next_action)
    return {
        "goal": goal,
        "name": name,
        "spec": spec_rel,
        "stage": doc["stage"],
        "gates": dict(doc["gates"]),
        "created": created,
        "kept": kept,
        "constitution": cpath,
        "constitution_created": cnew,
    }


def approve(gate):
    """人工放行门1（proposal）或门2（plan）；非法流转抛 SpecError。"""
    if gate not in GATES:
        raise SpecError("用法：approve proposal|plan")
    if os.environ.get("RELAY_HEADLESS") == "1" or os.environ.get("RELAY_NO_AUTO") == "1":
        raise SpecError("门禁放行必须人工：无人值守会话内禁止 approve"
                        "（RELAY_HEADLESS/RELAY_NO_AUTO 已置位）")

    def fn(doc):
        if doc is None:
            raise SpecError('未找到任务账本：先 /relay new "<目标>"')
        gates = doc.get("gates")
        if not isinstance(gates, dict):
            gates = {}
            doc["gates"] = gates
        stage = doc.get("stage") or "execute"

        if gate == "proposal":
            if gates.get("proposal") == "approved":
                raise SpecError("门1（proposal）已批准，无需重复")
            if stage != "clarify":
                raise SpecError(f"当前阶段 {stage}：门1 只能在 clarify 阶段批准")
            gates["proposal"] = "approved"
            doc["stage"] = "design"
            return {"gate": gate, "from": stage, "to": "design"}

        if gates.get("proposal") != "approved":
            raise SpecError("门1（proposal）未批准，不能过门2")
        if gates.get("plan") == "approved":
            raise SpecError("门2（plan）已批准，无需重复")
        if stage not in ("design", "plan"):
            raise SpecError(f"当前阶段 {stage}：门2 只能在 design/plan 阶段批准")
        if not doc.get("tasks"):
            raise SpecError("任务账本为空：先用 task add 建立计划")
        errors = [i for i in plan.lint_plan(doc) if i.get("level") == "error"]
        if errors:
            detail = "；".join(f"{i['task']}：{i['message']}" for i in errors[:5])
            raise SpecError(f"计划 lint 未过，禁止过门2：{detail}")
        gates["plan"] = "approved"
        doc["stage"] = "execute"
        return {"gate": gate, "from": stage, "to": "execute"}

    return plan.update_plan(fn)


def note_task_added(doc):
    """首次建任务 = 方案已定稿进入 plan 阶段（门1 已过才允许前移）。"""
    if doc.get("stage") == "design" and (doc.get("gates") or {}).get("proposal") == "approved":
        doc["stage"] = "plan"


def note_tasks_settled(doc):
    """execute 阶段任务全 done → wrap（收尾/归档）。"""
    tasks = doc.get("tasks") or []
    if (doc.get("stage") == "execute" and tasks
            and all(t.get("status") == "done" for t in tasks)):
        doc["stage"] = "wrap"


def complete():
    """计划收尾：stage → done（配合 relay.py complete 的 state.status=done）。"""
    def fn(doc):
        if doc is None:
            return False
        doc["stage"] = "done"
        return True
    return plan.update_plan(fn)


def archive():
    """全任务 done 后归档：archive/<date>-<plan>/ 收纳计划、账本、变更包与交接。"""
    doc = plan.load_plan()
    if doc is None:
        raise SpecError("未找到任务账本，无法归档")
    pending = [t.get("id") for t in doc.get("tasks") or []
               if t.get("status") != "done"]
    if pending:
        raise SpecError("还有未完成任务，不能归档：" + "、".join(pending))
    name = os.path.basename((doc.get("spec") or "").rstrip("/")) or "plan"
    base = os.path.join(st.relay_dir(), "archive",
                        f"{datetime.now().strftime('%Y-%m-%d')}-{name}")
    dest, n = base, 2
    while os.path.exists(dest):
        dest = f"{base}-{n}"
        n += 1
    os.makedirs(dest, exist_ok=True)
    copied = []
    for rel in ("PLAN.md", "plan.json", "CONSTITUTION.md", "findings.md"):
        src = os.path.join(st.relay_dir(), rel)
        if os.path.exists(src):
            shutil.copy2(src, os.path.join(dest, rel))
            copied.append(rel)
    spec_rel = (doc.get("spec") or "").rstrip("/")
    if spec_rel:
        src = os.path.join(st.project_root(), spec_rel)
        if os.path.isdir(src):
            shutil.copytree(src, os.path.join(dest, "spec"))
            copied.append(spec_rel)
    journal = os.path.join(st.relay_dir(), "journal")
    if os.path.isdir(journal):
        shutil.copytree(journal, os.path.join(dest, "journal"))
        copied.append(".relay/journal/")
    return {"dest": dest, "copied": copied}
