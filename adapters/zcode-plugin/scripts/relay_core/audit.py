# -*- coding: utf-8 -*-
"""audit —— 审计轮：独立会话质量门（只审不改）、打回结算与轮次上限。

设计铁律：判定只看确定性信号——`.relay/audit/<id>-N.md` 的首行 PASS/FAIL、
账本 `audit` 字段、出会话退出码；不信模型自述。审计会话是独立无头会话，
唯一产物是结论文件，绝不改代码/账本（提示词里写死）。

流程（由 runner._settle_task 驱动，也可 `relay.py audit <task>` 手动重审）：
  verify 通过 → start_round（rounds+1，status=pending）→ 起审计会话
  → read_conclusion 首行判定 → settle：
       PASS → 任务 done（audit.status=pass）
       FAIL → 任务回 todo，意见注入下轮开场简报（audit.notes）
       rounds > audit.max_rounds（缺省 2）→ blocked + .relay/ALERT.md
  审计会话崩溃/没产出结论文件 = 无有效结论 → 视为 FAIL（确定性，不猜）。
  done 结算尾巴：cleanup 命令确定性执行 → git status 裸文件报告（对比 deliver）。

开关：`.relay/config.json` 的 `audit.enabled`（缺省 false，保持既有行为）；
`audit.max_rounds` 覆盖轮次上限。坏值回退缺省，不让链条停摆。
"""

import json
import os
import subprocess
import sys
import time

from . import board, constitution, plan
from . import state as st

AUDIT_DIR = "audit"
MAX_AUDIT_ROUNDS = 2      # audit.rounds 超过此值 → blocked + ALERT
SESSION_TIMEOUT = 1800    # 审计会话缺省超时（runner 传入轮超时覆盖）
CLEANUP_TIMEOUT = 120     # cleanup 命令超时
GIT_TIMEOUT = 30


# --------------------------------------------------------------------------- #
# 配置（.relay/config.json 的 audit 段；缺省/损坏按内置值）                      #
# --------------------------------------------------------------------------- #

def _cfg():
    path = os.path.join(st.relay_dir(), "config.json")
    try:
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return {}
    audit = cfg.get("audit") if isinstance(cfg, dict) else None
    return audit if isinstance(audit, dict) else {}


def enabled():
    """审计质量门开关，缺省关闭（不改变既有 runner 行为；T10 文档说明）。"""
    value = _cfg().get("enabled")
    if isinstance(value, str):
        return value.strip().lower() in ("1", "true", "yes", "on")
    return value is True


def max_rounds():
    try:
        n = int(_cfg().get("max_rounds", MAX_AUDIT_ROUNDS))
    except (TypeError, ValueError):
        return MAX_AUDIT_ROUNDS
    return n if n >= 1 else MAX_AUDIT_ROUNDS


def audit_dir():
    return os.path.join(st.relay_dir(), AUDIT_DIR)


def doc_path(task_id, round_no):
    return os.path.join(audit_dir(), f"{task_id}-{round_no}.md")


# --------------------------------------------------------------------------- #
# 审计提示词：验收标准 + 宪法清单 + 交付清单 + git 裸文件                       #
# --------------------------------------------------------------------------- #

def _checklist(constitution_text):
    """宪法正文 → 编号条目清单（也接受已拆好的列表）。"""
    if isinstance(constitution_text, (list, tuple)):
        return [str(x).strip() for x in constitution_text if str(x).strip()]
    lines = []
    for line in (constitution_text or "").splitlines():
        s = line.strip()
        if s and s[0].isdigit() and "." in s[:4]:
            lines.append(s)
    return lines


def _porcelain_path(line):
    """git status --porcelain 行 → 路径（处理改名与带引号路径）。"""
    raw = line[3:].strip() if len(line) > 3 else line.strip()
    if " -> " in raw:
        raw = raw.split(" -> ", 1)[1]
    if len(raw) >= 2 and raw[0] == raw[-1] == '"':
        raw = raw[1:-1]
    return raw


def _covered(path, deliver):
    norm = os.path.normpath(path).replace("\\", "/").rstrip("/")
    for entry in deliver or []:
        d = os.path.normpath(str(entry)).replace("\\", "/").rstrip("/")
        if d and (norm == d or norm.startswith(d + "/")):
            return True
    return False


def git_dirty(root=None):
    """工作区脏文件（porcelain 行），剔除 .relay/ 内部账本与产物。"""
    root = root or st.project_root()
    try:
        r = subprocess.run(["git", "status", "--porcelain"], cwd=root,
                           capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        return []
    if r.returncode != 0:
        return []
    rows = []
    for line in r.stdout.splitlines():
        if not line.strip():
            continue
        path = _porcelain_path(line)
        if path == ".relay" or path.startswith(".relay/"):
            continue
        rows.append(line.rstrip())
    return rows


def bare_files(dirty, deliver):
    """脏文件里不在任何 deliver 登记路径下的行（= 裸文件，未完成信号）。"""
    return [line for line in dirty if not _covered(_porcelain_path(line), deliver)]


def build_prompt(task, constitution_text=None, git_dirty_rows=None, round_no=1):
    """审计会话提示词：验收标准 + 宪法清单 + deliver 清单 + 裸文件 + 结论格式。"""
    if constitution_text is None:
        constitution_text = constitution.load()
    checklist = _checklist(constitution_text)
    v = task.get("verify") or {}
    if v.get("type") == "shell" and v.get("cmd"):
        verify_desc = f"真实执行（可复跑）：`{v['cmd']}`"
    else:
        verify_desc = "手动验收：对照交付物逐项检查"
    deliver = [str(p) for p in (task.get("deliver") or [])]
    bare = bare_files(git_dirty_rows or [], deliver)
    audit = task.get("audit") or {}
    prev_notes = (audit.get("notes") or "").strip()
    out_path = f".relay/audit/{task['id']}-{round_no}.md"

    lines = [
        "# 独立审计轮（只审不改）",
        "",
        "你是独立审计会话：对照验收标准与项目宪法审查本次任务产物，产出一份结论文件。",
        "纪律：只读审查；不要修改任何代码/账本，不要运行 task done/verify/claim，"
        "不要继续实施任务；结论文件是唯一产物。",
        "",
        f"## 任务\n{task['id']} {task.get('title', '')}"
        f"（里程碑 {task.get('milestone') or '-'}，第 {round_no} 轮审计）",
        "",
        "## 验收标准",
        f"- {verify_desc}",
        "",
        "## 交付物（deliver 登记路径）",
    ]
    lines += [f"- `{p}`" for p in deliver] or ["- （未登记 deliver：以裸文件清单与验收标准为准）"]
    lines += ["", "## 项目宪法清单（逐条对照）"]
    lines += [f"- {c}" for c in checklist] or ["- （宪法缺失：按验收标准与交付物审查）"]
    lines += ["", "## git 裸文件（工作区有但不在 deliver 登记路径）"]
    lines += [f"- {line}" for line in bare] or ["- （无）"]
    if prev_notes:
        lines += ["", "## 上轮审计意见（本轮须确认是否已整改）", prev_notes]
    lines += [
        "",
        "## 结论文件（必须落盘）",
        f"把结论写到 `{out_path}`：",
        "- 第 1 行只能是 `PASS` 或 `FAIL`（其他任何内容都按 FAIL 处理）；",
        "- 第 2 行起逐条列出意见：FAIL 必须给出可执行的整改项（文件:行号或命令），"
        "PASS 列出核对过的条目；",
        "- 判定标准：验收标准是否被真实满足、宪法条目是否逐条守住、"
        "裸文件是否属于交付物；任何一条不满足即 FAIL。",
    ]
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# 结论解析与账本回写                                                            #
# --------------------------------------------------------------------------- #

def _clean_first_line(line):
    return line.strip().lstrip("#*>- \t").strip().upper()


def parse_conclusion(text):
    """结论文件 → (PASS|FAIL|None, 意见文本)。

    只认首个非空行：PASS 开头 = 通过；FAIL 开头 = 打回；其余 = 无有效结论。
    意见 = 首行之后的内容（保留原文，供下轮简报注入）。
    """
    lines = (text or "").splitlines()
    for i, line in enumerate(lines):
        if not line.strip():
            continue
        head = _clean_first_line(line)
        if head.startswith("PASS"):
            return "pass", "\n".join(lines[i + 1:]).strip()
        if head.startswith("FAIL"):
            return "fail", "\n".join(lines[i + 1:]).strip()
        return None, ""
    return None, ""


def read_conclusion(task_id, round_no):
    """读结论文件 → (verdict|None, notes, path)；文件缺失/不可读记无有效结论。"""
    path = doc_path(task_id, round_no)
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return None, "", path
    verdict, notes = parse_conclusion(text)
    return verdict, notes, path


def start_round(task_id):
    """锁内开一轮审计：rounds+1、status=pending；返回轮次（任务不存在返回 None）。"""

    def fn(doc):
        if not doc:
            return None
        t = plan.find_task(doc, task_id)
        if not t:
            return None
        a = t.setdefault("audit", {"status": "none", "notes": "", "rounds": 0})
        a["rounds"] = int(a.get("rounds", 0) or 0) + 1
        a["status"] = "pending"
        t["updated"] = st.now_iso()
        return a["rounds"]

    return plan.update_plan(fn)


def _append_alert(task, notes):
    """审计轮次超限的告警：ALERT.md 存在即人工介入信号（追加，不覆盖他源告警）。"""
    path = os.path.join(st.relay_dir(), "ALERT.md")
    ok = "，".join(notes.splitlines()[-3:]) if notes else "（审计未给意见）"
    block = (
        f"\n## 审计轮次超限：{task['id']} {task.get('title', '')}\n"
        f"- 时间：{st.now_iso()}\n"
        f"- 审计 {int((task.get('audit') or {}).get('rounds', 0))} 轮未通过，任务已 blocked。\n"
        f"- 最近意见：{ok}\n"
        f"- 处置：人工审查整改后运行 `relay.py task todo {task['id']}` 重开，"
        f"再 `relay.py audit {task['id']}` 手动重审。\n"
    )
    try:
        existing = ""
        try:
            with open(path, encoding="utf-8") as f:
                existing = f.read()
        except OSError:
            existing = "# ALERT：无人值守链需要人工介入\n"
        st.atomic_write(path, existing.rstrip("\n") + "\n" + block)
        return path
    except OSError:
        return None


def apply(task, verdict, notes=""):
    """把审计结论回写任务（就地修改，调用方负责持锁保存）。

    PASS → status=pass + 任务 done；FAIL → status=fail + 任务回 todo，
    notes 注入下轮简报；rounds > max_rounds() → blocked + ALERT。
    返回任务新状态（done/todo/blocked）。
    """
    a = task.setdefault("audit", {"status": "none", "notes": "", "rounds": 0})
    task["claimed_by"] = None
    task["claimed_at"] = None
    task["updated"] = st.now_iso()
    if verdict == "pass":
        a["status"] = "pass"
        if notes:
            a["notes"] = notes
        task["status"] = "done"
        return "done"
    a["status"] = "fail"
    a["notes"] = (notes or "").strip()
    if int(a.get("rounds", 0) or 0) > max_rounds():
        task["status"] = "blocked"
        _append_alert(task, a["notes"])
        return "blocked"
    task["status"] = "todo"
    return "todo"


def settle(task, doc=None):
    """读 `.relay/audit/<id>-N.md` 首行判定并回写 task；返回 pass|fail。

    `doc` 参数保留设计签名（账本对象），结算按 task 内 audit.rounds 定位结论文件。
    """
    del doc  # 结论只看文件与 task 字段
    rounds = int((task.get("audit") or {}).get("rounds", 0) or 0)
    verdict, notes, _ = read_conclusion(task["id"], rounds)
    if verdict is None:
        verdict = "fail"
        notes = notes or f"审计结论缺失（{doc_path(task['id'], rounds)}），视为未放行"
    apply(task, verdict, notes)
    return verdict


# --------------------------------------------------------------------------- #
# 会话启动（独立无头会话）与 CLI 手动重审                                        #
# --------------------------------------------------------------------------- #

def run_session(prompt, tpl, agent=None, timeout=None):
    """起独立审计无头会话并等它结束；返回 exit 记录（同 runner：超时为 "timeout"）。

    提示词经环境变量注入（``runner.render_agent_cmd``），不拼进命令行：
    宪法条目/上轮意见里的 ``$``、反引号、引号不会被 shell 展开或命令替换。
    """
    from . import runner  # 延迟导入：runner 反向依赖本模块，避免模块环

    cmd, extra_env = runner.render_agent_cmd(tpl, prompt, st.project_root())
    env = dict(os.environ)
    env.update(extra_env)
    env["RELAY_NO_AUTO"] = "1"    # 排程权归 runner
    env["RELAY_HEADLESS"] = "1"   # 无头能力降级
    print(f"[chain] 审计轮启动（宿主 {agent or '自定义'}，输出 "
          f"{os.path.join(st.relay_dir(), AUDIT_DIR)}/）")
    proc = subprocess.Popen(cmd, shell=True, cwd=st.project_root(), env=env,
                            start_new_session=(os.name == "posix"))
    exit_rec, _ = runner._wait_proc(proc, timeout or SESSION_TIMEOUT)
    return exit_rec


def cmd_audit(argv, ctx=None):
    """手动重审：relay.py audit <task>（忽略 audit.enabled，人工显式要求即执行）。"""
    from . import runner  # 延迟导入（模板解析在 runner）

    if not argv:
        sys.exit("用法：audit <T#>（手动起独立审计会话重审指定任务）")
    key = argv[0]
    doc = plan.load_plan()
    if not doc:
        sys.exit(f"未找到 {plan.plan_json_path()}：先 task add 建立任务账本。")
    task = plan.find_task(doc, key)
    if not task:
        sys.exit(f"没有匹配的任务：{key}")
    if task.get("status") == "blocked":
        sys.exit(f"{task['id']} 处于 blocked：先整改并 task todo {task['id']}，再手动 audit。")
    if task.get("status") == "doing" and task.get("claimed_by"):
        print(f"[audit] {task['id']} 正被「{task['claimed_by']}」持有——审计照跑，结论以文件为准")

    tpl, agent = runner._template({"agent": None}, ctx)
    round_no = start_round(task["id"])
    if round_no is None:
        sys.exit(f"{task['id']} 审计轮启动失败：任务已不在账本。")
    os.makedirs(audit_dir(), exist_ok=True)
    task = plan.find_task(plan.load_plan() or {}, task["id"]) or task
    prompt = build_prompt(task, constitution.load(), git_dirty(), round_no)
    started = time.time()
    exit_rec = run_session(prompt, tpl, agent)
    verdict, notes, path = read_conclusion(task["id"], round_no)
    if verdict is None:
        verdict = "fail"
        notes = (notes + "\n" if notes else "") + \
            f"审计会话未产出有效结论（exit={exit_rec}），视为未放行"

    def fn(doc2):
        if not doc2:
            return None
        t2 = plan.find_task(doc2, task["id"])
        if not t2:
            return None
        t2["attempts"] = int(t2.get("attempts", 0)) + 1
        status = apply(t2, verdict, notes)
        if status == "done":
            from . import spec
            spec.note_tasks_settled(doc2)
        return status

    status = plan.update_plan(fn)
    board.refresh()
    rel = os.path.relpath(path, st.project_root())
    print(f"[audit] {task['id']} 第 {round_no} 轮审计：{verdict.upper()} → {status}"
          f"（{round_no} 轮，{round(time.time() - started, 1):g}s，exit={exit_rec}）\n"
          f"  结论：{rel}")
    if status == "todo":
        print("  打回意见已写入 audit.notes，下轮开场简报自动带上。")
    elif status == "blocked":
        print("  审计轮次超限：已写 .relay/ALERT.md，人工介入后 task todo 重开。")
    if status == "done":
        done_tail(task)
    return 0 if verdict == "pass" else 1


# --------------------------------------------------------------------------- #
# done 结算尾巴：cleanup + 裸文件报告                                            #
# --------------------------------------------------------------------------- #

def done_tail(task, root=None):
    """done 结算尾巴（确定性脚本）：执行 cleanup → git 裸文件报告。

    返回 (cleanup 退出码|None, 裸文件行列表)。cleanup 失败只告警不翻状态
    （验收与审计都已放行，清理失败记日志待人工确认）。
    """
    root = root or st.project_root()
    cmd = (task.get("cleanup") or "").strip()
    rc = None
    if cmd:
        try:
            r = subprocess.run(cmd, shell=True, cwd=root, capture_output=True,
                               text=True, timeout=CLEANUP_TIMEOUT)
            rc = r.returncode
            if rc != 0:
                tail = ((r.stderr or "") + (r.stdout or "")).strip()[-200:]
                print(f"[chain] cleanup 失败（exit {rc}）：{cmd}\n  {tail}")
        except (OSError, subprocess.TimeoutExpired) as e:
            rc = -1
            print(f"[chain] cleanup 执行异常：{cmd}（{e}）")
    dirty = git_dirty(root)
    bare = bare_files(dirty, task.get("deliver") or [])
    if bare:
        print(f"[chain] done 尾检：{task['id']} 有 {len(bare)} 个裸文件（不在 deliver），"
              "人工确认归属：")
        for line in bare[:10]:
            print(f"  {line}")
    else:
        print(f"[chain] done 尾检：{task['id']} cleanup={'已执行' if cmd else '无'}，无裸文件")
    return rc, bare
