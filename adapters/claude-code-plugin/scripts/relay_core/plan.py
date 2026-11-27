# -*- coding: utf-8 -*-
"""plan —— 计划层：PLAN.md（人读视图 + 散文真相）与 plan.json（任务真相）。

PLAN.md 的散文段（目标/决策死路）人与模型自由维护；「里程碑/阶段拆解」两段
在任务账本存在时由 render_plan_md 渲染生成；plan.json 是任务的机器真相
（状态、依赖、验收、认领租约）。无 plan.json 的旧项目全部走 0.x 刮取路径，
行为不变（黄金样本锁定）。
"""

import json
import os
import re
import shutil
import subprocess
from datetime import datetime, timezone

from . import findings as fd
from . import state as st

PLAN_TEMPLATE = """# 项目计划：{name}

<!-- 本文件是接力的「计划层」真相源：里程碑完成就勾选，决策与死路只追加不删改。
     全部完成或终止时：在文件顶部另起一行写入「退出标记」——HTML 注释内写 RELAY:EXIT
     （格式见仓库 README / /relay complete 的指引），无人值守链式会话据此停止。 -->

## 目标与范围
<一句话目标；明确不做什么（Out of scope）>

## 里程碑
- [ ] M1 <名称> —— 验收：<可检验的条件>
- [ ] M2 <名称> —— 验收：<可检验的条件>
- [ ] M3 <名称> —— 验收：<可检验的条件>

## 当前焦点
- 当前里程碑：M1
- 下一步精确动作：<文件/命令/行号级别，新会话拿起来就能做>

## 阶段拆解（当前里程碑内，可选）

<!-- 里程碑内部的细粒度步骤；完成就勾选，别攒到会话末尾。
     每个阶段收尾把发现/错误写进 .relay/findings.md：relay.py note "…"
     阶段维护命令：relay.py phase add|done|list -->

- [ ] P1 <本里程碑第一步，一句话可验收>

## 决策与死路（追加式）
- {date} 初始化计划。

## 接力索引
- 会话账本：`.relay/state.json`
- 交接文档：`.relay/journal/HANDOFF-*.md`（以最新为准）
- 约定：`.relay/` 建议纳入版本库（团队接力）；个人项目可自行 gitignore。
"""


# --------------------------------------------------------------------------- #
# PLAN.md 刮取（0.x 路径；无任务账本时的日常路径与 migrate 的一次性路径）        #
# --------------------------------------------------------------------------- #

def plan_lines():
    try:
        with open(os.path.join(st.relay_dir(), "PLAN.md"), encoding="utf-8") as f:
            return f.read().splitlines()
    except OSError:
        return []


def write_plan(lines):
    st.atomic_write(os.path.join(st.relay_dir(), "PLAN.md"),
                    "\n".join(lines).rstrip("\n") + "\n")


def section_span(lines, title_keyword):
    """返回 (start, end)：`## ` 标题含 keyword 的段落行区间（end 不含）。"""
    start = None
    for i, line in enumerate(lines):
        if line.startswith("## ") and title_keyword in line:
            start = i
            break
    if start is None:
        return None
    end = len(lines)
    for j in range(start + 1, len(lines)):
        if lines[j].startswith("## "):
            end = j
            break
    return start, end


def open_phases(limit=5):
    """当前里程碑内未完成的阶段条目（跳过模板占位）。"""
    lines = plan_lines()
    span = section_span(lines, "阶段拆解")
    if not span:
        return []
    start, end = span
    items = [
        line.strip()[6:].strip()
        for line in lines[start:end]
        if line.strip().startswith("- [ ]")
    ]
    return [item for item in items if "<" not in item][:limit]


def plan_focus_items():
    picks = {}
    for line in plan_lines():
        s = line.strip()
        if s.startswith("- 当前里程碑") or s.startswith("- 下一步精确动作"):
            k, _, v = s[2:].partition("：")
            picks[k.strip()] = v.strip()
    return picks


def plan_focus_hint():
    """从 PLAN.md 抽取当前焦点两行，给 Stop 提示用；抽取不到就空串。"""
    picks = [
        (line[2:] if line.startswith("- ") else line)
        for line in (s.strip() for s in plan_lines())
        if (line.startswith("- 当前里程碑") or line.startswith("- 下一步精确动作"))
        and "<" not in line
    ]
    return ("（" + "；".join(picks) + "）") if picks else ""


def clip(text, limit=100):
    text = " ".join(text.split())
    return text if len(text) <= limit else text[: limit - 1] + "…"


def plan_digest(state, max_findings=3):
    """轻量重锚文本：里程碑 + 未完成任务（或阶段）+ 下一步 + 最近发现，~300 字。"""
    parts = [
        f"【接力锚点】{state.get('project')} · 里程碑 {state.get('current_milestone')}"
    ]
    nxt = plan_focus_items().get("下一步精确动作", "")
    if nxt and "<" not in nxt:
        parts.append(f"下一步：{clip(nxt)}")
    doc = load_plan()
    if doc and (doc.get("tasks") or doc.get("milestones")):
        open_tasks = [t for t in doc.get("tasks", [])
                      if t.get("status") in ("todo", "doing")][:3]
        if open_tasks:
            parts.append("未完成任务：" + "；".join(
                clip(f"{t['id']} {t['title']}", 40) for t in open_tasks))
        tail = '落盘：relay.py task done <T#> / note "…"'
    else:
        phases = open_phases(3)
        if phases:
            parts.append("未完成阶段：" + "；".join(clip(p, 40) for p in phases))
        tail = '落盘：relay.py note "…" / phase done <名称>'
    recent = fd.findings_lines()[-max_findings:]
    if recent:
        parts.append("最近发现：" + "；".join(clip(fd.finding_body(l), 60) for l in recent))
    parts.append(tail)
    return "\n".join(parts)


# --------------------------------------------------------------------------- #
# 任务账本 .relay/plan.json（机器真相；PLAN.md 两段为渲染视图）                  #
# --------------------------------------------------------------------------- #

PLAN_JSON = "plan.json"
MAX_VERIFY_TIMEOUT = 600
MAX_AUTO_RETRIES = 2  # failed 任务的自动重试上限，超过靠人介入

SCHEMA_VERSION = 2
DEFAULT_CONSTITUTION = ".relay/CONSTITUTION.md"
DEFAULT_BUDGET = {"max_rounds": 40, "max_restarts": 3}

# 规划期 lint 阈值（只告警，不阻塞；粒度检查用启发式，宁松勿吵）
LINT_TITLE_MAX = 80
LINT_DELIVER_MAX = 8
LINT_TASKS_PER_MILESTONE_MAX = 15


def plan_json_path():
    return os.path.join(st.relay_dir(), PLAN_JSON)


def migrate_doc(doc):
    """v1 → v2 就地补默认字段（幂等，只补缺失不覆盖已有值）。

    旧账本没有 stage/gates：视为主持人已放行（execute + 双 approved），
    行为不回退；显式写了 pending 的新账本保持 pending（门禁归 T2）。
    """
    if not isinstance(doc, dict):
        return doc
    try:
        version = int(doc.get("version") or 1)
    except (TypeError, ValueError):
        version = 1
    if version < SCHEMA_VERSION:
        doc["version"] = SCHEMA_VERSION
    if not doc.get("stage"):
        doc["stage"] = "execute"
    gates = doc.get("gates")
    if not isinstance(gates, dict):
        gates = {}
        doc["gates"] = gates
    gates.setdefault("proposal", "approved")
    gates.setdefault("plan", "approved")
    doc.setdefault("constitution", DEFAULT_CONSTITUTION)
    doc.setdefault("spec", "")
    budget = doc.get("budget")
    if not isinstance(budget, dict):
        budget = {}
        doc["budget"] = budget
    for k, v in DEFAULT_BUDGET.items():
        budget.setdefault(k, v)
    for t in doc.get("tasks", []) or []:
        t.setdefault("deliver", [])
        t.setdefault("cleanup", f"rm -rf .relay/work/{t.get('id', '?')}/")
        audit = t.get("audit")
        if not isinstance(audit, dict):
            audit = {}
            t["audit"] = audit
        audit.setdefault("status", "none")
        audit.setdefault("notes", "")
        audit.setdefault("rounds", 0)
        t.setdefault("crash_count", 0)
    return doc


def load_plan():
    try:
        with open(plan_json_path(), encoding="utf-8") as f:
            return migrate_doc(json.load(f))
    except (OSError, ValueError):
        return None


def save_plan(doc):
    migrate_doc(doc)
    doc["updated"] = st.now_iso()
    st.atomic_write(plan_json_path(),
                    json.dumps(doc, ensure_ascii=False, indent=2) + "\n")


def update_plan(fn):
    """锁内执行 load → fn(doc) → save（doc 非 None 时），返回 fn 结果。

    所有对 plan.json 的读改写都必须走这里；裸 load+save 在多会话/多 lane
    并发下会互相覆盖（丢更新）或撞唯一 tmp（FileNotFoundError）。
    """
    with st.plan_lock():
        doc = load_plan()
        result = fn(doc)
        if doc is not None:
            save_plan(doc)
        return result


def new_plan_doc(project):
    return {
        "version": SCHEMA_VERSION,
        "project": project,
        "created": st.now_iso(),
        "updated": st.now_iso(),
        # 直接建账本（task add / migrate）视为已过双门；/relay new 的 gated
        # 流程会显式写 stage/gates（T2）。spec 留空由规划流程登记。
        "stage": "execute",
        "gates": {"proposal": "approved", "plan": "approved"},
        "constitution": DEFAULT_CONSTITUTION,
        "spec": "",
        "budget": dict(DEFAULT_BUDGET),
        "milestones": [],
        "tasks": [],
    }


def find_task(doc, key):
    """按 id 精确或唯一前缀匹配任务。"""
    key = (key or "").strip().lower()
    if not key:
        return None
    for t in doc.get("tasks", []):
        if t["id"].lower() == key:
            return t
    hits = [t for t in doc.get("tasks", []) if t["id"].lower().startswith(key)]
    return hits[0] if len(hits) == 1 else None


def dedupe(seq):
    """保序去重（大小写不敏感）：--depends 多写/重复写都只记一次。"""
    out, seen = [], set()
    for x in seq or []:
        key = (x or "").strip().lower()
        if key and key not in seen:
            seen.add(key)
            out.append(x.strip())
    return out


def add_task(doc, title, milestone=None, verify=None, depends=None,
             deliver=None, cleanup=None):
    nums = [int(m.group(1)) for t in doc.get("tasks", [])
            for m in [re.match(r"T(\d+)$", t["id"])] if m]
    task_id = f"T{max(nums, default=0) + 1}"
    task = {
        "id": task_id,
        "title": title,
        "milestone": milestone,
        "status": "todo",
        "depends": dedupe(depends),
        "verify": ({"type": "shell", "cmd": verify} if verify
                   else {"type": "manual", "cmd": None}),
        "deliver": dedupe(deliver),
        "cleanup": (cleanup if cleanup is not None
                    else f"rm -rf .relay/work/{task_id}/"),
        "audit": {"status": "none", "notes": "", "rounds": 0},
        "crash_count": 0,
        "attempts": 0,
        "claimed_by": None,
        "claimed_at": None,
        "result": None,
        "created": st.now_iso(),
        "updated": st.now_iso(),
    }
    doc.setdefault("tasks", []).append(task)
    return task


def milestone_of(doc, mid):
    for m in doc.get("milestones", []):
        if m.get("id") == mid:
            return m
    return None


def ensure_milestone(doc, mid, title=""):
    m = milestone_of(doc, mid)
    if not m:
        m = {"id": mid, "title": title, "acceptance": "", "status": "active"}
        doc.setdefault("milestones", []).append(m)
    return m


def _lease_valid(task, lease_minutes):
    if not task.get("claimed_at"):
        return False
    try:
        started = datetime.fromisoformat(task["claimed_at"])
    except ValueError:
        return False
    age = (datetime.now(timezone.utc) - started).total_seconds()
    return 0 <= age < lease_minutes * 60


def release_stale_claims(doc, lease_minutes=60):
    """回收过期认领（会话崩溃/超时留下的 doing），返回释放的任务 id。"""
    freed = []
    for t in doc.get("tasks", []):
        if t.get("status") == "doing" and not _lease_valid(t, lease_minutes):
            t["status"] = "todo"
            t["claimed_by"] = None
            t["claimed_at"] = None
            freed.append(t["id"])
    return freed


def next_actionable(doc, lease_minutes=60):
    """依赖解析出下一个可执行任务：todo / 过期租约的 doing / 未超限的 failed。"""
    done_ids = {t["id"] for t in doc.get("tasks", []) if t.get("status") == "done"}
    for t in doc.get("tasks", []):
        s = t.get("status")
        if s == "doing" and _lease_valid(t, lease_minutes):
            continue  # 别人手里有新鲜租约
        retryable_fail = s == "failed" and int(t.get("attempts", 0)) < MAX_AUTO_RETRIES
        if s not in ("todo", "doing") and not retryable_fail:
            continue
        deps = t.get("depends") or []
        if any(d not in done_ids for d in deps):
            continue
        return t
    return None


def claim_task(task, holder):
    task["status"] = "doing"
    task["claimed_by"] = holder
    task["claimed_at"] = st.now_iso()
    task["updated"] = st.now_iso()


def try_claim(task_key, holder, lease_minutes=60, force=False):
    """CAS 认领：仅在锁内检查并落账，多会话/多 lane 并发认领同一任务只有一个成功。

    返回 (ok, info)：成功 info=任务标题；失败 info=当前持有人（force 可抢占新鲜租约）。
    """
    def fn(doc):
        if doc is None:
            return False, "（未找到 plan.json 任务账本）"
        t = find_task(doc, task_key)
        if not t:
            return False, f"（没有匹配的任务：{task_key}）"
        if (not force and t.get("status") == "doing"
                and t.get("claimed_by") and t["claimed_by"] != holder
                and _lease_valid(t, lease_minutes)):
            return False, t["claimed_by"]
        claim_task(t, holder)
        return True, t["title"]
    return update_plan(fn)


def _verify_command(cmd):
    """验收命令的 subprocess 参数：优先 bash -o pipefail。

    验收命令常写 `… | tail -n`；/bin/sh（dash）取管道末段退出码，上游测试失败
    会被 tail 的 0 吞成「通过」。bash pipefail 让真实失败传播；无 bash 时退回
    shell=True（保持旧行为，仅牺牲该保护）。
    """
    if os.name == "posix" and shutil.which("bash"):
        return ["bash", "-o", "pipefail", "-c", cmd], {}
    return cmd, {"shell": True}


def run_verify(task, cwd, timeout=MAX_VERIFY_TIMEOUT):
    """执行 shell 验收命令；返回 (passed, detail)，manual 验收返回 (None, 'manual')。"""
    v = task.get("verify") or {}
    if v.get("type") != "shell" or not v.get("cmd"):
        return None, "manual"
    argv, kwargs = _verify_command(v["cmd"])
    try:
        r = subprocess.run(argv, cwd=cwd, capture_output=True,
                           text=True, timeout=timeout, **kwargs)
    except subprocess.TimeoutExpired:
        task["result"] = {"exit": "timeout", "tail": f"验收超时（>{timeout}s）"}
        return False, task["result"]["tail"]
    except OSError as e:
        task["result"] = {"exit": "error", "tail": str(e)}
        return False, str(e)
    tail = ((r.stdout or "") + (r.stderr or ""))[-400:]
    task["result"] = {"exit": r.returncode, "tail": tail}
    return r.returncode == 0, tail


def render_plan_md(doc, state=None):
    """把「里程碑/阶段拆解」两段渲染回 PLAN.md（其余段落不动）。"""
    path = os.path.join(st.relay_dir(), "PLAN.md")
    if not os.path.exists(path):
        return
    with open(path, encoding="utf-8") as f:
        lines = f.read().splitlines()
    changed = False
    cur = (state or {}).get("current_milestone")
    if doc.get("milestones"):
        gen = ["## 里程碑", ""]
        for m in doc["milestones"]:
            mark = "x" if m.get("status") == "done" else " "
            line = f"- [{mark}] {m['id']} {m.get('title', '')}".rstrip()
            if m.get("acceptance"):
                line += f" —— 验收：{m['acceptance']}"
            gen.append(line)
        span = section_span(lines, "里程碑")
        if span:
            lines[span[0]:span[1]] = gen
            changed = True
    tasks = [t for t in doc.get("tasks", [])
             if not cur or t.get("milestone") in (None, cur)]
    if tasks:
        gen = [
            "## 阶段拆解（当前里程碑内，可选）",
            "",
            '<!-- 由 relay.py task/phase 命令生成，真相源 .relay/plan.json；'
            '发现记 findings：relay.py note "…" -->',
            "",
        ]
        marks = {"doing": "（进行中）", "blocked": "（受阻）", "failed": "（失败）"}
        for t in tasks:
            mark = "x" if t["status"] == "done" else " "
            gen.append(f"- [{mark}] {t['id']} {t['title']}{marks.get(t['status'], '')}")
        gen.append("")
        span = section_span(lines, "阶段拆解")
        if span:
            lines[span[0]:span[1]] = gen
            changed = True
    if changed:
        write_plan(lines)


def scrape_plan_md():
    """从 PLAN.md 刮取里程碑与阶段条目（migrate 的一次性路径）。"""
    lines = plan_lines()
    milestones = []
    span = section_span(lines, "里程碑")
    if span:
        for line in lines[span[0] + 1: span[1]]:
            m = re.match(
                r"^- \[( |x)\]\s*(M\d+)\s*(.*?)(?:\s*——\s*验收：?\s*(.*))?$",
                line.strip(),
            )
            if m:
                milestones.append({
                    "id": m.group(2),
                    "title": m.group(3).strip(),
                    "acceptance": (m.group(4) or "").strip(),
                    "status": "done" if m.group(1) == "x" else "todo",
                })
    cur = (plan_focus_items().get("当前里程碑") or "").strip() or None
    tasks = []
    span = section_span(lines, "阶段拆解")
    if span:
        for line in lines[span[0] + 1: span[1]]:
            m = re.match(r"^- \[( |x)\]\s*(.+)$", line.strip())
            if not m:
                continue
            title = m.group(2).strip()
            if "<" in title:
                continue  # 模板占位
            tasks.append({"title": title, "done": m.group(1) == "x"})
    return milestones, tasks, cur


# --------------------------------------------------------------------------- #
# 规划期 lint：在无人值守实施前把结构性问题挡在门外                              #
# --------------------------------------------------------------------------- #

def _normpath(p):
    p = (p or "").strip().replace("\\", "/")
    if not p:
        return ""
    p = os.path.normpath(p).replace("\\", "/")
    return "" if p == "." else p.rstrip("/")


def _paths_intersect(a, b):
    """a/b 相同或互为祖先目录（按路径边界，不把 src/a 与 src/ab 判成冲突）。"""
    if not a or not b:
        return False
    return a == b or a.startswith(b + "/") or b.startswith(a + "/")


def _dependency_cycles(by_id):
    """DFS 找依赖环；返回 [[task_id, ...], ...]（每个环按节点集合去重）。"""
    color = {k: 0 for k in by_id}  # 0=未访问 1=栈中 2=完成
    stack, found, seen = [], [], set()

    def visit(key):
        color[key] = 1
        stack.append(key)
        for dep in by_id[key].get("depends") or []:
            dk = (dep or "").strip().lower()
            if dk not in by_id or color.get(dk) == 2:
                continue
            if color.get(dk) == 1:
                cycle = stack[stack.index(dk):]
                sig = tuple(sorted(cycle))
                if sig not in seen:
                    seen.add(sig)
                    found.append([by_id[k].get("id") for k in cycle])
            else:
                visit(dk)
        stack.pop()
        color[key] = 2

    for k in list(by_id):
        if color[k] == 0:
            visit(k)
    return found


def lint_plan(doc):
    """规划期静态检查，返回 issue 列表：

    {"level": "error|warn", "code": str, "task": str, "message": str}

    error 会阻塞（task lint 退出非零）：ID 重复/未知依赖/自依赖/依赖环。
    warn 只提示：无 shell 验收、交付路径交集、粒度可疑。
    """
    issues = []

    def add(level, code, task, message):
        issues.append({"level": level, "code": code,
                       "task": task or "-", "message": message})

    tasks = list((doc or {}).get("tasks", []) or [])
    by_id = {}
    for t in tasks:
        key = (t.get("id") or "").strip().lower()
        if not key:
            add("error", "missing-id", t.get("title"), "任务缺少 ID")
            continue
        if key in by_id:
            add("error", "duplicate-id", t.get("id"),
                f"任务 ID 重复：{t.get('id')}")
            continue
        by_id[key] = t

    for t in tasks:
        tid = (t.get("id") or "").strip()
        deps = [(d or "").strip() for d in (t.get("depends") or [])]
        if len({d.lower() for d in deps}) != len(deps):
            add("warn", "duplicate-depend", tid, "depends 含重复项（已忽略重复）")
        for d in deps:
            dk = d.lower()
            if dk == tid.lower():
                add("error", "self-depend", tid, f"任务依赖自身：{d}")
            elif dk not in by_id:
                add("error", "unknown-depend", tid, f"依赖的任务不存在：{d}")

    for cycle in _dependency_cycles(by_id):
        add("error", "dep-cycle", "、".join(cycle),
            "依赖环：" + " → ".join(cycle + [cycle[0]]))

    deliver_map = {
        t.get("id"): [_normpath(p) for p in (t.get("deliver") or []) if _normpath(p)]
        for t in tasks
    }
    for t in tasks:
        seen = set()
        for p in deliver_map.get(t.get("id"), []):
            if p in seen:
                add("warn", "duplicate-deliver", t.get("id"),
                    f"deliver 含重复路径：{p}")
            seen.add(p)
    ids = [t.get("id") for t in tasks]
    for i, left in enumerate(ids):
        for right in ids[i + 1:]:
            for x in deliver_map.get(left, []):
                for y in deliver_map.get(right, []):
                    if _paths_intersect(x, y):
                        add("warn", "deliver-overlap", f"{left}/{right}",
                            f"交付路径有交集：{x} ↔ {y}"
                            "（并行 lane 可能互相覆盖，建议用 depends 串行）")

    for t in tasks:
        v = t.get("verify") or {}
        if v.get("type") != "shell" or not (v.get("cmd") or "").strip():
            add("warn", "no-verify", t.get("id"),
                "无 shell 验收命令（规划期任务应有可执行验收）")
        title = (t.get("title") or "").strip()
        if len(title) > LINT_TITLE_MAX:
            add("warn", "granularity", t.get("id"),
                f"任务标题过长（{len(title)} 字），疑似粒度过粗，建议拆分")
        if len(deliver_map.get(t.get("id"), [])) > LINT_DELIVER_MAX:
            add("warn", "granularity", t.get("id"),
                f"交付物过多（{len(deliver_map[t.get('id')])} 项），建议拆分")

    per_milestone = {}
    for t in tasks:
        per_milestone.setdefault(t.get("milestone") or "-", []).append(t.get("id"))
    for ms, mids in per_milestone.items():
        if len(mids) > LINT_TASKS_PER_MILESTONE_MAX:
            add("warn", "granularity", ms,
                f"里程碑任务过多（{len(mids)} 个），考虑拆分里程碑或合并细项")

    return issues


def lint_has_errors(issues):
    return any(i.get("level") == "error" for i in issues)
