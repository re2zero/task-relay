// board —— 看板：账本/状态/轮次/审计/告警的只读投影（board.md/html/json 三件套）。
//
// 铁律：board.md 与 board.html 都由本模块渲染，模型永不直接编辑；
// 同一份数据双输出（md 给人读/贴评论，html 单文件内联 CSS 给浏览器）。
// 触发点全部在脚本侧：runner 结算后、gate/stage 变化后、watchdog 动作后。
// 渲染失败不阻断调用方（refresh 吞异常），但 `/relay board` 显式调用会如实报错。
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { pyJson, pyJsonIndented } from "./pyjson.js";
import * as plan from "./plan.js";
import * as st from "./state.js";
import { renderHtmlShell } from "./board_html.js";
export const RUNS_LIMIT = 8;
export const STAGES = ["clarify", "design", "plan", "execute", "wrap", "done"];
function readJson(p, dflt) {
    try {
        return JSON.parse(fs.readFileSync(p, "utf-8"));
    }
    catch {
        return dflt;
    }
}
function readText(p) {
    try {
        return fs.readFileSync(p, "utf-8");
    }
    catch {
        return "";
    }
}
function ageOf(p) {
    try {
        return Math.max(0, Math.floor(Date.now() / 1000 - fs.statSync(p).mtimeMs / 1000));
    }
    catch {
        return null;
    }
}
function fmtAge(sec) {
    if (sec === null)
        return "-";
    if (sec < 90)
        return `${sec}s`;
    if (sec < 5400)
        return `${Math.floor(sec / 60)}m`;
    return `${Math.floor(sec / 3600)}h`;
}
function runsOf(p, limit = RUNS_LIMIT) {
    const rows = [];
    for (const line of readText(p).split("\n")) {
        const s = line.trim();
        if (!s)
            continue;
        try {
            const rec = JSON.parse(s);
            if (rec && typeof rec === "object")
                rows.push(rec);
        }
        catch {
            /* 坏行跳过 */
        }
    }
    return rows.slice(-limit);
}
function auditsOf(p) {
    const rows = [];
    let names;
    try {
        names = fs.readdirSync(p).sort();
    }
    catch {
        return rows;
    }
    for (const name of names) {
        if (!name.endsWith(".md"))
            continue;
        const first = readText(path.join(p, name)).split("\n").slice(0, 1);
        let verdict = (first[0] || "").trim() || "-";
        if (verdict.toUpperCase().startsWith("PASS"))
            verdict = "PASS";
        else if (verdict.toUpperCase().startsWith("FAIL"))
            verdict = "FAIL";
        rows.push({ file: name, verdict });
    }
    return rows;
}
export function collect(relayDir) {
    const d = relayDir || st.relayDir();
    const planPath = path.join(d, "plan.json");
    const hasPlan = fs.existsSync(planPath);
    let doc = readJson(planPath, {});
    if (doc && typeof doc === "object" && !Array.isArray(doc)) {
        plan.migrateDoc(doc);
    }
    else {
        doc = {};
    }
    let state = readJson(path.join(d, "state.json"), {});
    if (!state || typeof state !== "object" || Array.isArray(state))
        state = {};
    const tasks = (doc.tasks || []).filter((t) => t && typeof t === "object");
    const done = tasks.filter((t) => t.status === "done").length;
    const counts = {};
    for (const t of tasks) {
        const k = t.status || "-";
        counts[k] = (counts[k] || 0) + 1;
    }
    const current = state.current_milestone || doc.milestone || "-";
    const alert = readText(path.join(d, "ALERT.md"));
    const restarts = (readText(path.join(d, "watchdog.log")).match(/已拉起/g) || []).length;
    const now = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    return {
        project: state.project || doc.project || "-",
        status: state.status || "-",
        stage: hasPlan ? doc.stage : "-",
        stages: STAGES,
        gates: doc.gates || {},
        current_milestone: current,
        has_plan: hasPlan,
        budget: doc.budget || {},
        watchdog_restarts: restarts,
        tasks,
        done,
        total: tasks.length,
        percent: tasks.length ? Math.floor((done * 100) / tasks.length) : 0,
        status_counts: counts,
        sessions: (state.sessions || []).slice(-3),
        runs: runsOf(path.join(d, "runs.jsonl")),
        audits: auditsOf(path.join(d, "audit")),
        alert: alert.trim(),
        heartbeat_age: ageOf(path.join(d, "heartbeat")),
        updated: `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} ` +
            `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`,
    };
}
function cell(text) {
    return String(text === null || text === undefined ? "-" : text)
        .replaceAll("|", "\\|")
        .replaceAll("\n", " ");
}
export function renderMd(data) {
    const lines = [
        `# 看板：${data.project}`,
        "",
        `- 状态：${data.status} · 阶段：${data.stage}`,
        `- 当前里程碑：${data.current_milestone}`,
        `- 任务进度：${data.done}/${data.total} done（${data.percent}%）`,
        `- 门禁：proposal ${(data.gates || {}).proposal ?? "-"} · ` +
            `plan ${(data.gates || {}).plan ?? "-"}`,
        `- 心跳：${fmtAge(data.heartbeat_age)} 前 · 渲染：${data.updated}`,
    ];
    if (data.alert)
        lines.push("", "## ⚠ ALERT", "", "```", data.alert, "```");
    lines.push("", "## 任务", "");
    if ((data.tasks || []).length) {
        lines.push("| ID | 任务 | 状态 | 里程碑 | 认领 | 尝试 | 审计 |", "|----|------|------|--------|------|------|------|");
        for (const t of data.tasks) {
            const audit = t.audit || {};
            lines.push(`| ${cell(t.id)} | ${cell(t.title)} | ${cell(t.status)} | ${cell(t.milestone)} | ` +
                `${cell(t.claimed_by)} | ${cell(t.attempts ?? 0)} | ${cell(audit.status ?? "-")} |`);
        }
    }
    else {
        lines.push("（尚无任务）");
    }
    lines.push("", "## 最近轮次", "");
    if ((data.runs || []).length) {
        lines.push("| 轮 | 时间 | 任务 | 退出 | 耗时(s) |", "|----|------|------|------|---------|");
        for (const r of data.runs) {
            lines.push(`| ${cell(r.round)} | ${cell(r.ts)} | ${cell(r.task)} | ${cell(r.exit)} | ` +
                `${cell(r.secs)} |`);
        }
    }
    else {
        lines.push("（尚无执行记录）");
    }
    lines.push("", "## 审计结论", "");
    if ((data.audits || []).length) {
        lines.push(...data.audits.map((a) => `- \`${a.file}\`：${a.verdict}`));
    }
    else {
        lines.push("（尚无审计轮）");
    }
    lines.push("", "## 会话", "");
    if ((data.sessions || []).length) {
        for (const s of data.sessions) {
            lines.push(`- #${s.n ?? ""} \`${cell(s.session_id)}\` ` +
                `${s.status || "-"} 交接 ${cell(s.handoff)}`);
        }
    }
    else {
        lines.push("（尚无会话登记）");
    }
    lines.push("");
    return lines.join("\n");
}
export function renderHtml(data) {
    // v3.1 看板：侧栏项目导航 + 停止服务按钮 + 主题三态（系统/深/浅）。
    // file:// 双击 = 静态快照（仅当前项目）；Hub 访问 = 活刷新 + 多项目切换 + 受控停机。
    // XSS 防线：payload 里 </ 转义（防 script 提前闭合），展示层由 JS 端 esc 转义。
    const payload = pyJson(data).replaceAll("</", "<\\/");
    return renderHtmlShell(payload);
}
export function renderJson(data) {
    // python json.dumps(..., indent=1)：1 空格缩进
    return pyJsonIndented(data, 0, " ") + "\n";
}
// --------------------------------------------------------------------------- #
// Hub：多项目发现 + 常驻守护服务（v3）                                          #
// --------------------------------------------------------------------------- #
export const HUB_PORT = 8770;
export const PORT_RANGE = Array.from({ length: 30 }, (_, i) => 8770 + i);
export const REGISTRY_DIR = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share"), "relay-board");
export const SCAN_SKIP = new Set([".git", "node_modules", "__pycache__", ".zcode", ".venv", "venv", "dist"]);
export function registryPath() {
    // 环境变量覆盖（测试隔离/多实例），缺省 = 机器级全局注册表
    return process.env.RELAY_BOARD_REGISTRY || path.join(REGISTRY_DIR, "hub.json");
}
// --------------------------------------------------------------------------- #
// 项目注册表（registered.json）：项目自报通道——relay_* 工具被调即 upsert，    #
// 与活进程注册表（hub.json）分离、持久；发现 = 扫描 ∪ 注册。                   #
// --------------------------------------------------------------------------- #
function registeredPath() {
    // RELAY_BOARD_REGISTRY_DIR 测试隔离；XDG_DATA_HOME 标准兜底；缺省与 hub.json 同目录
    const base = process.env.RELAY_BOARD_REGISTRY_DIR ||
        process.env.XDG_DATA_HOME ||
        path.join(os.homedir(), ".local", "share");
    return path.join(base, "relay-board", "registered.json");
}
function isRelayProject(ppath) {
    return fs.existsSync(path.join(ppath, ".relay", "plan.json"));
}
export function regUpsertProject(projectPath, source = "auto") {
    // 项目自报：upsert 按 path 去重；非接力项目（无 .relay/plan.json）拒收
    const ppath = path.resolve(projectPath);
    if (!isRelayProject(ppath))
        return false;
    const rows = readJson(registeredPath(), []);
    const list = Array.isArray(rows)
        ? rows.filter((r) => r && typeof r === "object" && typeof r.path === "string")
        : [];
    const rest = list.filter((r) => r.path !== ppath);
    rest.push({ name: path.basename(ppath), path: ppath, source, at: st.nowIso() });
    fs.mkdirSync(path.dirname(registeredPath()), { recursive: true });
    fs.writeFileSync(registeredPath(), JSON.stringify(rest), "utf-8");
    return true;
}
export function regRemoveProject(projectPath) {
    // 面板手动清理：移除注册条目（项目下次调用工具会自动重新注册——自报语义使然）
    const ppath = path.resolve(projectPath);
    const rows = readJson(registeredPath(), []);
    const list = Array.isArray(rows) ? rows : [];
    const rest = list.filter((r) => r && r.path !== ppath);
    if (rest.length === list.length)
        return false;
    fs.mkdirSync(path.dirname(registeredPath()), { recursive: true });
    fs.writeFileSync(registeredPath(), JSON.stringify(rest), "utf-8");
    return true;
}
export function regListProjects() {
    // 陈旧自净：路径已无 .relay/plan.json 的条目不再出现（落盘保留，项目回迁即复活）
    const rows = readJson(registeredPath(), []);
    const list = Array.isArray(rows) ? rows : [];
    return list.filter((r) => r && typeof r.path === "string" && isRelayProject(r.path));
}
function loadBoardConfig(relayDir) {
    const parsed = readJson(path.join(relayDir, "config.json"), {});
    const b = parsed && typeof parsed === "object" ? parsed.board : null;
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
}
const scanCache = { data: null, at: 0 };
export function discoverProjects(relayDir) {
    // 扫描配置根目录下的 .relay/plan.json，返回 [{name, path, ...概要}]。结果按 name 去重
    const conf = loadBoardConfig(relayDir || st.relayDir());
    const roots = conf.scan_roots ||
        [path.join(os.homedir(), "projects")];
    const depth = Number.parseInt(String(conf.scan_depth ?? 3), 10) || 3;
    const found = new Map();
    const now = Date.now() / 1000;
    for (const rootRaw of roots) {
        const root = rootRaw.startsWith("~") ? path.join(os.homedir(), rootRaw.slice(1)) : rootRaw;
        const stack = [[root, 0]];
        while (stack.length) {
            const [cur, dep] = stack.pop();
            try {
                const planJson = path.join(cur, ".relay", "plan.json");
                if (fs.existsSync(planJson)) {
                    const name = path.basename(cur);
                    const dataPath = path.join(cur, ".relay", "board.json");
                    const overview = readJson(dataPath, {}) || {};
                    // 去重键用绝对路径：不同目录的同名项目都是独立卡片（0.12.0 前 name 键
                    // 会互相顶掉——同名遮蔽）
                    const entry = found.get(cur) || {
                        name, path: cur,
                        status: "-", stage: "-", percent: 0, done: 0, total: 0,
                        heartbeat_age: null, alert: false, mtime: 0,
                    };
                    entry.status = overview.status ?? "-";
                    entry.stage = overview.stage ?? "-";
                    entry.percent = overview.percent ?? 0;
                    entry.done = overview.done ?? 0;
                    entry.total = overview.total ?? 0;
                    entry.heartbeat_age = overview.heartbeat_age ?? null;
                    entry.alert = Boolean(overview.alert);
                    entry.mtime = fs.statSync(planJson).mtimeMs / 1000;
                    found.set(cur, entry);
                }
                if (dep >= depth)
                    continue;
                for (const entryName of fs.readdirSync(cur)) {
                    if (entryName.startsWith(".") || SCAN_SKIP.has(entryName))
                        continue;
                    const sub = path.join(cur, entryName);
                    try {
                        if (fs.statSync(sub).isDirectory())
                            stack.push([sub, dep + 1]);
                    }
                    catch {
                        continue;
                    }
                }
            }
            catch {
                continue;
            }
        }
    }
    const rows = [...found.values()].sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    scanCache.data = rows;
    scanCache.at = now;
    return rows;
}
export function discoverAllProjects(relayDir) {
    // 发现 = 扫描 ∪ 注册：扫描兜底 scan_roots 内的项目，注册覆盖任意目录的项目自报。
    // 去重键 = 绝对路径（0.12.0）：同名不同目录的项目互不遮蔽，注册条目不再被
    // 同名扫描项顶掉；同一路径扫描与注册并存时扫描优先（数据更全）。合并结果
    // 回写发现缓存（cachedProjects 消费）。
    const found = new Map();
    for (const r of discoverProjects(relayDir)) {
        found.set(String(r.path), { ...r, source: "scan" });
    }
    for (const r of regListProjects()) {
        if (found.has(String(r.path)))
            continue;
        const overview = readJson(path.join(r.path, ".relay", "board.json"), {}) || {};
        let mtime = 0;
        try {
            mtime = fs.statSync(path.join(r.path, ".relay", "plan.json")).mtimeMs / 1000;
        }
        catch {
            /* 不可达置底 */
        }
        found.set(String(r.path), {
            name: r.name,
            path: r.path,
            status: overview.status ?? "-",
            stage: overview.stage ?? "-",
            percent: overview.percent ?? 0,
            done: overview.done ?? 0,
            total: overview.total ?? 0,
            heartbeat_age: overview.heartbeat_age ?? null,
            alert: Boolean(overview.alert),
            mtime,
            source: r.source || "auto",
        });
    }
    const rows = [...found.values()].sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    scanCache.data = rows;
    scanCache.at = Date.now() / 1000;
    return rows;
}
function cachedProjects(relayDir, ttl = 10.0) {
    if (scanCache.data === null || Date.now() / 1000 - scanCache.at > ttl) {
        try {
            discoverAllProjects(relayDir);
        }
        catch {
            // 发现失败看板照常服务单项目
            scanCache.data = [];
            scanCache.at = Date.now() / 1000;
        }
    }
    return scanCache.data || [];
}
function procStartTicks(pid) {
    // /proc/<pid>/stat 第 22 字段 = 进程启动时刻（clock ticks），防 pid 复用误判
    try {
        const content = fs.readFileSync(`/proc/${pid}/stat`, "utf-8");
        const tail = content.slice(content.lastIndexOf(")") + 1).trim().split(/\s+/);
        return Number.parseInt(tail[19], 10);
    }
    catch {
        return null;
    }
}
function hubAlive(entry) {
    const pid = entry.pid;
    if (!pid)
        return false;
    const ticks = procStartTicks(Number.parseInt(String(pid), 10));
    return ticks !== null && ticks === entry.start_ticks;
}
export function hubRegistry() {
    const reg = readJson(registryPath(), {});
    if (reg && typeof reg === "object" && reg.pid && hubAlive(reg))
        return reg;
    return null;
}
function regWrite(reg) {
    const p = registryPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(reg), "utf-8");
}
// 守护子进程入口（relay_hub_daemon）使用
export function regWriteForDaemon(reg) {
    regWrite(reg);
}
export function regRemoveForDaemon() {
    try {
        fs.unlinkSync(registryPath());
    }
    catch {
        /* 本就没有 */
    }
}
function probePort(port) {
    // Node listen 默认 SO_REUSEADDR：重启后 TIME_WAIT 不占坑，端口稳定不漂移
    return new Promise((resolve) => {
        const s = net.createServer();
        s.once("error", () => resolve(false));
        s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
    });
}
async function pickPort() {
    const reg = hubRegistry();
    if (reg)
        return Number.parseInt(String(reg.port), 10);
    for (const port of PORT_RANGE) {
        if (await probePort(port))
            return port;
    }
    throw new Error("8770-8799 无可用端口");
}
function hubDaemonEntry() {
    // dist/src/relay_core/board.js → dist/src/relay_hub_daemon.js
    return path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "relay_hub_daemon.js");
}
export async function hubStart(relayDir) {
    // 守护化启动 Hub：独立子进程脱离会话（对齐 python 双 fork），写注册表；已存活则幂等返回
    const existing = hubRegistry();
    if (existing)
        return [existing, false];
    const port = await pickPort();
    const rdir = path.resolve(relayDir || st.relayDir());
    const child = spawn(process.execPath, [hubDaemonEntry(), String(port), rdir, registryPath()], {
        detached: true,
        stdio: "ignore",
    });
    child.unref();
    const deadline = Date.now() + 5000;
    let reg = hubRegistry();
    while (!reg && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
        reg = hubRegistry();
    }
    if (!reg)
        throw new Error("看板守护启动失败（未写注册表）");
    return [reg, true];
}
export function hubStop() {
    const reg = hubRegistry();
    if (!reg)
        return false;
    const pid = Number.parseInt(String(reg.pid), 10);
    try {
        process.kill(pid, "SIGTERM");
    }
    catch {
        /* 已退出 */
    }
    const deadline = Date.now() + 3000;
    while (hubAlive(reg) && Date.now() < deadline) {
        const busyEnd = Date.now() + 100;
        while (Date.now() < busyEnd) { /* busy-wait 100ms */ }
    }
    if (hubAlive(reg)) {
        try {
            process.kill(pid, "SIGKILL");
        }
        catch {
            /* 已退出 */
        }
    }
    try {
        fs.unlinkSync(registryPath());
    }
    catch {
        /* 本就没有 */
    }
    return true;
}
// --------------------------------------------------------------------------- #
// HTTP 服务（Hub 与单项目 serve）                                              #
// --------------------------------------------------------------------------- #
export function makeServer(host, port, relayDir) {
    // Hub HTTP 服务：/board.html 应用、/board.json?p=项目、/hub.json 总览、POST /api/stop 受控停机。
    // 受控停机：先回包再异步 close（python 版经非 handler 线程防死锁；Node 无此约束，语义一致）。
    const appHtml = renderHtml(collect(relayDir));
    const srv = http.createServer((req, res) => {
        const u = new URL(req.url || "/", "http://localhost");
        const send = (code, body, ctype = "application/json; charset=utf-8") => {
            const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, "utf-8");
            res.writeHead(code, {
                "Content-Type": ctype,
                "Content-Length": buf.length,
                "Cache-Control": "no-store",
            });
            res.end(buf);
        };
        const name = u.pathname.replace(/\/+$/, "") || "/";
        if (name === "/api/stop" && req.method === "POST") {
            // 受控停机：只停看板页面服务，任务与账本不受影响；退出时清注册表
            send(200, '{"ok":true}');
            setTimeout(() => {
                srv.close();
                try {
                    fs.unlinkSync(registryPath());
                }
                catch {
                    /* 本就没有 */
                }
            }, 0);
            return;
        }
        if (name === "/api/unregister" && req.method === "POST") {
            // 面板手动清理注册条目（source=scan 的扫描条目无注册可删 → ok=false）
            let body = "";
            req.on("data", (c) => (body += c));
            req.on("end", () => {
                let target = "";
                try {
                    target = String(JSON.parse(body || "{}").path || "");
                }
                catch {
                    /* 非法 body 按空处理 */
                }
                send(200, pyJson({ ok: target ? regRemoveProject(target) : false }));
            });
            return;
        }
        if (name === "/" || name === "/index.html" || name === "/board.html") {
            send(200, appHtml, "text/html; charset=utf-8");
        }
        else if (name === "/hub.json") {
            const rows = [];
            for (const r of cachedProjects(relayDir)) {
                try {
                    // 总览活取数：项目卡显示实时阶段/进度而非发现时的快照
                    const d = collect(path.join(r.path, ".relay"));
                    rows.push({
                        ...r,
                        status: d.status ?? "-",
                        stage: d.stage ?? "-",
                        percent: d.percent ?? 0,
                        done: d.done ?? 0,
                        total: d.total ?? 0,
                        heartbeat_age: d.heartbeat_age ?? null,
                        alert: Boolean(d.alert),
                    });
                }
                catch {
                    rows.push(r); // 单项目读失败不拖垮总览
                }
            }
            send(200, pyJson({ projects: rows }));
        }
        else if (name === "/board.json") {
            const pname = u.searchParams.get("p") || "";
            let target;
            if (pname) {
                const proj = cachedProjects(relayDir).find((r) => r.name === pname);
                target = proj ? path.join(proj.path, ".relay") : null;
            }
            else {
                target = relayDir; // 无 p 参数 = Hub 所属项目自身
            }
            if (!target) {
                send(404, '{"error":"project not found"}');
                return;
            }
            send(200, renderJson(collect(target)));
        }
        else {
            send(404, "not found");
        }
    });
    return srv;
}
export function serveSingle(host, port, relayDir) {
    // 旧式单项目前台服务（board serve，测试/手动用）：白名单 board 三件
    const allowed = new Set(["board.html", "board.json", "board.md"]);
    const srv = http.createServer((req, res) => {
        const fname = path.basename((req.url || "/").split("?")[0]);
        if (!allowed.has(fname)) {
            res.writeHead(404);
            res.end();
            return;
        }
        const p = path.join(relayDir, fname);
        if (!fs.existsSync(p) || !fs.statSync(p).isFile()) {
            res.writeHead(404);
            res.end();
            return;
        }
        const body = fs.readFileSync(p);
        const ctype = fname.endsWith(".json") ? "application/json"
            : fname.endsWith(".html") ? "text/html" : "text/plain";
        res.writeHead(200, {
            "Content-Type": `${ctype}; charset=utf-8`,
            "Content-Length": body.length,
            "Cache-Control": "no-store",
        });
        res.end(body);
    });
    srv.listen(port, host);
    return srv;
}
export function render(relayDir) {
    // 渲染 board.md + board.html + board.json；返回 [md 路径, html 路径]
    const d = relayDir || st.relayDir();
    const data = collect(d);
    const mdPath = path.join(d, "board.md");
    const htmlPath = path.join(d, "board.html");
    st.atomicWrite(mdPath, renderMd(data));
    st.atomicWrite(htmlPath, renderHtml(data));
    st.atomicWrite(path.join(d, "board.json"), renderJson(data));
    return [mdPath, htmlPath];
}
export function refresh() {
    // 脚本侧触发用：永不抛异常（看板失败不得阻断结算/门禁）
    try {
        return render();
    }
    catch {
        return null;
    }
}
