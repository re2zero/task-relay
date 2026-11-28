# -*- coding: utf-8 -*-
"""board —— 看板：账本/状态/轮次/审计/告警的只读投影。

铁律：board.md 与 board.html 都由本模块渲染，模型永不直接编辑；
同一份数据双输出（md 给人读/贴评论，html 单文件内联 CSS 给浏览器）。
触发点全部在脚本侧：runner 结算后、gate/stage 变化后、watchdog 动作后。
渲染失败不阻断调用方（refresh 吞异常），但 `/relay board` 显式调用会如实报错。
"""

import json
import os
import time
from datetime import datetime

from . import plan
from . import state as st

RUNS_LIMIT = 8
STAGES = ["clarify", "design", "plan", "execute", "wrap", "done"]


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
    counts = {}
    for t in tasks:
        counts[t.get("status", "-")] = counts.get(t.get("status", "-"), 0) + 1
    current = state.get("current_milestone") or doc.get("milestone") or "-"
    alert = _read_text(os.path.join(d, "ALERT.md"))
    restarts = _read_text(os.path.join(d, "watchdog.log")).count("已拉起")
    return {
        "project": state.get("project") or doc.get("project") or "-",
        "status": state.get("status") or "-",
        "stage": doc.get("stage") if has_plan else "-",
        "stages": STAGES,
        "gates": doc.get("gates") or {},
        "current_milestone": current,
        "has_plan": has_plan,
        "budget": doc.get("budget") or {},
        "watchdog_restarts": restarts,
        "tasks": tasks,
        "done": done,
        "total": len(tasks),
        "percent": int(done * 100 / len(tasks)) if tasks else 0,
        "status_counts": counts,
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
    """v3.1 看板：侧栏项目导航 + 停止服务按钮 + 主题三态（系统/深/浅）。

    file:// 双击 = 静态快照（仅当前项目）；Hub 访问 = 活刷新 + 多项目切换 + 受控停机。
    """
    payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>relay 看板</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #f3f5f9; --side: #ffffff; --card: #ffffff; --ink: #0f172a; --dim: #64748b;
    --line: #e2e8f0; --accent: #2563eb; --ok: #16a34a; --bad: #dc2626;
    --warn: #d97706; --chip: #eef2f7; --hover: #f1f5fb;
  }
  html[data-theme="dark"] {
    color-scheme: dark;
    --bg: #0b111e; --side: #0e1526; --card: #131c30; --ink: #e3e9f3; --dim: #8090a8;
    --line: #1f2b44; --accent: #4d80f4; --ok: #34d399; --bad: #f87171;
    --warn: #fbbf24; --chip: #1a2540; --hover: #17213a;
  }
  * { box-sizing: border-box; }
  body { font: 14px/1.6 system-ui, -apple-system, "Noto Sans CJK SC", sans-serif;
         margin: 0; background: var(--bg); color: var(--ink); }
  /* 侧栏与主区是 #app 的子节点：flex 容器是 #app（shell() 注入），不是 body */
  #app { display: flex; min-height: 100vh; width: 100%; }
  #side { width: 218px; flex: 0 0 218px; background: var(--side); border-right: 1px solid var(--line);
          display: flex; flex-direction: column; position: sticky; top: 0; height: 100vh; }
  .brand { padding: 12px 12px 10px 16px; font-weight: 700; font-size: 15px;
           display: flex; align-items: center; gap: 8px; }
  .brand .logo { width: 22px; height: 22px; border-radius: 6px; background: var(--accent);
                 color: #fff; font-size: 13px; display: grid; place-items: center; }
  .brand .tt { margin-right: auto; }
  .icons { display: flex; align-items: center; gap: 2px; }
  .tbtn { width: 26px; height: 26px; border: 0; border-radius: 6px; background: none;
          color: var(--dim); cursor: pointer; font-size: 14px; display: grid;
          place-items: center; padding: 0; }
  .tbtn:hover { background: var(--hover); }
  .tbtn.active { background: color-mix(in srgb, var(--accent) 16%, transparent);
                 color: var(--accent); }
  .more { position: relative; }
  .menu { position: absolute; top: 30px; right: 0; min-width: 148px; background: var(--card);
          border: 1px solid var(--line); border-radius: 8px; padding: 4px; z-index: 30;
          box-shadow: 0 8px 24px rgba(0,0,0,.25); }
  .mi { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 6px;
        cursor: pointer; font-size: 13px; color: var(--ink); white-space: nowrap; }
  .mi:hover { background: var(--hover); }
  .mi.danger { color: var(--bad); }
  .mi.danger:hover { background: color-mix(in srgb, var(--bad) 10%, transparent); }
  .nav { flex: 1; overflow-y: auto; padding: 4px 10px 10px; }
  .nav .label { color: var(--dim); font-size: 11px; letter-spacing: .06em;
                padding: 10px 8px 4px; }
  .nitem { display: flex; align-items: center; gap: 8px; padding: 7px 10px; border-radius: 8px;
           cursor: pointer; color: var(--ink); font-size: 13.5px; margin: 1px 0; }
  .nitem:hover { background: var(--hover); }
  .nitem.active { background: color-mix(in srgb, var(--accent) 14%, transparent);
                  color: var(--accent); font-weight: 600; }
  .nitem .dot { width: 8px; height: 8px; border-radius: 50%; flex: 0 0 8px;
                background: var(--dim); }
  .nitem .dot.active { background: var(--ok); } .nitem .dot.alert { background: var(--bad);
                animation: pulse 1.2s infinite; }
  .nitem .mini { margin-left: auto; font-size: 11px; color: var(--dim);
                 font-variant-numeric: tabular-nums; }
  #main { flex: 1; min-width: 0; padding: 20px 26px 40px; }
  .top { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px 16px; }
  h1 { font-size: 21px; margin: 0; }
  .badge { display: inline-block; padding: 1px 10px; border-radius: 999px;
           background: var(--chip); color: var(--dim); font-size: 12px; }
  .badge.ok { color: var(--ok); } .badge.bad { color: var(--bad); }
  .stats { display: flex; align-items: center; gap: 12px; flex-wrap: wrap;
           font-size: 12.5px; color: var(--dim); }
  .stat { display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
  .sep { width: 1px; height: 14px; background: var(--line); }
  .stat b { font-weight: 600; }
  .g-ok { color: var(--ok); } .g-pend { color: var(--warn); } .g-no { opacity: .5; }
  .flag { color: var(--accent); }
  .hb { font-variant-numeric: tabular-nums; }
  .hb.live::before { content: "●"; color: var(--ok); margin-right: 4px; }
  .hb.stale::before { content: "●"; color: var(--bad); margin-right: 4px; }
  .hb.none::before { content: "○"; color: var(--dim); margin-right: 4px; }
  .stepper { display: flex; flex-wrap: wrap; gap: 6px; margin: 14px 0 4px; align-items: center; }
  .step { padding: 3px 12px; border-radius: 999px; background: var(--chip);
          color: var(--dim); font-size: 12.5px; }
  .step.past { color: var(--ok); }
  .step.now { background: var(--accent); color: #fff; font-weight: 600;
              box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 25%, transparent); }
  .prog { display: flex; align-items: center; gap: 12px; margin: 12px 0 4px; }
  .pct { font: 700 30px/1 ui-monospace, monospace; }
  .bar { flex: 1; height: 10px; background: var(--chip); border-radius: 999px; overflow: hidden; }
  .bar > span { display: block; height: 100%;
                background: linear-gradient(90deg, var(--accent), var(--ok)); }
  .bar.thin { height: 6px; flex: 0 1 220px; }
  .alert { border: 1px solid var(--bad); background: color-mix(in srgb, var(--bad) 8%, transparent);
           border-radius: 8px; padding: 10px 14px; margin: 12px 0; white-space: pre-wrap; }
  .kanban { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr));
            gap: 12px; margin-top: 14px; }
  .col { background: color-mix(in srgb, var(--card) 55%, transparent);
         border: 1px solid var(--line); border-radius: 10px; padding: 10px; }
  .col h3 { font-size: 12.5px; margin: 0 0 8px; color: var(--dim); letter-spacing: .04em;
            display: flex; justify-content: space-between; }
  .col .n { font-variant-numeric: tabular-nums; }
  .tcard { background: var(--card); border: 1px solid var(--line); border-left-width: 4px;
           border-radius: 8px; padding: 8px 10px; margin-bottom: 8px; cursor: pointer; }
  .tcard:hover { border-color: var(--accent); }
  .tcard .tid { font: 600 12px ui-monospace, monospace; color: var(--accent); }
  .tcard .ttl { font-weight: 600; margin: 2px 0 4px; font-size: 13px; }
  .tcard .meta { color: var(--dim); font-size: 11.5px; display: flex; gap: 8px; flex-wrap: wrap; }
  .st { display: inline-block; padding: 0 8px; border-radius: 999px; font-size: 11.5px;
        background: var(--chip); color: var(--dim); }
  .st-doing { background: color-mix(in srgb, var(--accent) 15%, transparent); color: var(--accent); }
  .st-doing::before { content: "● "; animation: pulse 1.2s infinite; }
  .st-done { background: color-mix(in srgb, var(--ok) 15%, transparent); color: var(--ok); }
  .st-failed, .st-blocked { background: color-mix(in srgb, var(--bad) 15%, transparent); color: var(--bad); }
  @keyframes pulse { 50% { opacity: .35; } }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 16px; }
  @media (max-width: 860px) { .grid2 { grid-template-columns: 1fr; } }
  .panel { background: var(--card); border: 1px solid var(--line); border-radius: 8px;
           padding: 12px 14px; }
  .panel h2 { font-size: 13px; margin: 0 0 8px; color: var(--dim); letter-spacing: .04em; }
  table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  td, th { border-bottom: 1px solid var(--line); padding: 4px 6px; text-align: left;
           white-space: nowrap; }
  .ex { font-weight: 600; } .ex.ok { color: var(--ok); } .ex.bad { color: var(--bad); }
  li { margin: 2px 0; } code { font-family: ui-monospace, monospace; font-size: 12px; }
  .foot { color: var(--dim); font-size: 12px; margin-top: 18px; }
  .pcards { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
            gap: 12px; margin-top: 14px; }
  .pcard { background: var(--card); border: 1px solid var(--line); border-radius: 10px;
           padding: 14px 16px; cursor: pointer; }
  .pcard:hover { border-color: var(--accent); }
  .pcard h3 { margin: 0 0 6px; font-size: 15px; }
  .pcard .row { display: flex; align-items: center; gap: 10px; margin-top: 6px;
                font-size: 12px; color: var(--dim); }
  .stopped { border: 1px solid var(--line); background: var(--card); border-radius: 10px;
             padding: 28px; text-align: center; margin-top: 40px; }
  .drawer { position: fixed; inset: 0 0 0 auto; width: min(430px, 92vw); background: var(--card);
            border-left: 1px solid var(--line); box-shadow: -8px 0 24px rgba(0,0,0,.18);
            padding: 18px 20px; overflow-y: auto; z-index: 20; }
  .drawer h2 { margin: 0 0 4px; font-size: 16px; }
  .drawer .kv { display: grid; grid-template-columns: 88px 1fr; gap: 4px 10px;
                font-size: 12.5px; margin-top: 12px; }
  .drawer .kv b { color: var(--dim); font-weight: 500; }
  .drawer code { word-break: break-all; }
  .drawer .close { float: right; cursor: pointer; color: var(--dim); font-size: 18px;
                   border: 0; background: none; }
  .mask { position: fixed; inset: 0; background: rgba(0,0,0,.35); z-index: 10; }
  @media (max-width: 760px) {
    #app { flex-direction: column; }
    #side { width: 100%; flex: none; height: auto; position: static;
            border-right: 0; border-bottom: 1px solid var(--line); }
    .nav { display: flex; flex-wrap: wrap; gap: 4px; padding: 6px 10px; }
    .nav .label { display: none; }
  }
</style>
</head>
<body>
<div id="app">加载中…</div>
<script id="board-data" type="application/json">__PAYLOAD__</script>
<script>
"use strict";
const STAGE_CN = {clarify:"澄清", design:"方案", plan:"计划", execute:"实施", wrap:"收尾", done:"完成"};
const COLS = [["todo","待办"],["doing","进行中"],["done","已完成"],["failed","失败"],["blocked","阻塞"]];
const THEME_KEY = "relay-theme";
const esc = s => String(s == null ? "-" : s).replace(/[&<>"']/g,
  c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const ageStr = s => s == null ? "-" : s < 90 ? s + "s" : s < 5400 ? (s/60|0) + "m" : (s/3600|0) + "h";
const INLINE = JSON.parse(document.getElementById("board-data").textContent);
let MODE = "standalone";     // standalone | hub
let VIEW = new URLSearchParams(location.search).get("p") || null;  // null = 总览
let DATA = INLINE, PROJECTS = [], base = Date.now(), STOPPED = false;

/* ---------- 主题：系统 / 深色 / 浅色 三态，localStorage 记忆 ---------- */
function applyTheme() {
  const t = localStorage.getItem(THEME_KEY) || "system";
  const eff = t === "system"
    ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : t;
  document.documentElement.dataset.theme = eff;
  return t;
}
function themeLabel() {
  return {system: "跟随系统", dark: "深色", light: "浅色"}[
    localStorage.getItem(THEME_KEY) || "system"];
}
applyTheme();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

/* ---------- 数据 ---------- */
async function probe() {
  try {
    const r = await fetch("hub.json", {cache: "no-store"});
    if (!r.ok) throw 0;
    MODE = "hub";
  } catch (e) { MODE = "standalone"; }
}
function projectDataUrl(name) {
  return "board.json" + (MODE === "hub" && name ? "?p=" + encodeURIComponent(name) : "");
}
async function fetchJSON(url) {
  const r = await fetch(url, {cache: "no-store"});
  return r.ok ? await r.json() : null;
}

/* ---------- 侧栏壳 ---------- */
function dotCls(p) {
  if (p && p.alert) return "dot alert";
  if (p && p.heartbeat_age != null && p.heartbeat_age <= 2700) return "dot active";
  return "dot";
}
function shell() {
  document.getElementById("app").innerHTML = `<aside id="side">
    <div class="brand">
      <span class="logo">R</span><span class="tt">看板</span>
      <span class="icons">
        <button class="tbtn" data-t="system" title="跟随系统" onclick="setTheme('system')">◐</button>
        <button class="tbtn" data-t="light" title="浅色" onclick="setTheme('light')">☀</button>
        <button class="tbtn" data-t="dark" title="深色" onclick="setTheme('dark')">☾</button>
        <span class="more">
          <button class="tbtn" title="更多" onclick="toggleMore(event)">⋯</button>
          <div class="menu" id="moreMenu" style="display:none">
            ${MODE === "hub" ? '<div class="mi danger" onclick="stopHub()">⏹ 停止看板服务</div>' : ""}
          </div>
        </span>
      </span>
    </div>
    <div class="nav" id="nav"></div>
  </aside><main id="main"></main>`;
  syncThemeIcons();
  renderNav();
}
function setTheme(t) {
  localStorage.setItem(THEME_KEY, t);
  applyTheme();
  syncThemeIcons();
}
function syncThemeIcons() {
  const cur = localStorage.getItem(THEME_KEY) || "system";
  document.querySelectorAll(".tbtn[data-t]").forEach(b =>
    b.classList.toggle("active", b.dataset.t === cur));
}
function toggleMore(ev) {
  ev.stopPropagation();
  const m = document.getElementById("moreMenu");
  if (m) m.style.display = m.style.display === "none" ? "block" : "none";
}
document.addEventListener("click", e => {
  const m = document.getElementById("moreMenu");
  if (m && m.style.display === "block" && !e.target.closest(".more")) {
    m.style.display = "none";
  }
});
function renderNav() {
  const nav = document.getElementById("nav");
  if (!nav) return;
  if (MODE === "hub") {
    const anyLive = PROJECTS.some(p => p.heartbeat_age != null && p.heartbeat_age <= 2700);
    nav.innerHTML =
      `<div class="nitem ${VIEW === null ? "active" : ""}" onclick="gotoView(null)">
         <span class="${PROJECTS.some(p => p.alert) ? "dot alert" : anyLive ? "dot active" : "dot"}"></span>总览</div>
       <div class="label">项目</div>` +
      PROJECTS.map(p =>
        `<div class="nitem ${VIEW === p.name ? "active" : ""}" onclick="gotoView('${esc(p.name)}')">
           <span class="${dotCls(p)}"></span>${esc(p.name)}
           <span class="mini">${esc(p.percent ?? 0)}%</span></div>`).join("");
  } else {
    nav.innerHTML =
      `<div class="nitem active"><span class="${dotCls(DATA)}"></span>${esc(DATA.project || "本项目")}</div>
       <div class="label">静态快照</div>
       <div class="nitem" style="color:var(--dim);cursor:default">file:// 直开；<code>board start</code> 开活看板</div>`;
  }
}
function gotoView(name) {
  VIEW = name;
  if (MODE === "hub") {
    history.replaceState(null, "", name ? "?p=" + encodeURIComponent(name) : location.pathname);
  }
  loop();
}
function renderStopped() {
  document.getElementById("main").innerHTML = `
    <div class="stopped"><h1 style="font-size:18px">看板服务已停止</h1>
    <p style="color:var(--dim)">这只是停掉了看板页面服务，任务与账本不受影响。</p>
    <p>重新开启：<code>python3 relay.py board start</code></p></div>`;
}
/* ---------- 总览视图 ---------- */
function renderOverview(projects) {
  const cards = projects.map(p => `
    <div class="pcard" onclick="gotoView('${esc(p.name)}')">
      <h3>${esc(p.name)}
        <span class="badge ${p.status === "done" ? "ok" : p.status === "active" ? "" : "bad"}">${esc(p.status)}</span>
        ${p.alert ? '<span class="badge bad">ALERT</span>' : ""}</h3>
      <div class="row"><span class="st st-${esc(p.stage)}">${STAGE_CN[p.stage] || esc(p.stage || "-")}</span>
        <div class="bar thin"><span style="width:${esc(p.percent ?? 0)}%"></span></div>
        <span>${esc(p.done ?? 0)}/${esc(p.total ?? 0)}</span></div>
      <div class="row"><span class="hb ${hbCls(p)}">心跳 ${ageStr(p.heartbeat_age)} 前</span>
        <span>${esc(p.percent ?? 0)}%</span></div>
    </div>`).join("") ||
    '<div class="panel">（未发现带 .relay 的项目——可用 board.scan_roots 配置扫描根）</div>';
  document.getElementById("main").innerHTML = `
  <div class="top"><h1>项目总览</h1>
    <span class="badge">发现 ${projects.length} 个项目</span>
    <span class="hb live">Hub 活刷新 5s</span></div>
  <div class="pcards">${cards}</div>
  <div class="foot">点击项目卡进入其看板 · 左侧栏随时切换 · 停止服务在左下角</div>`;
}
/* ---------- 项目视图 ---------- */
function hbCls(d) { return (d.heartbeat_age == null || d.heartbeat_age > 2700) ? "stale" : "live"; }
function stepper(d) {
  const idx = (d.stages || []).indexOf(d.stage || "-");
  return (d.stages || []).map((s, i) =>
    `<span class="step ${i < idx ? "past" : ""} ${s === d.stage ? "now" : ""}">${STAGE_CN[s] || esc(s)}</span>`
  ).join('<span style="color:var(--dim)">→</span>');
}
function cardHTML(t) {
  const a = t.audit || {};
  const st = esc(t.status);
  return `<div class="tcard" style="border-left-color:${
      t.status === "done" ? "var(--ok)" : t.status === "doing" ? "var(--accent)" :
      (t.status === "failed" || t.status === "blocked") ? "var(--bad)" : "var(--line)"}"
      onclick="drawer('${esc(t.id)}')">
    <span class="tid">${esc(t.id)}</span>
    <span class="st st-${st}">${st}</span>
    <div class="ttl">${esc(t.title)}</div>
    <div class="meta"><span>${esc(t.milestone || "-")}</span>
      <span>尝试 ${esc(t.attempts ?? 0)}</span>
      ${a.status && a.status !== "none" ? `<span>审计 ${esc(a.status)}</span>` : ""}
      ${Number(t.crash_count) ? `<span>崩溃 ${esc(t.crash_count)}</span>` : ""}
    </div></div>`;
}
function drawer(id) {
  const t = (DATA.tasks || []).find(x => x.id === id);
  if (!t) return;
  const a = t.audit || {};
  const v = t.verify || {};
  const mask = document.createElement("div");
  mask.className = "mask"; mask.onclick = () => { mask.remove(); dr.remove(); };
  const dr = document.createElement("div");
  dr.className = "drawer";
  dr.innerHTML = `
    <button class="close" onclick="this.parentElement.remove();document.querySelector('.mask').remove()">✕</button>
    <h2>${esc(t.id)} ${esc(t.title)}</h2>
    <span class="st st-${esc(t.status)}">${esc(t.status)}</span>
    <div class="kv">
      <b>里程碑</b><span>${esc(t.milestone || "-")}</span>
      <b>依赖</b><span>${esc((t.depends || []).join(", ") || "-")}</span>
      <b>验收</b><code>${esc(v.cmd || "手动验收")}</code>
      <b>交付路径</b><span>${esc((t.deliver || []).join(", ") || "-")}</span>
      <b>清理命令</b><code>${esc(t.cleanup || "-")}</code>
      <b>认领</b><span>${esc(t.claimed_by || "-")}（尝试 ${esc(t.attempts ?? 0)}，崩溃 ${esc(t.crash_count ?? 0)}）</span>
      <b>审计</b><span>${esc(a.status || "-")}${a.notes ? `：<br>${esc(a.notes)}` : ""}</span>
      <b>结果</b><span>${esc(t.result || "-")}</span>
      <b>更新</b><span>${esc(t.updated || "-")}</span>
    </div>`;
  document.body.append(mask); document.body.append(dr);
}
function renderBoard(d) {
  const gates = d.gates || {};
  const cnt = d.status_counts || {};
  // 门禁：✓=已放行(绿) ◷=待审(琥珀) –=未设(灰)
  const gate = (label, v) => {
    if (v === "approved") return `<b class="g-ok">✓</b>${label}`;
    if (v === "pending") return `<b class="g-pend">◷</b>${label}`;
    return `<b class="g-no">–</b>${label}`;
  };
  // 活跃状态计数：只显示非 done 的非零项（done 数由下方进度条表达）
  const CNT_COLOR = {doing: "var(--accent)", failed: "var(--bad)",
                     blocked: "var(--bad)", todo: "var(--dim)"};
  const active = ["doing", "failed", "blocked", "todo"]
    .filter(k => cnt[k]).map(k =>
      `<span class="stat" title="${esc(k)} 任务数"><span style="color:${CNT_COLOR[k]}">●</span>${esc(cnt[k])}</span>`).join("");
  const budget = d.budget || {};
  const budgetHTML = budget.max_rounds ? `
    <span class="badge">轮次预算 ${esc(budget.used_rounds ?? 0)}/${esc(budget.max_rounds)}</span>
    <div class="bar thin"><span style="width:${Math.min(100, (budget.used_rounds ?? 0) * 100 / budget.max_rounds)}%"></span></div>` : "";
  const kanban = COLS.map(([key, cn]) => {
    const list = (d.tasks || []).filter(t => t.status === key);
    return `<div class="col"><h3>${cn} · ${key}<span class="n">${list.length}</span></h3>
      ${list.map(cardHTML).join("") || '<div style="color:var(--dim);font-size:12px">（空）</div>'}</div>`;
  }).join("");
  const runs = (d.runs || []).slice().reverse().map(r => {
    const ok = Number(r.exit) === 0;
    return `<tr><td>R${esc(r.round)}</td><td>${esc(r.ts)}</td><td>${esc(r.task || "里程碑推进")}</td>
      <td class="ex ${ok ? "ok" : "bad"}">${ok ? "✓" : "✗"} ${esc(r.exit)}</td><td>${esc(r.secs)}s</td></tr>`;
  }).join("") || '<tr><td>（尚无执行记录）</td></tr>';
  const audits = (d.audits || []).map(a =>
    `<li><code>${esc(a.file)}</code>：<b style="color:${a.verdict === "PASS" ? "var(--ok)" : "var(--bad)"}">${esc(a.verdict)}</b></li>`
  ).join("") || "<li>（尚无审计轮）</li>";
  const sessions = (d.sessions || []).map(s =>
    `<li>#${esc(s.n)} <code>${esc(String(s.session_id).slice(0, 24))}</code> ${esc(s.status)} 交接 ${esc(s.handoff || "-")}</li>`
  ).join("") || "<li>（尚无会话登记）</li>";
  const pct = d.percent || 0;
  const hbText = d.heartbeat_age == null
    ? "心跳 无记录" : `心跳 ${ageStr(d.heartbeat_age)} 前`;
  const hbClsName = d.heartbeat_age == null ? "none" : hbCls(d);
  document.getElementById("main").innerHTML = `
  <div class="top">
    <h1>${esc(d.project)}</h1>
    <span class="badge ${d.status === "done" ? "ok" : d.status === "active" ? "" : "bad"}">${esc(d.status)}</span>
    <span class="stats">
      <span class="stat" title="门禁：门1=提案、门2=计划的人工放行；✓已放行 ◷待审 –未设">${gate("门1", gates.proposal || "-")}<span style="opacity:.5">·</span>${gate("门2", gates.plan || "-")}</span>
      <span class="sep"></span>
      <span class="stat" title="链心跳：无人值守链最近一次活动距今；绿=鲜活 红=超龄 ○=无记录"><span class="hb ${hbClsName}" id="hb">${hbText}</span></span>
      <span class="sep"></span>
      <span class="stat" title="当前里程碑"><span class="flag">⚑</span>${esc(d.current_milestone)}</span>
      ${d.watchdog_restarts ? `<span class="sep"></span><span class="stat" title="watchdog 自动拉链次数">⟳ ${esc(d.watchdog_restarts)}</span>` : ""}
      ${active ? `<span class="sep"></span>${active}` : ""}
    </span>
  </div>
  <div class="stepper">${stepper(d)}</div>
  <div class="prog"><span class="pct">${pct}<span style="font-size:15px;color:var(--dim)">%</span></span>
    <div class="bar"><span style="width:${pct}%"></span></div>
    <span style="color:var(--dim)">${esc(d.done)}/${esc(d.total)} done</span>${budgetHTML}</div>
  ${d.alert ? `<div class="alert"><b>⚠ ALERT — 需人工介入</b>
${esc(d.alert)}</div>` : ""}
  <div class="kanban">${kanban}</div>
  <div class="grid2">
    <div class="panel"><h2>轮次时间线</h2><table><tbody>${runs}</tbody></table></div>
    <div class="panel"><h2>审计与会话</h2><ul>${audits}</ul><ul>${sessions}</ul></div>
  </div>
  <div class="foot">账本投影 · 渲染 ${esc(d.updated)} · ${MODE === "standalone" ? "静态快照" : "Hub 活刷新 5s"} · 点击任务卡看详情</div>`;
}
/* ---------- 停止服务（受控停机：只停看板页面服务，不动任务账本） ---------- */
async function stopHub() {
  if (!confirm("停止看板服务？\\n（只是关闭看板页面服务，任务与账本不受影响；可随时 board start 重开）")) return;
  const m = document.getElementById("moreMenu");
  if (m) m.style.display = "none";
  try {
    await fetch("api/stop", {method: "POST"});
  } catch (e) { /* 已停 */ }
  STOPPED = true;
  renderStopped();
  const nav = document.getElementById("nav");
  if (nav) nav.innerHTML = '<div class="label">服务已停止</div>';
}
/* ---------- 主循环 ---------- */
let SHELL_BUILT = false;
let looping = false;
async function loop() {
  if (STOPPED || looping) return;
  looping = true;
  try {
    await probe();
    if (!SHELL_BUILT) { shell(); SHELL_BUILT = true; }  // 先建侧栏+主区壳，再往 #main/#nav 渲染
    if (MODE === "hub") {
      PROJECTS = await fetchJSON("hub.json").then(d => (d && d.projects) || []) || [];
      if (VIEW) {
        const d = await fetchJSON(projectDataUrl(VIEW));
        if (d) { DATA = d; base = Date.now(); }
        renderBoard(DATA);
      } else {
        renderOverview(PROJECTS);
      }
    } else {
      renderBoard(DATA);
      const d = await fetchJSON("board.json").catch(() => null);
      if (d) { DATA = d; base = Date.now(); renderBoard(DATA); }
    }
    renderNav();
  } catch (e) {
    // 首帧取数竞态/瞬时失败：给出可见提示，5s 后自动重试，不留空白主区
    const m = document.getElementById("main");
    if (m && !m.innerHTML.trim())
      m.innerHTML = '<div class="panel" style="margin-top:24px">看板数据取数失败，5 秒后自动重试…</div>';
  } finally { looping = false; }
}
loop();
setInterval(() => {
  if (STOPPED || !VIEW && MODE !== "standalone") return;
  if (DATA.heartbeat_age != null) {
    const el = document.getElementById("hb");
    if (el) el.textContent = "心跳 " + ageStr(DATA.heartbeat_age + (Date.now() - base) / 1000 | 0) + " 前";
  }
}, 1000);
setInterval(loop, 5000);
</script>
</body>
</html>
""".replace("__PAYLOAD__", payload)


def render_json(data):
    return json.dumps(data, ensure_ascii=False, indent=1) + "\n"


# ---------- Hub：多项目发现 + 常驻守护服务（v3） ----------

HUB_PORT = 8770
PORT_RANGE = range(8770, 8800)
REGISTRY_DIR = os.path.join(os.path.expanduser("~"), ".local", "share", "relay-board")
SCAN_SKIP = {".git", "node_modules", "__pycache__", ".zcode", ".venv", "venv", "dist"}


def _registry_path():
    # 环境变量覆盖（测试隔离/多实例），缺省 = 机器级全局注册表
    return os.environ.get("RELAY_BOARD_REGISTRY") or os.path.join(REGISTRY_DIR, "hub.json")


def _load_config(relay_dir):
    cfg = _read_json(os.path.join(relay_dir, "config.json"), {})
    b = cfg.get("board") if isinstance(cfg, dict) else None
    return b if isinstance(b, dict) else {}


def discover_projects(relay_dir=None):
    """扫描配置根目录下的 .relay/plan.json，返回 [{name, path, ...概要}]。结果按 name 去重。"""
    cfg = _load_config(relay_dir or st.relay_dir())
    roots = cfg.get("scan_roots") or [os.path.join(os.path.expanduser("~"), "projects")]
    depth = int(cfg.get("scan_depth", 3))
    found = {}
    now = time.time()
    for root in roots:
        root = os.path.expanduser(root)
        stack = [(root, 0)]
        while stack:
            cur, dep = stack.pop()
            try:
                if os.path.isfile(os.path.join(cur, ".relay", "plan.json")):
                    name = os.path.basename(cur)
                    data_path = os.path.join(cur, ".relay", "board.json")
                    overview = _read_json(data_path, {})
                    found.setdefault(name, {
                        "name": name, "path": cur,
                        "status": overview.get("status", "-"),
                        "stage": overview.get("stage", "-"),
                        "percent": overview.get("percent", 0),
                        "done": overview.get("done", 0),
                        "total": overview.get("total", 0),
                        "heartbeat_age": overview.get("heartbeat_age"),
                        "alert": bool(overview.get("alert")),
                        "mtime": os.path.getmtime(data_path) if os.path.exists(data_path) else 0,
                    })
                    found[name]["mtime"] = os.path.getmtime(
                        os.path.join(cur, ".relay", "plan.json"))
                if dep >= depth:
                    continue
                for entry in os.listdir(cur):
                    if entry.startswith(".") or entry in SCAN_SKIP:
                        continue
                    sub = os.path.join(cur, entry)
                    if os.path.isdir(sub):
                        stack.append((sub, dep + 1))
            except OSError:
                continue
    rows = sorted(found.values(), key=lambda x: -x.get("mtime", 0))
    _scan_cache["data"] = rows
    _scan_cache["at"] = now
    return rows


_scan_cache = {"data": None, "at": 0.0}


def _cached_projects(relay_dir=None, ttl=10.0):
    if _scan_cache["data"] is None or time.time() - _scan_cache["at"] > ttl:
        try:
            discover_projects(relay_dir)
        except Exception:  # noqa: BLE001 —— 发现失败看板照常服务单项目
            _scan_cache["data"], _scan_cache["at"] = [], time.time()
    return _scan_cache["data"]


def _proc_start_ticks(pid):
    """/proc/<pid>/stat 第 22 字段 = 进程启动时刻（clock ticks），防 pid 复用误判。"""
    try:
        with open(f"/proc/{pid}/stat", encoding="utf-8") as f:
            # comm 可能含空格：以最后一个 ')' 分隔，其后第 20 个字段是 starttime
            tail = f.read().rsplit(")", 1)[1].split()
        return int(tail[19])
    except (OSError, ValueError, IndexError):
        return None


def _hub_alive(entry):
    pid = entry.get("pid")
    if not pid:
        return False
    ticks = _proc_start_ticks(int(pid))
    return ticks is not None and ticks == entry.get("start_ticks")


def hub_registry():
    reg = _read_json(_registry_path(), {})
    if isinstance(reg, dict) and reg.get("pid") and _hub_alive(reg):
        return reg
    return None


def _pick_port():
    import socket
    reg = hub_registry()
    if reg:
        return int(reg["port"])
    for port in PORT_RANGE:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            # SO_REUSEADDR：重启后 TIME_WAIT 不占坑，端口稳定不漂移
            s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    raise OSError("8770-8799 无可用端口")


def hub_start(relay_dir=None):
    """守护化启动 Hub：双 fork 脱离会话，写注册表；已存活则幂等返回。"""
    reg = hub_registry()
    if reg:
        return reg, False
    port = _pick_port()
    rdir = os.path.abspath(relay_dir or st.relay_dir())
    pid = os.fork()
    if pid == 0:
        # 第一子进程：脱会话；再 fork 出真正的守护，自己即退（父进程 waitpid 收尸）
        os.setsid()
        if os.fork() == 0:
            devnull = os.open(os.devnull, os.O_RDWR)
            for fd in (0, 1, 2):
                os.dup2(devnull, fd)
            try:
                _reg_write({"port": port, "pid": os.getpid(),
                            "start_ticks": _proc_start_ticks(os.getpid())})
                make_server("127.0.0.1", port, rdir).serve_forever()
                # serve_forever 返回 = 受控停机（POST /api/stop 或 signal）：清注册表干净退场
                try:
                    os.remove(_registry_path())
                except OSError:
                    pass
                os._exit(0)
            except Exception:  # noqa: BLE001 —— 守护失败清注册表不留僵尸记录
                try:
                    os.remove(_registry_path())
                except OSError:
                    pass
                os._exit(1)
        os._exit(0)
    os.waitpid(pid, 0)
    deadline = time.time() + 5
    reg = hub_registry()
    while not reg and time.time() < deadline:
        time.sleep(0.1)
        reg = hub_registry()
    if not reg:
        raise OSError("看板守护启动失败（未写注册表）")
    return reg, True


def _reg_write(reg):
    path = _registry_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(reg, f)


def hub_stop():
    reg = hub_registry()
    if not reg:
        return False
    pid = int(reg["pid"])
    import signal
    os.kill(pid, signal.SIGTERM)
    for _ in range(30):
        if not _hub_alive(reg):
            break
        time.sleep(0.1)
    else:
        os.kill(pid, signal.SIGKILL)
    try:
        os.remove(_registry_path())
    except OSError:
        pass
    return True


def make_server(host, port, relay_dir):
    """Hub HTTP 服务：/board.html 应用、/board.json?p=项目、/hub.json 总览、POST /api/stop 受控停机。"""
    import http.server
    import socketserver
    import threading
    import urllib.parse

    app_html = render_html(collect(relay_dir))
    holder = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def _send(self, code, body, ctype="application/json; charset=utf-8"):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            u = urllib.parse.urlparse(self.path)
            qs = urllib.parse.parse_qs(u.query)
            name = u.path.rstrip("/") or "/"
            if name in ("/", "/index.html", "/board.html"):
                self._send(200, app_html.encode("utf-8"),
                           "text/html; charset=utf-8")
            elif name == "/hub.json":
                rows = []
                for r in _cached_projects(relay_dir):
                    try:  # 总览活取数：项目卡显示实时阶段/进度而非发现时的快照
                        d = collect(os.path.join(r["path"], ".relay"))
                        r = {**r, "status": d.get("status", "-"),
                             "stage": d.get("stage", "-"),
                             "percent": d.get("percent", 0),
                             "done": d.get("done", 0), "total": d.get("total", 0),
                             "heartbeat_age": d.get("heartbeat_age"),
                             "alert": bool(d.get("alert"))}
                    except Exception:  # noqa: BLE001 —— 单项目读失败不拖垮总览
                        pass
                    rows.append(r)
                self._send(200, json.dumps({"projects": rows}, ensure_ascii=False).encode("utf-8"))
            elif name == "/board.json":
                pname = (qs.get("p") or [""])[0]
                if pname:
                    proj = next((r for r in _cached_projects(relay_dir)
                                 if r["name"] == pname), None)
                    target = os.path.join(proj["path"], ".relay") if proj else None
                else:  # 无 p 参数 = Hub 所属项目自身
                    target = relay_dir
                if not target:
                    self._send(404, b'{"error":"project not found"}')
                    return
                data = collect(target)
                self._send(200, render_json(data).encode("utf-8"))
            else:
                self._send(404, b"not found")

        def do_POST(self):
            # 受控停机：shutdown 必须从非 handler 线程调用（Handler 线程内调用会死锁）
            if urllib.parse.urlparse(self.path).path == "/api/stop":
                self._send(200, b'{"ok":true}')
                threading.Thread(target=holder["srv"].shutdown, daemon=True).start()
            else:
                self._send(404, b"not found")

        def log_message(self, fmt, *args):
            pass

    class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    srv = Server((host, port), Handler)
    holder["srv"] = srv
    return srv


def serve_single(host, port, relay_dir):
    """旧式单项目前台服务（board serve，测试/手动用）：白名单 board 三件。"""
    import http.server
    import socketserver
    allowed = {"board.html", "board.json", "board.md"}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            fname = os.path.basename(self.path.split("?")[0])
            if fname not in allowed:
                self.send_error(404)
                return
            path = os.path.join(relay_dir, fname)
            if not os.path.isfile(path):
                self.send_error(404)
                return
            body = open(path, "rb").read()
            ctype = ("application/json" if fname.endswith(".json")
                     else "text/html" if fname.endswith(".html") else "text/plain")
            self.send_response(200)
            self.send_header("Content-Type", f"{ctype}; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, fmt, *args):
            pass

    class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    Server((host, port), Handler).serve_forever()


def render(relay_dir=None):
    """渲染 board.md + board.html + board.json；返回 (md 路径, html 路径)。"""
    d = relay_dir or st.relay_dir()
    data = collect(d)
    md_path = os.path.join(d, "board.md")
    html_path = os.path.join(d, "board.html")
    st.atomic_write(md_path, render_md(data))
    st.atomic_write(html_path, render_html(data))
    st.atomic_write(os.path.join(d, "board.json"), render_json(data))
    return md_path, html_path


def refresh():
    """脚本侧触发用：永不抛异常（看板失败不得阻断结算/门禁）。"""
    try:
        return render()
    except Exception:  # noqa: BLE001 —— 投影层与主流程故障隔离
        return None
