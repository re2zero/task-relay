// board_html —— 看板单文件应用模板（python 时代的生成物已转正为手工维护的
// 源文件；反引号与 ${ 在模板字符串内已转义）。payload 经 __PAYLOAD__ 占位注入。

const SHELL = `<!doctype html>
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
  .pcard { position: relative; background: var(--card); border: 1px solid var(--line); border-radius: 10px;
           padding: 14px 16px; cursor: pointer; }
  .pcard:hover { border-color: var(--accent); }
  .pcard h3 { margin: 0 0 6px; font-size: 15px; }
  .unreg { position: absolute; top: 8px; right: 8px; border: none; background: none;
           color: var(--dim); cursor: pointer; font-size: 13px; padding: 2px 7px;
           border-radius: 5px; line-height: 1.2; }
  .unreg:hover { color: #e5534b; background: rgba(229,83,75,.14); }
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
  document.getElementById("app").innerHTML = \`<aside id="side">
    <div class="brand">
      <span class="logo">R</span><span class="tt">看板</span>
      <span class="icons">
        <button class="tbtn" data-t="system" title="跟随系统" onclick="setTheme('system')">◐</button>
        <button class="tbtn" data-t="light" title="浅色" onclick="setTheme('light')">☀</button>
        <button class="tbtn" data-t="dark" title="深色" onclick="setTheme('dark')">☾</button>
        <span class="more">
          <button class="tbtn" title="更多" onclick="toggleMore(event)">⋯</button>
          <div class="menu" id="moreMenu" style="display:none">
            \${MODE === "hub" ? '<div class="mi danger" onclick="stopHub()">⏹ 停止看板服务</div>' : ""}
          </div>
        </span>
      </span>
    </div>
    <div class="nav" id="nav"></div>
    <div class="panel" id="modelPanel" style="margin:12px;display:none">
      <div class="label" style="margin-bottom:6px">无头模型（CLI 默认）</div>
      <select id="modelSel" style="width:100%;font:12px/1.4 sans-serif"></select>
      <button class="tbtn" style="margin-top:6px;width:100%" onclick="switchModel()">切换无头默认模型</button>
      <div id="modelMsg" style="font:11px/1.5 sans-serif;opacity:.75;margin-top:4px"></div>
    </div>
  </aside><main id="main"></main>\`;
  syncThemeIcons();
  renderNav();
  loadModels();
}
/* 0.13 模型面板：读全局 defaultModelSelection + 可用清单，一键切换（写前自动备份） */
async function loadModels() {
  const panel = document.getElementById("modelPanel");
  if (!panel || MODE !== "hub") return;
  panel.style.display = "block";
  let d;
  try {
    const r = await fetch("api/models", {cache: "no-store"});
    d = await r.json();
  } catch (e) { panel.style.display = "none"; return; }
  const sel = document.getElementById("modelSel");
  const msg = document.getElementById("modelMsg");
  if (!sel || !d || !d.models) return;
  sel.innerHTML = "";
  const enabled = d.models.filter(m => m.enabled);
  for (const m of enabled) {
    const opt = document.createElement("option");
    opt.value = m.providerId + "/" + m.modelId;
    opt.textContent = m.providerId + "/" + m.modelId;
    sel.appendChild(opt);
  }
  if (d.selection) {
    const cur = d.selection.providerId + "/" + d.selection.modelId;
    const hit = enabled.find(m => m.providerId + "/" + m.modelId === cur);
    if (hit) sel.value = cur;
    else if (msg) msg.textContent = "当前默认 " + cur + " 不在可用清单（坏值回落中）";
  }
  if (d.warnings && d.warnings.length && msg && !msg.textContent) {
    msg.textContent = d.warnings[0];
  }
}
async function switchModel() {
  const sel = document.getElementById("modelSel");
  const msg = document.getElementById("modelMsg");
  if (!sel || !sel.value) return;
  const [providerId, ...rest] = sel.value.split("/");
  const modelId = rest.join("/");
  if (msg) msg.textContent = "切换中…";
  try {
    const r = await fetch("api/model/select", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({providerId, modelId}),
    });
    const d = await r.json();
    if (msg) msg.textContent = d.ok ? "已切换（原配置已自动备份）" : "失败：" + (d.error || r.status);
  } catch (e) {
    if (msg) msg.textContent = "请求失败：" + e;
  }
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
      \`<div class="nitem \${VIEW === null ? "active" : ""}" onclick="gotoView(null)">
         <span class="\${PROJECTS.some(p => p.alert) ? "dot alert" : anyLive ? "dot active" : "dot"}"></span>总览</div>
       <div class="label">项目</div>\` +
      PROJECTS.map(p =>
        \`<div class="nitem \${VIEW === p.name ? "active" : ""}" onclick="gotoView('\${esc(p.name)}')">
           <span class="\${dotCls(p)}"></span>\${esc(p.name)}
           <span class="mini">\${esc(p.percent ?? 0)}%</span></div>\`).join("");
  } else {
    nav.innerHTML =
      \`<div class="nitem active"><span class="\${dotCls(DATA)}"></span>\${esc(DATA.project || "本项目")}</div>
       <div class="label">静态快照</div>
       <div class="nitem" style="color:var(--dim);cursor:default">file:// 直开；<code>board start</code> 开活看板</div>\`;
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
  document.getElementById("main").innerHTML = \`
    <div class="stopped"><h1 style="font-size:18px">看板服务已停止</h1>
    <p style="color:var(--dim)">这只是停掉了看板页面服务，任务与账本不受影响。</p>
    <p>重新开启：<code>node relay.js board start</code></p></div>\`;
}
/* ---------- 总览视图 ---------- */
function renderOverview(projects) {
  const cards = projects.map(p => \`
    <div class="pcard" onclick="gotoView('\${esc(p.name)}')">
      \${p.source && p.source !== "scan" ? '<button class="unreg" title="移出看板（项目下次调用接力工具会自动重新注册）" onclick="event.stopPropagation();unregCard(\\'' + esc(p.path) + '\\')">✕</button>' : ""}
      <h3>\${esc(p.name)}
        <span class="badge \${p.status === "done" ? "ok" : p.status === "active" ? "" : "bad"}">\${esc(p.status)}</span>
        \${p.alert ? '<span class="badge bad">ALERT</span>' : ""}</h3>
      <div class="row"><span class="st st-\${esc(p.stage)}">\${STAGE_CN[p.stage] || esc(p.stage || "-")}</span>
        <div class="bar thin"><span style="width:\${esc(p.percent ?? 0)}%"></span></div>
        <span>\${esc(p.done ?? 0)}/\${esc(p.total ?? 0)}</span></div>
      <div class="row"><span class="hb \${hbCls(p)}">心跳 \${ageStr(p.heartbeat_age)} 前</span>
        <span>\${esc(p.percent ?? 0)}%</span></div>
      <div class="row"><button class="tbtn" style="font-size:11px" onclick="event.stopPropagation();chainReset('\${esc(p.name)}')">↺ 清障重启链</button></div>
    </div>\`).join("") ||
    '<div class="panel">（未发现带 .relay 的项目——可用 board.scan_roots 配置扫描根）</div>';
  document.getElementById("main").innerHTML = \`
  <div class="top"><h1>项目总览</h1>
    <span class="badge">发现 \${projects.length} 个项目</span>
    <span class="hb live">Hub 活刷新 5s</span></div>
  <div class="pcards">\${cards}</div>
  <div class="foot">点击项目卡进入其看板 · 左侧栏随时切换 · 停止服务在左下角</div>\`;
}
/* ---------- 项目视图 ---------- */
async function unregCard(p) {
  if (!confirm("把该项目移出看板？（项目下次调用接力工具会自动重新注册）")) return;
  await fetch("api/unregister", {method: "POST", body: JSON.stringify({path: p})});
  location.reload();
}
function hbCls(d) { return (d.heartbeat_age == null || d.heartbeat_age > 2700) ? "stale" : "live"; }
function stepper(d) {
  const idx = (d.stages || []).indexOf(d.stage || "-");
  return (d.stages || []).map((s, i) =>
    \`<span class="step \${i < idx ? "past" : ""} \${s === d.stage ? "now" : ""}">\${STAGE_CN[s] || esc(s)}</span>\`
  ).join('<span style="color:var(--dim)">→</span>');
}
function cardHTML(t) {
  const a = t.audit || {};
  const st = esc(t.status);
  return \`<div class="tcard" style="border-left-color:\${
      t.status === "done" ? "var(--ok)" : t.status === "doing" ? "var(--accent)" :
      (t.status === "failed" || t.status === "blocked") ? "var(--bad)" : "var(--line)"}"
      onclick="drawer('\${esc(t.id)}')">
    <span class="tid">\${esc(t.id)}</span>
    <span class="st st-\${st}">\${st}</span>
    <div class="ttl">\${esc(t.title)}</div>
    <div class="meta"><span>\${esc(t.milestone || "-")}</span>
      <span>尝试 \${esc(t.attempts ?? 0)}</span>
      \${a.status && a.status !== "none" ? \`<span>审计 \${esc(a.status)}</span>\` : ""}
      \${Number(t.crash_count) ? \`<span>崩溃 \${esc(t.crash_count)}</span>\` : ""}
    </div></div>\`;
}
function drawer(id) {
  const t = (DATA.tasks || []).find(x => x.id === id);
  if (!t) return;
  const a = t.audit || {};
  const v = t.verify || {};
  const mask = document.createElement("div");
  mask.className = "mask"; mask.onclick = () => { DR_OPEN = null; mask.remove(); dr.remove(); };
  const dr = document.createElement("div");
  dr.className = "drawer";
  dr.innerHTML = \`
    <button class="close" onclick="DR_OPEN=null;this.parentElement.remove();document.querySelector('.mask').remove()">✕</button>
    <h2>\${esc(t.id)} \${esc(t.title)}</h2>
    <span class="st st-\${esc(t.status)}">\${esc(t.status)}</span>
    <div class="kv">
      <b>里程碑</b><span>\${esc(t.milestone || "-")}</span>
      <b>依赖</b><span>\${esc((t.depends || []).join(", ") || "-")}</span>
      <b>验收</b><code>\${esc(v.cmd || "手动验收")}</code>
      <b>交付路径</b><span>\${esc((t.deliver || []).join(", ") || "-")}</span>
      <b>清理命令</b><code>\${esc(t.cleanup || "-")}</code>
      <b>认领</b><span>\${esc(t.claimed_by || "-")}（尝试 \${esc(t.attempts ?? 0)}，崩溃 \${esc(t.crash_count ?? 0)}）</span>
      <b>审计</b><span>\${esc(a.status || "-")}\${a.status === "pending" ? ' <span class="badge bad">未审计（自报 done）</span>' : ""}\${a.notes ? \`：<br>\${esc(a.notes)}\` : ""}</span>
      <b>结果</b><span>\${esc(t.result || "-")}</span>
      <b>更新</b><span>\${esc(t.updated || "-")}</span>
    </div>
    <div style="margin-top:10px;display:flex;gap:8px;align-items:center">
      \${t.status === "failed" || t.status === "blocked" ? '<button class="tbtn" onclick="resetTask(\\'' + esc(t.id) + '\\')">↺ 重开此任务（清零重试/审计计数）</button>' : ""}
      <span id="resetMsg" style="font:11px/1.5 sans-serif;opacity:.75"></span>
    </div>
    <div id="drDetail"><div class="label" style="opacity:.6;margin-top:8px">详情加载中…（Hub 模式可用）</div></div>\`;
  document.body.append(mask); document.body.append(dr);
  DR_OPEN = id;
  loadTaskDetail(id, true);
}
/* 0.13 详情四区块：提示词 / 实时日志尾 / 轮次时间线 / 最新交接（Hub 模式；随轮询刷新） */
let DR_OPEN = null;
function drUrl(base) {
  return base + (MODE === "hub" && VIEW ? "?p=" + encodeURIComponent(VIEW) : "");
}
async function loadTaskDetail(id, full) {
  let d;
  try {
    const r = await fetch(drUrl("api/task/") + encodeURIComponent(id), {cache: "no-store"});
    if (!r.ok) throw 0;
    d = await r.json();
  } catch (e) {
    if (full) {
      const el = document.getElementById("drDetail");
      if (el && DR_OPEN === id) el.innerHTML = '<div class="label" style="opacity:.6">详情不可用（standalone 静态快照无 API；起 Hub 后可用）</div>';
    }
    return;
  }
  if (DR_OPEN !== id) return;
  const el = document.getElementById("drDetail");
  if (!el) return;
  const logEl = document.getElementById("drLog");
  if (!full && logEl && d.log_tail != null) { logEl.textContent = d.log_tail || "（暂无输出）"; return; }
  const runsRows = (d.runs || []).map(r =>
    '<tr><td>#' + esc(r.round) + (r.kind === "audit" ? "（审计" + esc(r.audit_round ?? "") + "）" : "") +
    '</td><td>' + esc(r.ts || "") + '</td><td>' + esc(String(r.exit)) +
    '</td><td>' + esc(String(r.secs)) + 's</td><td><code>' + esc(String(r.out_tail || "").split("\\n")[0].slice(0, 80)) + '</code></td></tr>'
  ).join("");
  el.innerHTML =
    '<details open><summary style="cursor:pointer;font-weight:700;margin-top:10px">提示词（最新轮全文）</summary>' +
    '<pre style="white-space:pre-wrap;background:rgba(127,127,127,.12);padding:8px;border-radius:6px;max-height:200px;overflow:auto;font:11px/1.5 monospace">' +
    esc(d.prompt || "（无落盘提示词——该任务尚未被无头链执行过）") + '</pre></details>' +
    '<details open><summary style="cursor:pointer;font-weight:700;margin-top:10px">执行日志尾（实时）</summary>' +
    '<pre id="drLog" style="white-space:pre-wrap;background:rgba(127,127,127,.12);padding:8px;border-radius:6px;max-height:220px;overflow:auto;font:11px/1.5 monospace">' +
    esc(d.log_tail || "（暂无输出）") + '</pre></details>' +
    '<details open><summary style="cursor:pointer;font-weight:700;margin-top:10px">轮次时间线</summary>' +
    '<table style="width:100%;font:11px/1.6 sans-serif"><tbody>' +
    (runsRows || '<tr><td>（无轮次记录）</td></tr>') + '</tbody></table></details>' +
    '<div id="drJournal"><div class="label" style="opacity:.6">交接摘要加载中…</div></div>';
  loadJournal(id);
}
async function loadJournal(id) {
  let d;
  try {
    const r = await fetch(drUrl("api/journal"), {cache: "no-store"});
    if (!r.ok) throw 0;
    d = await r.json();
  } catch (e) { return; }
  if (DR_OPEN !== id) return;
  const el = document.getElementById("drJournal");
  if (!el) return;
  if (!d.latest) { el.innerHTML = '<div class="label" style="opacity:.6;margin-top:10px">交接：尚无 HANDOFF 文档</div>'; return; }
  el.innerHTML =
    '<details><summary style="cursor:pointer;font-weight:700;margin-top:10px">最新交接（' + esc(d.latest.name) + '）</summary>' +
    '<pre style="white-space:pre-wrap;background:rgba(127,127,127,.12);padding:8px;border-radius:6px;max-height:200px;overflow:auto;font:11px/1.5 monospace">' +
    esc(d.latest.body || "") + '</pre></details>';
}
/* 0.13 看板写操作：重开任务 / 链清障（守护 spawn 同版本 relay.js 落地） */
async function resetTask(id) {
  const msg = document.getElementById("resetMsg");
  if (!confirm("重开任务 " + id + "？（状态回 todo，attempts/审计轮次/崩溃计数清零）")) return;
  if (msg) msg.textContent = "重开中…";
  try {
    const r = await fetch(drUrl("api/task/") + encodeURIComponent(id) + "/reset", {method: "POST"});
    const d = await r.json();
    if (msg) msg.textContent = d.ok ? "已重开（" + (d.output || "").split("\\n").slice(-1)[0].slice(0, 60) + "）" : "失败：" + (d.error || d.output || r.status);
  } catch (e) {
    if (msg) msg.textContent = "请求失败：" + e;
  }
}
async function chainReset(name) {
  if (!confirm("清障重启项目「" + name + "」的接力链？（预算清零、删 ALERT/残锁；链在跑会被拒绝）")) return;
  const url = drUrl("api/chain/reset");
  const sep = url.includes("?") ? "&" : "?";
  try {
    const r = await fetch(url + (VIEW ? sep + "p=" + encodeURIComponent(VIEW) : ""), {method: "POST"});
    const d = await r.json();
    alert(d.ok ? "链已清障，可重新 run。\\n" + (d.output || "").slice(-200) : "失败：" + (d.error || d.output || r.status));
  } catch (e) {
    alert("请求失败：" + e);
  }
}
function renderBoard(d) {
  const gates = d.gates || {};
  const cnt = d.status_counts || {};
  // 门禁：✓=已放行(绿) ◷=待审(琥珀) –=未设(灰)
  const gate = (label, v) => {
    if (v === "approved") return \`<b class="g-ok">✓</b>\${label}\`;
    if (v === "pending") return \`<b class="g-pend">◷</b>\${label}\`;
    return \`<b class="g-no">–</b>\${label}\`;
  };
  // 活跃状态计数：只显示非 done 的非零项（done 数由下方进度条表达）
  const CNT_COLOR = {doing: "var(--accent)", failed: "var(--bad)",
                     blocked: "var(--bad)", todo: "var(--dim)"};
  const active = ["doing", "failed", "blocked", "todo"]
    .filter(k => cnt[k]).map(k =>
      \`<span class="stat" title="\${esc(k)} 任务数"><span style="color:\${CNT_COLOR[k]}">●</span>\${esc(cnt[k])}</span>\`).join("");
  const budget = d.budget || {};
  const budgetHTML = budget.max_rounds ? \`
    <span class="badge">轮次预算 \${esc(budget.used_rounds ?? 0)}/\${esc(budget.max_rounds)}</span>
    <div class="bar thin"><span style="width:\${Math.min(100, (budget.used_rounds ?? 0) * 100 / budget.max_rounds)}%"></span></div>\` : "";
  const kanban = COLS.map(([key, cn]) => {
    const list = (d.tasks || []).filter(t => t.status === key);
    return \`<div class="col"><h3>\${cn} · \${key}<span class="n">\${list.length}</span></h3>
      \${list.map(cardHTML).join("") || '<div style="color:var(--dim);font-size:12px">（空）</div>'}</div>\`;
  }).join("");
  const runs = (d.runs || []).slice().reverse().map(r => {
    const ok = Number(r.exit) === 0;
    return \`<tr><td>R\${esc(r.round)}</td><td>\${esc(r.ts)}</td><td>\${esc(r.task || "里程碑推进")}</td>
      <td class="ex \${ok ? "ok" : "bad"}">\${ok ? "✓" : "✗"} \${esc(r.exit)}</td><td>\${esc(r.secs)}s</td></tr>\`;
  }).join("") || '<tr><td>（尚无执行记录）</td></tr>';
  const audits = (d.audits || []).map(a =>
    \`<li><code>\${esc(a.file)}</code>：<b style="color:\${a.verdict === "PASS" ? "var(--ok)" : "var(--bad)"}">\${esc(a.verdict)}</b></li>\`
  ).join("") || "<li>（尚无审计轮）</li>";
  const sessions = (d.sessions || []).map(s =>
    \`<li>#\${esc(s.n)} <code>\${esc(String(s.session_id).slice(0, 24))}</code> \${esc(s.status)} 交接 \${esc(s.handoff || "-")}</li>\`
  ).join("") || "<li>（尚无会话登记）</li>";
  const pct = d.percent || 0;
  const hbText = d.heartbeat_age == null
    ? "心跳 无记录" : \`心跳 \${ageStr(d.heartbeat_age)} 前\`;
  const hbClsName = d.heartbeat_age == null ? "none" : hbCls(d);
  document.getElementById("main").innerHTML = \`
  <div class="top">
    <h1>\${esc(d.project)}</h1>
    <span class="badge \${d.status === "done" ? "ok" : d.status === "active" ? "" : "bad"}">\${esc(d.status)}</span>
    <span class="stats">
      <span class="stat" title="门禁：门1=提案、门2=计划的人工放行；✓已放行 ◷待审 –未设">\${gate("门1", gates.proposal || "-")}<span style="opacity:.5">·</span>\${gate("门2", gates.plan || "-")}</span>
      <span class="sep"></span>
      <span class="stat" title="链心跳：无人值守链最近一次活动距今；绿=鲜活 红=超龄 ○=无记录"><span class="hb \${hbClsName}" id="hb">\${hbText}</span></span>
      <span class="sep"></span>
      <span class="stat" title="当前里程碑"><span class="flag">⚑</span>\${esc(d.current_milestone)}</span>
      \${d.watchdog_restarts ? \`<span class="sep"></span><span class="stat" title="watchdog 自动拉链次数">⟳ \${esc(d.watchdog_restarts)}</span>\` : ""}
      \${active ? \`<span class="sep"></span>\${active}\` : ""}
    </span>
  </div>
  <div class="stepper">\${stepper(d)}</div>
  <div class="prog"><span class="pct">\${pct}<span style="font-size:15px;color:var(--dim)">%</span></span>
    <div class="bar"><span style="width:\${pct}%"></span></div>
    <span style="color:var(--dim)">\${esc(d.done)}/\${esc(d.total)} done</span>\${budgetHTML}</div>
  \${d.alert ? \`<div class="alert"><b>⚠ ALERT — 需人工介入</b>
\${esc(d.alert)}</div>\` : ""}
  <div class="kanban">\${kanban}</div>
  <div class="grid2">
    <div class="panel"><h2>轮次时间线</h2><table><tbody>\${runs}</tbody></table></div>
    <div class="panel"><h2>审计与会话</h2><ul>\${audits}</ul><ul>\${sessions}</ul></div>
  </div>
  <div class="foot">账本投影 · 渲染 \${esc(d.updated)} · \${MODE === "standalone" ? "静态快照" : "Hub 活刷新 5s"} · 点击任务卡看详情</div>\`;
}
/* ---------- 停止服务（受控停机：只停看板页面服务，不动任务账本） ---------- */
async function stopHub() {
  if (!confirm("停止看板服务？\\\\n（只是关闭看板页面服务，任务与账本不受影响；可随时 board start 重开）")) return;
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
/* 0.13 断连可见化：守护死亡后页面不再是「静默停在最后一帧」——
   顶部红横幅 + 指数退避重试（5s→60s 封顶），恢复即消。 */
let FAILS = 0;
let RETRY_MS = 5000;
let TICK = null;
let LAST_OK = null;
function setTick(ms) {
  if (TICK) clearInterval(TICK);
  TICK = setInterval(loop, ms);
}
function connBanner(show, text) {
  let el = document.getElementById("connBanner");
  if (show) {
    const ts = LAST_OK ? new Date(LAST_OK).toLocaleTimeString() : "—";
    if (!el) {
      el = document.createElement("div");
      el.id = "connBanner";
      el.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:99;" +
        "background:#b3261e;color:#fff;padding:8px 16px;font:13px/1.5 sans-serif;" +
        "text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.3)";
      document.body.appendChild(el);
    }
    el.textContent = text + "（最后成功数据 " + ts + "）";
    el.style.display = "block";
  } else if (el) {
    el.style.display = "none";
  }
}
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
    // 抽屉开着：轻量刷新实时日志尾（不动开合状态）
    if (DR_OPEN) loadTaskDetail(DR_OPEN, false);
    // 成功：复位失败计数与退避节奏，横幅即消
    if (FAILS > 0) connBanner(false);
    FAILS = 0;
    LAST_OK = Date.now();
    if (RETRY_MS !== 5000) { RETRY_MS = 5000; setTick(5000); }
  } catch (e) {
    FAILS++;
    RETRY_MS = Math.min(RETRY_MS * 2, 60000);
    connBanner(true, "看板服务断连（第 " + FAILS + " 次），" + Math.round(RETRY_MS / 1000) + " 秒后自动重试…");
    setTick(RETRY_MS);
    // 首帧取数竞态/瞬时失败：给出可见提示，不留空白主区
    const m = document.getElementById("main");
    if (m && !m.innerHTML.trim())
      m.innerHTML = '<div class="panel" style="margin-top:24px">看板数据取数失败，自动重试中…</div>';
  } finally { looping = false; }
}
loop();
setTick(5000);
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
`;

export function renderHtmlShell(dataJson: string): string {
  return SHELL.replace("__PAYLOAD__", dataJson);
}
