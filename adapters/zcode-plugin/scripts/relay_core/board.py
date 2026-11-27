# -*- coding: utf-8 -*-
"""board —— 看板：账本/状态/轮次/审计/告警的只读投影。

铁律：board.md 与 board.html 都由本模块渲染，模型永不直接编辑；
同一份数据双输出（md 给人读/贴评论，html 单文件内联 CSS 给浏览器）。
触发点全部在脚本侧：runner 结算后、gate/stage 变化后、watchdog 动作后。
渲染失败不阻断调用方（refresh 吞异常），但 `/relay board` 显式调用会如实报错。
"""

import html
import json
import os
import time
from datetime import datetime

from . import plan
from . import state as st

RUNS_LIMIT = 8


def _read_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _read_text(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except OSError:
        return ""


def _age(path):
    try:
        return max(0, int(time.time() - os.path.getmtime(path)))
    except OSError:
        return None


def _fmt_age(sec):
    if sec is None:
        return "-"
    if sec < 90:
        return f"{sec}s"
    if sec < 5400:
        return f"{sec // 60}m"
    return f"{sec // 3600}h"


def _runs(path, limit=RUNS_LIMIT):
    rows = []
    for line in _read_text(path).splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            rec = json.loads(line)
        except ValueError:
            continue
        if isinstance(rec, dict):
            rows.append(rec)
    return rows[-limit:]


def _audits(path):
    rows = []
    try:
        names = sorted(os.listdir(path))
    except OSError:
        return rows
    for name in names:
        if not name.endswith(".md"):
            continue
        first = _read_text(os.path.join(path, name)).splitlines()[:1]
        verdict = (first[0].strip() if first else "") or "-"
        if verdict.upper().startswith("PASS"):
            verdict = "PASS"
        elif verdict.upper().startswith("FAIL"):
            verdict = "FAIL"
        rows.append({"file": name, "verdict": verdict})
    return rows


def collect(relay_dir=None):
    d = relay_dir or st.relay_dir()
    has_plan = os.path.exists(os.path.join(d, "plan.json"))
    doc = _read_json(os.path.join(d, "plan.json"), {})
    if isinstance(doc, dict):
        plan.migrate_doc(doc)
    else:
        doc = {}
    state = _read_json(os.path.join(d, "state.json"), {})
    if not isinstance(state, dict):
        state = {}

    tasks = [t for t in doc.get("tasks") or [] if isinstance(t, dict)]
    done = sum(1 for t in tasks if t.get("status") == "done")
    current = state.get("current_milestone") or doc.get("milestone") or "-"
    alert = _read_text(os.path.join(d, "ALERT.md"))
    return {
        "project": state.get("project") or doc.get("project") or "-",
        "status": state.get("status") or "-",
        "stage": doc.get("stage") if has_plan else "-",
        "gates": doc.get("gates") or {},
        "current_milestone": current,
        "has_plan": has_plan,
        "tasks": tasks,
        "done": done,
        "total": len(tasks),
        "percent": int(done * 100 / len(tasks)) if tasks else 0,
        "sessions": (state.get("sessions") or [])[-3:],
        "runs": _runs(os.path.join(d, "runs.jsonl")),
        "audits": _audits(os.path.join(d, "audit")),
        "alert": alert.strip(),
        "heartbeat_age": _age(os.path.join(d, "heartbeat")),
        "updated": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }


def _cell(text):
    return str(text if text is not None else "-").replace("|", "\\|").replace("\n", " ")


def render_md(data):
    lines = [
        f"# 看板：{data['project']}",
        "",
        f"- 状态：{data['status']} · 阶段：{data['stage']}",
        f"- 当前里程碑：{data['current_milestone']}",
        f"- 任务进度：{data['done']}/{data['total']} done（{data['percent']}%）",
        f"- 门禁：proposal {data['gates'].get('proposal', '-')} · "
        f"plan {data['gates'].get('plan', '-')}",
        f"- 心跳：{_fmt_age(data['heartbeat_age'])} 前 · 渲染：{data['updated']}",
    ]
    if data["alert"]:
        lines += ["", "## ⚠ ALERT", "", "```", data["alert"], "```"]
    lines += ["", "## 任务", ""]
    if data["tasks"]:
        lines += ["| ID | 任务 | 状态 | 里程碑 | 认领 | 尝试 | 审计 |",
                  "|----|------|------|--------|------|------|------|"]
        for t in data["tasks"]:
            audit = t.get("audit") or {}
            lines.append(
                f"| {_cell(t.get('id'))} | {_cell(t.get('title'))} | "
                f"{_cell(t.get('status'))} | {_cell(t.get('milestone'))} | "
                f"{_cell(t.get('claimed_by'))} | {_cell(t.get('attempts', 0))} | "
                f"{_cell(audit.get('status', '-'))} |")
    else:
        lines.append("（尚无任务）")
    lines += ["", "## 最近轮次", ""]
    if data["runs"]:
        lines += ["| 轮 | 时间 | 任务 | 退出 | 耗时(s) |",
                  "|----|------|------|------|---------|"]
        for r in data["runs"]:
            lines.append(
                f"| {_cell(r.get('round'))} | {_cell(r.get('ts'))} | "
                f"{_cell(r.get('task'))} | {_cell(r.get('exit'))} | "
                f"{_cell(r.get('secs'))} |")
    else:
        lines.append("（尚无执行记录）")
    lines += ["", "## 审计结论", ""]
    if data["audits"]:
        lines += [f"- `{a['file']}`：{a['verdict']}" for a in data["audits"]]
    else:
        lines.append("（尚无审计轮）")
    lines += ["", "## 会话", ""]
    if data["sessions"]:
        for s in data["sessions"]:
            lines.append(f"- #{s.get('n')} `{_cell(s.get('session_id'))}` "
                         f"{s.get('status')} 交接 {_cell(s.get('handoff'))}")
    else:
        lines.append("（尚无会话登记）")
    lines.append("")
    return "\n".join(lines)


def render_html(data):
    e = html.escape

    def rows():
        out = []
        for t in data["tasks"]:
            audit = t.get("audit") or {}
            out.append(
                "<tr>"
                f"<td>{e(str(t.get('id', '-')))}</td>"
                f"<td>{e(str(t.get('title', '-')))}</td>"
                f"<td class='s-{e(str(t.get('status', '-')))}'>{e(str(t.get('status', '-')))}</td>"
                f"<td>{e(str(t.get('milestone') or '-'))}</td>"
                f"<td>{e(str(t.get('claimed_by') or '-'))}</td>"
                f"<td>{e(str(t.get('attempts', 0)))}</td>"
                f"<td>{e(str(audit.get('status', '-')))}</td>"
                "</tr>")
        return "\n".join(out)

    run_rows = "\n".join(
        "<tr>"
        f"<td>{e(str(r.get('round', '-')))}</td>"
        f"<td>{e(str(r.get('ts', '-')))}</td>"
        f"<td>{e(str(r.get('task') or '-'))}</td>"
        f"<td>{e(str(r.get('exit', '-')))}</td>"
        f"<td>{e(str(r.get('secs', '-')))}</td>"
        "</tr>" for r in data["runs"])
    audit_items = "".join(
        f"<li><code>{e(a['file'])}</code>：{e(a['verdict'])}</li>"
        for a in data["audits"]) or "<li>（尚无审计轮）</li>"
    session_items = "".join(
        f"<li>#{e(str(s.get('n', '-')))} <code>{e(str(s.get('session_id', '-')))}</code> "
        f"{e(str(s.get('status', '-')))} 交接 {e(str(s.get('handoff') or '-'))}</li>"
        for s in data["sessions"]) or "<li>（尚无会话登记）</li>"
    alert = (f"<div class='alert'><strong>⚠ ALERT</strong><pre>{e(data['alert'])}</pre></div>"
             if data["alert"] else "")
    return f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>看板 · {e(str(data['project']))}</title>
<style>
  :root {{ color-scheme: light dark; }}
  body {{ font: 14px/1.6 system-ui, -apple-system, "Noto Sans CJK SC", sans-serif;
         margin: 0 auto; max-width: 1080px; padding: 24px; }}
  h1 {{ font-size: 22px; margin: 0 0 12px; }}
  h2 {{ font-size: 15px; margin: 24px 0 8px; }}
  .meta {{ color: #666; display: grid; gap: 2px; }}
  .bar {{ background: #e5e7eb; border-radius: 4px; height: 10px; margin: 8px 0 4px; overflow: hidden; }}
  .bar > span {{ display: block; height: 100%; background: #2563eb; width: {data['percent']}%; }}
  table {{ border-collapse: collapse; width: 100%; }}
  th, td {{ border-bottom: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; vertical-align: top; }}
  th {{ background: #f8fafc; font-weight: 600; }}
  code {{ font-family: ui-monospace, monospace; }}
  .alert {{ border: 1px solid #dc2626; background: #fef2f2; color: #991b1b;
            border-radius: 6px; padding: 8px 12px; margin: 12px 0; }}
  .s-done {{ color: #15803d; }} .s-failed, .s-blocked {{ color: #b91c1c; }}
  .s-doing {{ color: #1d4ed8; }}
</style>
</head>
<body>
<h1>看板：{e(str(data['project']))}</h1>
<div class="meta">
  <div>状态：{e(str(data['status']))} · 阶段：{e(str(data['stage']))}</div>
  <div>当前里程碑：{e(str(data['current_milestone']))} · 门禁：proposal {e(str(data['gates'].get('proposal', '-')))} / plan {e(str(data['gates'].get('plan', '-')))}</div>
  <div>心跳：{e(_fmt_age(data['heartbeat_age']))} 前 · 渲染：{e(str(data['updated']))}</div>
</div>
<div class="bar"><span></span></div>
<div>{data['done']}/{data['total']} done（{data['percent']}%）</div>
{alert}
<h2>任务</h2>
<table>
<thead><tr><th>ID</th><th>任务</th><th>状态</th><th>里程碑</th><th>认领</th><th>尝试</th><th>审计</th></tr></thead>
<tbody>
{rows() or '<tr><td colspan="7">（尚无任务）</td></tr>'}
</tbody>
</table>
<h2>最近轮次</h2>
<table>
<thead><tr><th>轮</th><th>时间</th><th>任务</th><th>退出</th><th>耗时(s)</th></tr></thead>
<tbody>
{run_rows or '<tr><td colspan="5">（尚无执行记录）</td></tr>'}
</tbody>
</table>
<h2>审计结论</h2>
<ul>{audit_items}</ul>
<h2>会话</h2>
<ul>{session_items}</ul>
</body>
</html>
"""


def render(relay_dir=None):
    """渲染 board.md + board.html；返回 (md 路径, html 路径)。"""
    d = relay_dir or st.relay_dir()
    data = collect(d)
    md_path = os.path.join(d, "board.md")
    html_path = os.path.join(d, "board.html")
    st.atomic_write(md_path, render_md(data))
    st.atomic_write(html_path, render_html(data))
    return md_path, html_path


def refresh():
    """脚本侧触发用：永不抛异常（看板失败不得阻断结算/门禁）。"""
    try:
        return render()
    except Exception:  # noqa: BLE001 —— 投影层与主流程故障隔离
        return None
