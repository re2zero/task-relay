// watchdog —— L2 外环监护人：心跳判据、休眠免疫、重拉链条、ALERT 与 systemd 安装。
//
// 判据全部是确定性信号（design 铁律）：
// - 计划未完成：plan.json 有任务且非全 done，无 RELAY:EXIT，state 非 done；
// - 门禁已过：账本 stage=clarify/design/plan（未过门2）不拉链，run 会拒跑；
// - 链没在跑：``.relay/chain.lock`` 无存活持有者（runner 活着时持该锁）；
// - 心跳超龄：``.relay/heartbeat`` 的 mtime 超过 ``watchdog.heartbeat_stale_secs``
//   （缺省 600s；文件缺失视为无限超龄）。
//
// 三者同时成立才拉链。拉链计数写入账本 ``budget.used_restarts``（跨检查/跨链
// 持久）；若期间任务状态有进展则计数清零，连续重启且无进展超过
// ``budget.max_restarts`` → 写 ``.relay/ALERT.md`` 停手，等人工处置。
//
// 休眠免疫：``/proc/uptime`` 增量显著小于墙钟增量（系统睡过）→ 本轮跳过判定，
// 只更新采样；否则睡眠唤醒后的「心跳超龄」会误判成链条死亡。
//
// 安装：systemd user timer（缺省 5 分钟）+ ``loginctl enable-linger`` 提示；
// 无 systemd（容器/WSL1）退化为打印 crontab 行（不自动改用户 crontab）。
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as board from "./board.js";
import * as plan from "./plan.js";
import * as st from "./state.js";
export const WATCHDOG_STATE = "watchdog.json";
export const WATCHDOG_LOG = "watchdog.log";
export const CHECK_INTERVAL_DEFAULT = 300; // systemd timer 周期（秒），design §0 约定 5min
export const HEARTBEAT_STALE_DEFAULT = 600; // 心跳超龄阈值（秒）
export const SLEEP_SKIP_DEFAULT = 60; // 墙钟与 uptime 增量差超过此值视为系统睡过
export const LAUNCH_ARGS_DEFAULT = ["run", "--max", "8"];
export const USAGE = "用法：watchdog <check|install|uninstall|status|reset> [--dry-run]\n" +
    "  check        单次判定：计划未完 && 门禁已过 && 链锁空闲 && 心跳超龄 → 拉起链条\n" +
    "  install      安装 systemd user timer（5min；无 systemd 打印 crontab 行）\n" +
    "  uninstall    停用并移除 timer\n" +
    "  status       查看心跳/链锁/重启计数/ALERT/定时器安装状态\n" +
    "  reset        清 ALERT.md 与重启计数（人工修复之后用）";
// --------------------------------------------------------------------------- #
// 配置与路径                                                                   #
// --------------------------------------------------------------------------- #
function cfg() {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(st.relayDir(), "config.json"), "utf-8"));
        const wd = parsed && typeof parsed === "object" ? parsed.watchdog : null;
        return wd && typeof wd === "object" && !Array.isArray(wd) ? wd : {};
    }
    catch {
        return {};
    }
}
function number(value, dflt, minimum = 0) {
    const n = Number(value);
    if (!Number.isFinite(n))
        return dflt;
    return n >= minimum ? n : dflt;
}
function heartbeatStaleSecs(c = cfg()) {
    return number(c.heartbeat_stale_secs, HEARTBEAT_STALE_DEFAULT);
}
function sleepSkipSecs(c = cfg()) {
    return number(c.sleep_skip_secs, SLEEP_SKIP_DEFAULT);
}
function launchArgs(c = cfg()) {
    const raw = c.launch_args;
    if (Array.isArray(raw) && raw.length && raw.every((x) => typeof x === "string")) {
        return [...raw];
    }
    return [...LAUNCH_ARGS_DEFAULT];
}
function heartbeatPath() {
    return path.join(st.relayDir(), "heartbeat");
}
function alertPath() {
    return path.join(st.relayDir(), "ALERT.md");
}
export function heartbeatAge(now) {
    // 心跳 mtime 距今秒数；文件不存在返回 null（视为无限超龄）
    try {
        const mtime = fs.statSync(heartbeatPath()).mtimeMs / 1000;
        return Math.max(0, Math.floor((now ?? Date.now() / 1000) - mtime));
    }
    catch {
        return null;
    }
}
function readUptime() {
    // Linux 的系统运行秒数；不可用平台返回 null（不做休眠判定）
    try {
        return Number.parseFloat(fs.readFileSync("/proc/uptime", "utf-8").split(" ")[0]);
    }
    catch {
        return null;
    }
}
export function slept(prevUptime, prevWall, uptime, wall, tolerance) {
    // 墙钟增量 - uptime 增量 > 容差 → 期间系统睡过（纯函数，便于单测）
    if (prevUptime === null || prevWall === null || uptime === null || wall === null)
        return false;
    const wallDelta = wall - prevWall;
    const upDelta = uptime - prevUptime;
    if (wallDelta <= 0)
        return false;
    return wallDelta - upDelta > tolerance;
}
// --------------------------------------------------------------------------- #
// 持久化：watchdog.json / 日志 / 账本计数                                      #
// --------------------------------------------------------------------------- #
function loadWdState() {
    try {
        const data = JSON.parse(fs.readFileSync(path.join(st.relayDir(), WATCHDOG_STATE), "utf-8"));
        return data && typeof data === "object" && !Array.isArray(data) ? data : {};
    }
    catch {
        return {};
    }
}
function saveWdState(data) {
    try {
        st.atomicWrite(path.join(st.relayDir(), WATCHDOG_STATE), JSON.stringify(data, null, 2) + "\n");
    }
    catch {
        /* 写不进不阻断 */
    }
}
function log(msg) {
    const p = path.join(st.relayDir(), WATCHDOG_LOG);
    try {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.appendFileSync(p, `${st.nowIso()} [watchdog] ${msg}\n`, "utf-8");
    }
    catch {
        /* 日志失败不阻断 */
    }
}
function limits(doc) {
    // [used_restarts, max_restarts]；坏值回退缺省
    const b = (doc?.budget || {});
    const dflt = plan.DEFAULT_BUDGET.max_restarts;
    const cap = Number.parseInt(String(b.max_restarts ?? dflt), 10) || dflt;
    const used = Number.parseInt(String(b.used_restarts ?? 0), 10) || 0;
    return [Math.max(0, used), Math.max(0, cap)];
}
function resetRestarts() {
    return plan.updatePlan((doc) => {
        if (!doc)
            return 0;
        if (!doc.budget)
            doc.budget = {};
        doc.budget.used_restarts = 0;
        return 0;
    });
}
function bumpRestarts() {
    // 锁内 +1，返回 [used, cap]；无账本返回 null
    return plan.updatePlan((doc) => {
        if (!doc)
            return null;
        if (!doc.budget)
            doc.budget = {};
        doc.budget.used_restarts = (Number.parseInt(String(doc.budget.used_restarts ?? 0), 10) || 0) + 1;
        const cap = Number.parseInt(String(doc.budget.max_restarts ?? plan.DEFAULT_BUDGET.max_restarts), 10) ||
            plan.DEFAULT_BUDGET.max_restarts;
        return [doc.budget.used_restarts, Math.max(0, cap)];
    });
}
function fingerprint(doc) {
    // 进展指纹：只看任务状态（租约/时间戳不算进展）
    const tasks = {};
    for (const t of doc.tasks || [])
        tasks[t.id] = t.status;
    const sorted = {};
    for (const k of Object.keys(tasks).sort())
        sorted[k] = tasks[k];
    return JSON.stringify(sorted);
}
// --------------------------------------------------------------------------- #
// 计划与链锁判据                                                               #
// --------------------------------------------------------------------------- //
function exitMarker() {
    try {
        return fs.readFileSync(path.join(st.relayDir(), "PLAN.md"), "utf-8").includes("<!-- RELAY:EXIT -->");
    }
    catch {
        return false;
    }
}
function stateDone() {
    try {
        return st.loadState().status === "done";
    }
    catch {
        return false;
    }
}
export function planStatus() {
    const doc = plan.loadPlan();
    if (!doc)
        return [null, "noplan"];
    const tasks = (doc.tasks || []).filter((t) => t && typeof t === "object");
    if (!tasks.length)
        return [doc, "notasks"];
    if (tasks.every((t) => t.status === "done"))
        return [doc, "done"];
    if (exitMarker() || stateDone())
        return [doc, "done"];
    return [doc, "active"];
}
export function chainBusy() {
    // chain.lock 是否被存活进程持有（runner 活着）。等价 python 的「拿不到 flock 即忙」
    return st.lockAlive("chain.lock");
}
// watchdog 检查防重叠（cron 可能重入；systemd oneshot 自身不重叠）
function acquireCheckLock() {
    return st.tryFileLock("watchdog.lock");
}
function releaseCheckLock() {
    st.releaseFileLock("watchdog.lock");
}
// --------------------------------------------------------------------------- #
// 动作：拉起链条 / ALERT                                                       #
// --------------------------------------------------------------------------- #
export function relayEntry() {
    // dist/src/relay_core/watchdog.js → dist/src/relay.js（与 python 版 _relay_py 同构）
    return path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "relay.js");
}
export function spawnChain(args, logName = WATCHDOG_LOG) {
    // nohup 等价：脱离当前进程组拉起一条独立 runner 链（detached）。watchdog 重拉
    // 与 handoff 代码级拉链共用——通道钉死在代码层，不再依赖会话内模型照文案执行。
    // 注意：调用前必须确认 chain.lock 空闲（chainBusy() 为 false）——runner 会自己
    // 抢同一文件，父进程还持锁会导致子进程判「已有链在跑」直接退出。
    const relayJs = relayEntry();
    const logPath = path.join(st.relayDir(), logName);
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const logf = fs.openSync(logPath, "a");
    try {
        fs.writeSync(logf, `\n--- ${st.nowIso()} 拉起链条：${process.execPath} ${relayJs} ` +
            `${args.join(" ")}（cwd=${st.projectRoot()}）\n`);
        const child = spawn(process.execPath, [relayJs, ...args], {
            cwd: st.projectRoot(),
            detached: true,
            stdio: ["ignore", logf, logf],
        });
        child.unref();
        return child.pid;
    }
    finally {
        fs.closeSync(logf);
    }
}
function writeAlert(doc, used, cap, age) {
    // 无人介入信号：文件存在即告警；看板会高亮显示
    const tasks = doc.tasks || [];
    const done = tasks.filter((t) => t.status === "done").length;
    const ageTxt = age === null ? "缺失" : `${age}s 前`;
    const text = `# ALERT：无人值守链连续重启仍无进展

- 时间：${st.nowIso()}
- 项目：${st.projectRoot()}
- 心跳：${ageTxt}（阈值见 \`.relay/config.json\` 的 \`watchdog.heartbeat_stale_secs\`）
- 重启：已连续重启 ${used} 次，已达 \`budget.max_restarts=${cap}\` 上限
- 进度：${done}/${tasks.length} done · 阶段 ${doc.stage || "-"}
- 日志：\`.relay/${WATCHDOG_LOG}\`、\`.relay/runs.jsonl\`、最新交接 \`.relay/journal/\`

处置步骤：
1. 看 \`.relay/${WATCHDOG_LOG}\` 尾部与 \`.relay/runs.jsonl\`，定位链条死因
   （模型/网络/权限/预算耗尽/任务全 blocked 等）。
2. 修复后清账并重置计数：
   \`node relay.js watchdog reset\`（会删本文件与 \`budget.used_restarts\`）。
3. 手动或有闲时重新拉起：\`node relay.js run --max 8\`
   （watchdog 下一次检查也会拉起，重置后额度恢复）。

权限提示：ZCode 无项目级权限配置文件，无人值守会话默认 yolo；
若宿主要求逐工具确认，链会停在授权上——用 CLI \`--mode\` 或会话内 \`/mode\` 调整。
`;
    try {
        st.atomicWrite(alertPath(), text);
    }
    catch {
        /* 写告警失败不阻断 */
    }
}
// --------------------------------------------------------------------------- #
// check：单次判定                                                              #
// --------------------------------------------------------------------------- //
function result(action, message) {
    return { action, message };
}
export async function checkOnce(opts = {}) {
    // 单次判定（纯确定性信号）。返回 {action, message}。
    // action ∈ overlap|noplan|notasks|done|slept|busy|idle|restart|alert|dry-run|error。
    // spawn/nowWall/nowUptime 供测试注入，生产走缺省。
    // 0.13 自愈：每拍顺带幂等拉起看板守护（死亡后的守护在此复活，无需等 MCP 重载）。
    // RELAY_NO_HUB=1 逃生门：测试/嵌入式场景不碰全局注册表。
    try {
        if (process.env.RELAY_NO_HUB !== "1")
            await board.hubStart();
    }
    catch {
        /* 拉起失败不阻断判定（端口被占/依赖缺失等，下拍再试） */
    }
    const nowWall = opts.nowWall ?? Date.now() / 1000;
    const [doc, kind] = planStatus();
    if (kind === "noplan")
        return result("noplan", "无任务账本（plan.json），watchdog 不动作");
    if (kind === "notasks")
        return result("notasks", "任务账本为空，watchdog 不动作");
    if (kind === "done") {
        return result("done", "计划已完成（全 done 或已写 RELAY:EXIT），watchdog 不动作");
    }
    // 门禁判据：账本未过门2（clarify/design/plan 阶段）不拉链——run 会拒跑，
    // 拉了只会空转烧重启计数（烧满误报 ALERT）
    const gateMsg = plan.gateBlocked(doc);
    if (gateMsg) {
        return result("gated", `无人值守不启动：${gateMsg}`);
    }
    if (!acquireCheckLock()) {
        return result("overlap", "上一次 watchdog 检查尚未结束，本次跳过");
    }
    try {
        const conf = cfg();
        const tolerance = sleepSkipSecs(conf);
        const wdState = loadWdState();
        const uptime = opts.nowUptime === undefined || opts.nowUptime === null
            ? readUptime()
            : opts.nowUptime;
        const prevUptime = wdState.last_uptime ?? null;
        const prevWall = wdState.last_wall ?? null;
        const sleptFlag = slept(prevUptime, prevWall, uptime, nowWall, tolerance);
        let sleptDelta = 0;
        if (sleptFlag && prevWall !== null && uptime !== null && prevUptime !== null) {
            sleptDelta = (nowWall - prevWall) - (uptime - prevUptime);
        }
        if (!opts.dryRun) {
            wdState.last_uptime = uptime;
            wdState.last_wall = nowWall;
            wdState.last_check = st.nowIso();
            wdState.checks = (Number.parseInt(String(wdState.checks ?? 0), 10) || 0) + 1;
            if (!("progress_fp" in wdState))
                wdState.progress_fp = fingerprint(doc);
        }
        if (sleptFlag) {
            wdState.last_action = "slept";
            if (!opts.dryRun) {
                saveWdState(wdState);
                log(`休眠免疫：墙钟增量比 uptime 多 ${sleptDelta.toFixed(0)}s——本轮跳过判定`);
            }
            return result("slept", "系统休眠过（uptime 增量 < 墙钟增量），本轮跳过判定");
        }
        const busy = chainBusy();
        const age = heartbeatAge(nowWall);
        const stale = heartbeatStaleSecs(conf);
        const ageTxt = age === null ? "缺失" : `${age}s`;
        if (busy) {
            wdState.last_action = "busy";
            if (!opts.dryRun)
                saveWdState(wdState);
            return result("busy", `链条在运行（chain.lock 被占，心跳 ${ageTxt}），不动作`);
        }
        if (age !== null && age < stale) {
            wdState.last_action = "idle";
            if (!opts.dryRun)
                saveWdState(wdState);
            return result("idle", `心跳新鲜（${ageTxt} < ${stale}s），不动作`);
        }
        // —— 链条不在跑且心跳超龄：进入重启决策 —— //
        const fp = fingerprint(doc);
        let [used, cap] = limits(doc);
        const prevFp = wdState.progress_fp ?? null;
        const progressed = prevFp !== null && fp !== prevFp;
        if (progressed && used) {
            const oldUsed = used;
            used = await resetRestarts();
            log(`检测到计划有进展（任务状态变化），重启计数清零（${oldUsed} → ${used}）`);
        }
        if (!opts.dryRun)
            wdState.progress_fp = fp;
        if (used >= cap) {
            wdState.last_action = "alert";
            if (!opts.dryRun) {
                saveWdState(wdState);
                if (fs.existsSync(alertPath())) {
                    log(`心跳仍超龄（${ageTxt}）且重启额度已用尽（${used}/${cap}），` +
                        "ALERT.md 已存在，等待人工处置");
                }
                else {
                    writeAlert(doc, used, cap, age);
                    log(`心跳超龄（${ageTxt}）且连续重启 ${used} 次 > max_restarts=${cap}` +
                        "——已写 ALERT.md 并停手");
                }
                board.refresh();
            }
            return result("alert", `心跳超龄（${ageTxt}）且重启额度用尽（${used}/${cap}）` +
                "——已写 ALERT.md，停手等人工处置");
        }
        const args = launchArgs(conf);
        if (opts.dryRun) {
            return result("dry-run", `心跳超龄（${ageTxt}）→ 将拉起链条（${used + 1}/${cap}）：` +
                `relay.js ${args.join(" ")}`);
        }
        const doSpawn = opts.spawn || spawnChain;
        const bumped = await bumpRestarts();
        const [used2, cap2] = bumped ? bumped : [used + 1, cap];
        wdState.last_action = "restart";
        saveWdState(wdState);
        try {
            const pid = doSpawn(args);
            log(`心跳超龄（${ageTxt}）且链未运行 → 已拉起链条` +
                `（第 ${used2}/${cap2} 次重启，pid=${pid}）：relay.js ${args.join(" ")}`);
            const res = result("restart", `心跳超龄（${ageTxt}）→ 已拉起链条` +
                `（第 ${used2}/${cap2} 次重启，pid=${pid}）`);
            board.refresh();
            return res;
        }
        catch (err) {
            log(`拉起链条失败：${err?.message || err}（已计第 ${used2}/${cap2} 次重启）`);
            board.refresh();
            return result("error", `拉起链条失败：${err?.message || err}` +
                `（已计第 ${used2}/${cap2} 次重启，下次检查重试）`);
        }
    }
    finally {
        releaseCheckLock();
    }
}
export async function cmdCheck(argv, _ctx) {
    const dry = argv.includes("--dry-run");
    const res = await checkOnce({ dryRun: dry });
    const prefix = dry ? "[watchdog]（dry-run）" : "[watchdog]";
    console.log(`${prefix} ${res.message}`);
    return 0;
}
// --------------------------------------------------------------------------- #
// 安装：systemd user timer / crontab 退化                                      #
// --------------------------------------------------------------------------- #
function systemdDir() {
    const override = process.env.SESSION_RELAY_SYSTEMD_DIR;
    if (override)
        return override;
    const base = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
    return path.join(base, "systemd", "user");
}
export function unitBase() {
    const root = path.resolve(st.projectRoot());
    const slug = path.basename(root).replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "project";
    const digest = createHash("sha1").update(root, "utf-8").digest("hex").slice(0, 8);
    return `session-relay-watchdog-${slug}-${digest}`;
}
function sdQuote(value) {
    // systemd 单元里的路径/参数引用：% 转义，含空白/引号时加双引号
    let v = String(value).replaceAll("%", "%%");
    if (/[\t "'\\]/.test(v)) {
        v = '"' + v.replaceAll("\\", "\\\\").replaceAll('"', '\\"') + '"';
    }
    return v;
}
function duration(secs) {
    const s = Math.floor(secs);
    if (s >= 60 && s % 60 === 0)
        return `${Math.floor(s / 60)}min`;
    return `${s}s`;
}
export function which(bin) {
    if (!process.env.PATH)
        return null;
    for (const dir of process.env.PATH.split(path.delimiter)) {
        if (!dir)
            continue;
        const cand = path.join(dir, bin);
        try {
            fs.accessSync(cand, fs.constants.X_OK);
            return cand;
        }
        catch {
            /* 不在此目录 */
        }
    }
    return null;
}
function servicePath(c) {
    // unit 的 PATH：显式覆写 > 自动探测 node 目录 + 标准路径。
    // systemd user manager 的 PATH 通常不含 nvm/volta 等用户态 node 目录；而
    // runner 的 zcode 预设要调 ``node zcode.cjs``。install 时在能解析 node 的
    // shell 里跑即可自动带进去；解析不到时用 ``watchdog.service_path`` 显式指定。
    const override = c.service_path;
    if (typeof override === "string" && override.trim())
        return override.trim();
    const parts = [];
    const node = which("node");
    if (node)
        parts.push(path.dirname(node));
    for (const d of ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]) {
        if (!parts.includes(d))
            parts.push(d);
    }
    return parts.join(path.delimiter);
}
export function unitFiles() {
    // [service_path, service_text, timer_path, timer_text]
    const conf = cfg();
    const interval = number(conf.check_interval_secs, CHECK_INTERVAL_DEFAULT, 1);
    const root = path.resolve(st.projectRoot());
    const py = sdQuote(process.execPath);
    const relay = sdQuote(relayEntry());
    const base = unitBase();
    const service = `# 由 relay.js watchdog install 生成（项目：${root}）
[Unit]
Description=session-relay watchdog（${root}）
After=default.target

[Service]
Type=oneshot
WorkingDirectory=${sdQuote(root)}
Environment=${sdQuote("ZCODE_PROJECT_DIR=" + root)}
Environment=${sdQuote("PATH=" + servicePath(conf))}
ExecStart=${py} ${relay} watchdog check
`;
    const timer = `# 由 relay.js watchdog install 生成（项目：${root}）
[Unit]
Description=session-relay watchdog timer（${root}）

[Timer]
OnBootSec=2min
OnUnitActiveSec=${duration(interval)}
AccuracySec=30s

[Install]
WantedBy=timers.target
`;
    const d = systemdDir();
    return [path.join(d, base + ".service"), service, path.join(d, base + ".timer"), timer];
}
function systemdAvailable() {
    return which("systemctl") !== null;
}
function cronMinutes() {
    // crontab 分钟步长：缺省 5；配置周期换算后夹在 1..59
    const secs = number(cfg().check_interval_secs, CHECK_INTERVAL_DEFAULT, 1);
    return Math.max(1, Math.min(59, Math.floor(secs / 60) || 1));
}
function shellQuote(v) {
    // POSIX 单引号转义
    return "'" + v.replaceAll("'", "'\"'\"'") + "'";
}
function cronLine() {
    const root = path.resolve(st.projectRoot());
    return `*/${cronMinutes()} * * * * cd ${shellQuote(root)} && ` +
        `${shellQuote(process.execPath)} ${shellQuote(relayEntry())} ` +
        `watchdog check >> .relay/${WATCHDOG_LOG} 2>&1`;
}
function lingerHint() {
    const user = process.env.USER || os.userInfo().username;
    try {
        const r = spawnSync("loginctl", ["show-user", user, "-p", "Linger"], {
            encoding: "utf-8", timeout: 5000,
        });
        if (r.status === 0 && (r.stdout || "").includes("Linger=yes")) {
            return `linger 已启用（${user}）：关机后定时器仍可运行。`;
        }
    }
    catch {
        /* 查不到就给提示 */
    }
    return `提示：要让定时器在无人登录时也运行，执行一次：loginctl enable-linger ${user}`;
}
function systemctl(...args) {
    const r = spawnSync("systemctl", ["--user", ...args], { encoding: "utf-8" });
    return { status: r.status, stderr: r.stderr || "" };
}
export async function cmdInstall(argv, _ctx) {
    const dry = argv.includes("--dry-run");
    const [serviceP, serviceText, timerP, timerText] = unitFiles();
    if (dry) {
        console.log(`watchdog 安装（dry-run，不写盘不启服务）：
--- ${serviceP}
${serviceText}
--- ${timerP}
${timerText}
启用：systemctl --user daemon-reload && systemctl --user enable --now ${path.basename(timerP)}
${lingerHint()}`);
        return 0;
    }
    if (!systemdAvailable()) {
        console.log(`未找到 systemctl：本机无法安装 systemd user timer。
退化为 crontab（手动添加一行，或容器/WSL1 用宿主调度）：
  ${cronLine()}
提示：crontab 周期固定为 5 分钟时无需 systemd；日志走 .relay/${WATCHDOG_LOG}。`);
        return 1;
    }
    fs.mkdirSync(path.dirname(timerP), { recursive: true });
    st.atomicWrite(serviceP, serviceText);
    st.atomicWrite(timerP, timerText);
    const reloadR = systemctl("daemon-reload");
    const enableR = systemctl("enable", "--now", path.basename(timerP));
    if (reloadR.status !== 0 || enableR.status !== 0) {
        const err = (enableR.stderr || reloadR.stderr || "").trim();
        console.log(`systemd user timer 安装失败：${err || "未知错误"}
已写入单元文件：
  ${serviceP}
  ${timerP}
可手动启用：systemctl --user daemon-reload && systemctl --user enable --now ${path.basename(timerP)}
无 systemd 时退化为 crontab：
  ${cronLine()}`);
        return 1;
    }
    console.log(`watchdog 已安装并启用：
  单元：${path.basename(serviceP)} / ${path.basename(timerP)}
  周期：${duration(number(cfg().check_interval_secs, CHECK_INTERVAL_DEFAULT, 1))}
  日志：.relay/${WATCHDOG_LOG}
${lingerHint()}`);
    return 0;
}
export async function cmdUninstall(argv, _ctx) {
    const [serviceP, , timerP] = unitFiles();
    let stopped = false;
    if (systemdAvailable()) {
        const r = systemctl("disable", "--now", path.basename(timerP));
        stopped = r.status === 0;
        if (stopped)
            systemctl("daemon-reload");
    }
    const removed = [];
    for (const p of [timerP, serviceP]) {
        try {
            fs.unlinkSync(p);
            removed.push(p);
        }
        catch {
            /* 本就未装 */
        }
    }
    console.log(`watchdog 已卸载${stopped ? "（timer 已停用）" : ""}。
移除文件：${removed.length ? removed.join(", ") : "（无，可能本就未安装）"}
若曾退化用 crontab，请手动删除对应行（crontab -e）：
  ${cronLine()}`);
    return 0;
}
export async function cmdStatus(argv, _ctx) {
    const [doc, kind] = planStatus();
    const [used, cap] = doc ? limits(doc) : [0, 0];
    const age = heartbeatAge();
    const ageTxt = age === null ? "缺失" : `${age}s 前`;
    const wdState = loadWdState();
    const [, , timerP] = unitFiles();
    const timerState = fs.existsSync(timerP) ? "已安装" : "未安装";
    const alert = fs.existsSync(alertPath()) ? "存在（需人工处置）" : "无";
    const kindTxt = { noplan: "无任务账本", notasks: "账本为空", done: "已完成", active: "进行中" }[kind] || kind;
    console.log(`watchdog 状态：
- 计划：${kindTxt}（重启计数 ${used}/${cap}）
- 链锁：${chainBusy() ? "被占用（链条在跑）" : "空闲"}
- 心跳：${ageTxt}（阈值 ${heartbeatStaleSecs()}s）
- 上次检查：${wdState.last_check || "-"}（动作 ${wdState.last_action || "-"}，共 ${wdState.checks ?? 0} 次）
- ALERT：${alert}
- 定时器：${timerState}  ${timerP}
- 日志：.relay/${WATCHDOG_LOG}`);
    return 0;
}
export async function cmdReset(argv, _ctx) {
    // 人工修复后清 ALERT 与重启计数（并丢弃 watchdog 采样，重新开始判活）
    const removed = [];
    for (const name of ["ALERT.md", WATCHDOG_STATE]) {
        const p = path.join(st.relayDir(), name);
        try {
            fs.unlinkSync(p);
            removed.push(name);
        }
        catch {
            /* 本就没有 */
        }
    }
    const used = await resetRestarts();
    log("人工 reset：已清 ALERT/重启计数/watchdog 采样");
    console.log(`watchdog 已重置：删除 ${removed.length ? removed.join(", ") : "（无文件）"}，` +
        `budget.used_restarts=${used}。下一次检查将重新判活。`);
    board.refresh();
    return 0;
}
const CMD_DISPATCH = {
    check: cmdCheck,
    install: cmdInstall,
    uninstall: cmdUninstall,
    status: cmdStatus,
    reset: cmdReset,
};
export class UsageError extends Error {
}
export async function cmdWatchdog(argv, ctx) {
    if (!argv.length || ["-h", "--help", "help"].includes(argv[0])) {
        console.log(USAGE);
        return 0;
    }
    const sub = argv[0];
    if (!(sub in CMD_DISPATCH)) {
        // python 版 sys.exit(USAGE)：CLI 入口捕获 UsageError → stderr + 退出非零
        throw new UsageError(USAGE);
    }
    return CMD_DISPATCH[sub](argv.slice(1), ctx);
}
