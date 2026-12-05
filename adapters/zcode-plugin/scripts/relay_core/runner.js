// runner —— 无人值守执行闭环：轮循开无头会话，认领 → 执行 → 验收 → 熔断。
//
// 与交互式接力（会话内交接）共享同一任务账本。runner 给子会话注入
// RELAY_NO_AUTO=1（排程权归 runner，防双链）与 RELAY_HEADLESS=1（简报按无头
// 能力降级：无 ToolSearch/跨会话读取工具，接力只走交接文件）。
//
// --lanes N 可同时派 N 个无头会话并行认领不同任务；任务互斥由账本租约
// （tryClaim CAS）保证——文件域冲突要在规划期用 depends 表达。
// 链锁 .relay/chain.lock 保证全机同时只有一条 runner 链（防双链失控）。
//
// L1 自愈（T3）：
// - 轮级超时：每轮每个子会话 wait(timeout)，超时杀整个进程组；默认 30m，
//   `.relay/config.json` 的 ``runner.round_timeout_secs`` 覆盖。
// - 崩溃分离计数：超时/异常终止记入任务 ``crash_count``，与无进展
//   熔断（stall）各算各的——崩溃轮不推进 stall；连续崩溃轮退避 30s→2m→5m
//   （``runner.backoff_secs`` 覆盖），单任务累计崩溃 >2 → blocked + 后续轮绕行。
// - 心跳：每轮结束 touch ``.relay/heartbeat``（L2 watchdog 的确定性判据）。
// - 预算熔断：每轮在账本 ``budget.used_rounds`` 记一次消耗（跨链持久，watchdog
//   重启不清零）；``used_rounds >= budget.max_rounds`` → EXIT_BUDGET，优先于
//   stall 熔断判定。
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as audit from "./audit.js";
import * as board from "./board.js";
import * as constitution from "./constitution.js";
import * as plan from "./plan.js";
import { PyFloat, pyJson } from "./pyjson.js";
import * as st from "./state.js";
export const ROUND_PROMPT_DEFAULT = "先读 .relay/PLAN.md 与 .relay/journal/ 下最新交接文档，按项目接力协议继续推进当前里程碑；" +
    "完成一个里程碑或判断上下文将满时，立即执行交接三步（更新 PLAN.md、写 HANDOFF 交接文档、登记）。" +
    "本会话结束前必须完成交接三步。若计划已全部完成：在 .relay/PLAN.md 顶部另起一行写入退出标记" +
    "（HTML 注释内写 RELAY:EXIT，形如 <!-- RELAY:EXIT -->），并把 .relay/state.json 的 status 置为 done" +
    "（或运行 relay.js complete）。" +
    "注意：任务结算（task verify / task done）由 runner 在本会话退出后自动执行——" +
    "不要自行运行 task verify 或 task done 声称完成，把证据留在产出与日志里即可。";
// 无头开新会话贴提示词的预设（与各宿主 profile 的 headless_cmd 一致）
export const PRESETS = {
    // --mode yolo 显式钉死全权：--prompt 虽默认 yolo，但环境策略/版本演进可能变。
    // --surface terminal：从桌面会话内拉链时，无头会话缺省被接管的 desktop surface
    // 管权限——yolo 被无视仍弹授权（dtk-gpui 实弹踩中，公子被迫点授权）；terminal
    // 面权限由 CLI 自判，yolo 生效免授权。代价：会话不上界面列表——接力过程透明度
    // 由看板（泳道/心跳/轮次）+ runs.jsonl + journal 承担。
    zcode: 'node "${ZCODE_CLI:-/opt/ZCode/resources/glm/zcode.cjs}" -p "{prompt}" --mode yolo --surface terminal --cwd "{cwd}"',
    claude: 'cd "{cwd}" && "${CLAUDE_BIN:-claude}" -p "{prompt}"',
    bitfun: 'cd "{cwd}" && "${BITFUN_BIN:-openbitfun}" exec "{prompt}" --auto',
};
export const RUN_USAGE = "用法：run [--max N] [--lanes N] [--agent zcode|claude|bitfun|custom] [--once] " +
    "[--lease 分钟] [--fuse 轮数] [--project 目录]" +
    "（custom 需 RELAY_AGENT_CMD，{prompt}/{cwd} 占位；轮超时/崩溃退避可在 " +
    ".relay/config.json 的 runner.round_timeout_secs / runner.backoff_secs 覆盖）";
export const EXIT_DONE = 0;
export const EXIT_MAX_ROUNDS = 2;
export const EXIT_NO_PROGRESS = 3;
export const EXIT_CHAIN_BUSY = 4;
export const EXIT_BUDGET = 5;
export const EXIT_GATE = 6;
export const MAX_LANES = 8;
export const ROUND_TIMEOUT_DEFAULT = 7200; // 轮级安全网超时（秒）——轮长本应由上下文容量决定（会话自会交接），此值只防「一直在动但绕圈」的病态循环
export const ROUND_IDLE_DEFAULT = 900; // 轮级无进展超时（秒）——进程组 CPU 零增长判僵尸（权限卡死/死循环挂死）；0=禁用
export const BACKOFF_DEFAULT = [30, 120, 300]; // 连续崩溃轮退避
export const MAX_TASK_CRASHES = 2; // 单任务崩溃超限 → blocked + 绕行
export class RunUsageError extends Error {
}
export function parseRun(argv) {
    const opts = { max: 8, agent: null, once: false, lease: 60, fuse: 3, project: null, lanes: 1 };
    let i = 0;
    while (i < argv.length) {
        const a = argv[i];
        if (a === "--max" && i + 1 < argv.length) {
            opts.max = Number.parseInt(argv[i + 1], 10);
            i += 2;
        }
        else if (a === "--lanes" && i + 1 < argv.length) {
            opts.lanes = Number.parseInt(argv[i + 1], 10);
            i += 2;
        }
        else if (a === "--agent" && i + 1 < argv.length) {
            opts.agent = argv[i + 1];
            i += 2;
        }
        else if (a === "--once") {
            opts.once = true;
            i += 1;
        }
        else if (a === "--lease" && i + 1 < argv.length) {
            opts.lease = Number.parseInt(argv[i + 1], 10);
            i += 2;
        }
        else if (a === "--fuse" && i + 1 < argv.length) {
            opts.fuse = Number.parseInt(argv[i + 1], 10);
            i += 2;
        }
        else if (a === "--project" && i + 1 < argv.length) {
            opts.project = argv[i + 1];
            i += 2;
        }
        else if (/^\d+$/.test(a)) {
            opts.max = Number.parseInt(a, 10);
            i += 1; // 兼容 `run 8` 位置参数写法
        }
        else {
            throw new RunUsageError(RUN_USAGE);
        }
    }
    if (opts.max < 1 || opts.lanes < 1 || opts.lanes > MAX_LANES) {
        throw new RunUsageError(RUN_USAGE);
    }
    return opts;
}
export function templateFor(opts, ctx) {
    const prof = (ctx || {}).profile;
    const profName = prof ? prof.name : null;
    const agent = opts.agent ||
        process.env.RELAY_AGENT ||
        (profName && profName in PRESETS ? profName : null) ||
        "zcode";
    const tpl = process.env.RELAY_AGENT_CMD || PRESETS[agent];
    if (!tpl) {
        throw new RunUsageError(`未知 RELAY_AGENT: ${agent}（可选 ${Object.keys(PRESETS).sort().join("|")}|custom）`);
    }
    return [tpl, agent];
}
function fingerprint(state, doc) {
    // 无进展指纹：只看任务状态、当前里程碑与计划状态（时间戳/租约不参与）。
    // 键按 python json.dumps(sort_keys=True) 顺序（ms/status/tasks），比较用。
    const tasks = {};
    for (const t of (doc || {}).tasks || [])
        tasks[t.id] = t.status;
    const sorted = {};
    for (const k of Object.keys(tasks).sort())
        sorted[k] = tasks[k];
    return JSON.stringify({
        ms: (state || {}).current_milestone ?? null,
        status: (state || {}).status ?? null,
        tasks: sorted,
    });
}
function appendRun(rec) {
    const pathname = path.join(st.relayDir(), "runs.jsonl");
    fs.mkdirSync(path.dirname(pathname), { recursive: true });
    // python json.dumps(rec, ensure_ascii=False)：分隔符 (", ", ": ")；secs 恒为
    // float（round(x,1)），0 必须落成 "0.0" 而非 "0"
    const withFloat = { ...rec, secs: PyFloat.of(Number(rec.secs ?? 0)) };
    fs.appendFileSync(pathname, pyJson(withFloat) + "\n", "utf-8");
}
// --------------------------------------------------------------------------- #
// L1 自愈：配置 / 心跳 / 超时杀进程组 / 崩溃计数 / 预算                        #
// --------------------------------------------------------------------------- #
function runnerCfg() {
    // 读 .relay/config.json 的 runner 段；缺失/损坏按空配置（内置缺省生效）
    try {
        const cfg = JSON.parse(fs.readFileSync(path.join(st.relayDir(), "config.json"), "utf-8"));
        const r = cfg && typeof cfg === "object" ? cfg.runner : null;
        return r && typeof r === "object" && !Array.isArray(r) ? r : {};
    }
    catch {
        return {};
    }
}
function positiveNumber(value, dflt) {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : dflt;
}
function roundTimeout(cfg) {
    return positiveNumber(cfg.round_timeout_secs, ROUND_TIMEOUT_DEFAULT);
}
function roundIdleTimeout(cfg) {
    // 0 = 禁用无进展检测（不推荐——僵尸轮会永久占住链条）
    const n = Number(cfg.round_idle_timeout_secs);
    return Number.isFinite(n) && n >= 0 ? n : ROUND_IDLE_DEFAULT;
}
function backoffSchedule(cfg) {
    // 崩溃退避序列；非列表/全非法时退回缺省 30s→2m→5m
    const raw = cfg.backoff_secs;
    if (!Array.isArray(raw))
        return [...BACKOFF_DEFAULT];
    const secs = [];
    for (const x of raw) {
        const n = Number(x);
        if (Number.isFinite(n) && n >= 0)
            secs.push(n);
    }
    return secs.length ? secs : [...BACKOFF_DEFAULT];
}
export function heartbeatTouch() {
    // L2 watchdog 的确定性信号：只 touch mtime，失败不阻断链条
    try {
        const pathname = path.join(st.relayDir(), "heartbeat");
        fs.mkdirSync(path.dirname(pathname), { recursive: true });
        fs.closeSync(fs.openSync(pathname, "a"));
        const now = new Date();
        fs.utimesSync(pathname, now, now);
    }
    catch {
        /* 心跳失败不阻断链条 */
    }
}
function killTree(child) {
    // 杀整个进程组（子会话可能再起子进程）；detached 子会话自成组长，-pid 即其组。
    // 兜底退化为杀单进程。
    try {
        process.kill(-child.pid, "SIGKILL");
        return;
    }
    catch {
        /* 组已不存在 */
    }
    try {
        child.kill("SIGKILL");
    }
    catch {
        /* 已退出 */
    }
}
const SIGNAL_NUMBERS = {
    SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGTERM: 15,
};
function treeCpuJiffies(pgid) {
    // 进程组 CPU 累计（utime+stime jiffies）；组不存在/读失败返回 null。
    // 无进展判据：正当长跑必有 CPU 增长（工具调用/编译/测试），僵尸完全静默。
    let total = 0;
    let found = false;
    try {
        for (const ent of fs.readdirSync("/proc")) {
            if (!/^\d+$/.test(ent))
                continue;
            let stat;
            try {
                stat = fs.readFileSync(`/proc/${ent}/stat`, "utf-8");
            }
            catch {
                continue; // 进程已退出
            }
            const tail = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
            if (Number.parseInt(tail[2], 10) !== pgid)
                continue; // tail[2] = pgrp
            const utime = Number.parseInt(tail[10], 10);
            const stime = Number.parseInt(tail[11], 10);
            if (Number.isFinite(utime) && Number.isFinite(stime)) {
                total += utime + stime;
                found = true;
            }
        }
    }
    catch {
        return null;
    }
    return found ? total : null;
}
export function waitProc(child, timeoutMs, idleMs = 0, sampleMs = 30_000) {
    // 等一轮子会话；返回 {rec, crash}。rec：正常退出为返回码；总时长超限 "timeout"；
    // 无进展超限 "idle"（进程组 CPU 持续零增长，疑似僵尸——权限卡死/死循环挂死）。
    // 设计原则（公子定）：轮长由上下文容量决定（会话自会按「上下文将满」交接），
    // 总时长只是安全网；防僵尸靠无进展判据，不靠硬时长。
    return new Promise((resolve) => {
        let settled = false;
        let killedBy = null; // 我方击杀来源：exit(signal) 竞速时以它为准
        const done = (rec, crash) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                resolve({ rec, crash });
            }
        };
        const timer = setTimeout(() => {
            killedBy = "timeout";
            killTree(child);
            // 杀完再给 5s 收尸窗口
            const grace = setTimeout(() => done("timeout", true), 5000);
            grace.unref?.();
            child.once("exit", () => done("timeout", true));
        }, timeoutMs);
        timer.unref?.();
        if (idleMs > 0 && child.pid) {
            const pgid = -child.pid; // detached 自成组长
            let lastCpu = null;
            let lastActiveAt = Date.now();
            const sampler = setInterval(() => {
                const cur = treeCpuJiffies(Math.abs(pgid));
                const now = Date.now();
                if (cur !== null && (lastCpu === null || cur !== lastCpu)) {
                    lastCpu = cur;
                    lastActiveAt = now;
                    return;
                }
                if (cur === null) {
                    // 组读不到：可能已退出，交给 exit 事件；重置静默计时防误杀
                    lastActiveAt = now;
                    return;
                }
                if (now - lastActiveAt >= idleMs) {
                    clearInterval(sampler);
                    killedBy = "idle";
                    killTree(child);
                    const grace = setTimeout(() => done("idle", true), 5000);
                    grace.unref?.();
                    child.once("exit", () => done("idle", true));
                }
            }, sampleMs);
            sampler.unref?.();
        }
        child.once("exit", (code, signal) => {
            if (code !== null) {
                done(code, code < 0);
            }
            else if (signal) {
                // SIGKILL/SIGTERM 由我方击杀（timeout/idle）→ 记原因；外源信号 → 负信号数
                done(killedBy ?? -(SIGNAL_NUMBERS[signal] ?? 15), true);
            }
            else {
                done(0, false);
            }
        });
        child.once("error", () => done(-1, true));
    });
}
function crashTask(taskId, exitRec) {
    // 崩溃结算：计数 + 释放认领；累计崩溃超限 → blocked（后续轮自然绕行）。
    // 退避由轮循环统一做（按连续崩溃轮次，而不是单任务）。
    const reason = exitRec === "timeout"
        ? "轮超时"
        : exitRec === "idle"
            ? "无进展（疑似僵尸：CPU 长时间零活动）"
            : `异常退出（${exitRec}）`;
    plan.updatePlan((doc) => {
        if (!doc)
            return null;
        const t = plan.findTask(doc, taskId);
        if (!t || t.status !== "doing")
            return null;
        t.crash_count = (Number.parseInt(String(t.crash_count ?? 0), 10) || 0) + 1;
        t.claimed_by = null;
        t.claimed_at = null;
        t.updated = st.nowIso();
        const n = t.crash_count;
        if (n > MAX_TASK_CRASHES) {
            t.status = "blocked";
            return `${t.id} ${reason}，累计崩溃 ${n} 次——标记 blocked 绕行；` +
                `排查后用 task todo ${t.id} 重新入列`;
        }
        t.status = "todo";
        return `${t.id} ${reason}——累计崩溃 ${n}/${MAX_TASK_CRASHES + 1}，释放认领待重试`;
    }).then((msg) => {
        if (msg)
            console.log(`[chain] ${msg}`);
    });
}
function budgetState() {
    // [已用轮数, 上限] 或 null（无账本）。used_rounds 跨链持久，watchdog 重启不清零
    const doc = plan.loadPlan();
    if (!doc)
        return null;
    const b = doc.budget || {};
    const used = Number.parseInt(String(b.used_rounds ?? 0), 10) || 0;
    const cap = Number.parseInt(String(b.max_rounds ?? plan.DEFAULT_BUDGET.max_rounds), 10) ||
        plan.DEFAULT_BUDGET.max_rounds;
    return [used, cap];
}
function bumpBudget() {
    // 锁内记一轮预算消耗，返回 [used, cap]；无账本返回 null（无预算上限）
    return plan.updatePlan((doc) => {
        if (!doc)
            return null;
        const b = doc.budget || {};
        b.used_rounds = (Number.parseInt(String(b.used_rounds ?? 0), 10) || 0) + 1;
        const cap = Number.parseInt(String(b.max_rounds ?? plan.DEFAULT_BUDGET.max_rounds), 10) ||
            plan.DEFAULT_BUDGET.max_rounds;
        doc.budget = b;
        return [b.used_rounds, cap];
    });
}
function budgetExhausted(tag) {
    const state = budgetState();
    if (state && state[1] > 0 && state[0] >= state[1]) {
        console.log(`[chain] 预算熔断（${tag}）：已执行 ${state[0]} 轮 ` +
            `>= budget.max_rounds=${state[1]}，停止（调整账本预算或改计划）`);
        return true;
    }
    return false;
}
async function claimRound(roundNo, lanes, lease) {
    // 锁内回收过期租约并为本轮认领至多 lanes 个任务。返回 [picked, all_done]
    return plan.updatePlan((doc) => {
        if (!doc)
            return [[], false];
        plan.releaseStaleClaims(doc, lease);
        const picked = [];
        while (picked.length < lanes) {
            const t = plan.nextActionable(doc, lease);
            if (!t)
                break;
            if ((Number.parseInt(String(t.crash_count ?? 0), 10) || 0) > MAX_TASK_CRASHES) {
                // 只有人工 task todo 重开才能让 blocked 任务回到 todo：清零崩溃计数再入列
                t.crash_count = 0;
            }
            const holder = `runner-lane${picked.length + 1}-round${roundNo}`;
            plan.claimTask(t, holder);
            picked.push({ id: t.id, title: t.title, milestone: t.milestone ?? "" });
        }
        const tasks = doc.tasks || [];
        return [picked, tasks.length > 0 && tasks.every((t) => t.status === "done")];
    });
}
async function runAuditRound(taskId, tpl, agent, timeoutSecs, roundNo) {
    // 起一轮独立审计会话并读结论文件；无有效结论 = FAIL（确定性，不猜）。
    // 审计轮随所在 runner 轮计入预算（不额外 bump）；结论落 `.relay/audit/<id>-N.md`。
    const auditRound = await audit.startRound(taskId);
    if (auditRound === null)
        return ["fail", "审计轮启动失败：任务已不在账本"];
    const doc = plan.loadPlan() || {};
    const task = plan.findTask(doc, taskId) || {};
    const prompt = audit.buildPrompt(task, constitution.checklist(), audit.gitDirty(st.projectRoot()), auditRound);
    const started = Date.now();
    const auditLogRel = path.join("runs", `audit-${taskId}-${auditRound}.log`);
    const exitRec = await audit.runSession(prompt, tpl, agent, timeoutSecs, auditLogRel);
    let [verdict, notes, verdictPath] = audit.readConclusion(taskId, auditRound);
    if (verdict === null) {
        verdict = "fail";
        notes = (notes ? notes + "\n" : "") +
            `审计会话未产出有效结论（exit=${exitRec}），视为未放行（期望 ${verdictPath}）`;
    }
    appendRun({
        round: roundNo, ts: st.nowIso(), agent: agent || "", task: taskId, exit: exitRec,
        secs: Math.round((Date.now() - started) / 100) / 10, kind: "audit",
        audit_round: auditRound, verdict,
        prompt_head: plan.clip(prompt, 200),
        out_tail: st.tailOfFile(path.join(st.relayDir(), auditLogRel), 500),
        log: auditLogRel,
    });
    console.log(`[chain] ${taskId} 审计第 ${auditRound} 轮：${verdict.toUpperCase()}` +
        `（exit=${exitRec}，${(Math.round((Date.now() - started) / 100) / 10).toString()}s）`);
    return [verdict, notes];
}
// --------------------------------------------------------------------------- #
// 0.13 健康检查（假完成兜底）：会话输出命中 API 错误特征 → 验收「过」也不结算    #
// --------------------------------------------------------------------------- #
const DEFAULT_HEALTH_PATTERNS = [
    "AI_APICallError",
    "ECONNRESET",
    "ETIMEDOUT",
    "upstream request failed",
    "provider .* unavailable",
];
export function healthVerdict(logAbs, cfg) {
    // 扫本轮日志（尾 64KB）统计错误特征行数；≥5 行判 api_error。
    // 阈值防误伤：任务自身代码/日志合法包含特征词时不至触雷。
    if (!logAbs)
        return { health: null, hits: 0 };
    const text = st.tailOfFile(logAbs, 65536);
    if (!text.trim())
        return { health: null, hits: 0 };
    const raw = Array.isArray(cfg?.health_patterns) && cfg.health_patterns.length
        ? cfg.health_patterns
        : DEFAULT_HEALTH_PATTERNS;
    const res = [];
    for (const p of raw) {
        try {
            res.push(new RegExp(p));
        }
        catch {
            /* 坏正则跳过 */
        }
    }
    if (!res.length)
        return { health: null, hits: 0 };
    let hits = 0;
    for (const line of text.split("\n")) {
        if (res.some((re) => re.test(line)))
            hits++;
    }
    return { health: hits >= 5 ? "api_error" : null, hits };
}
export async function settleTask(taskId, tpl, agent, timeoutSecs, roundNo, health) {
    // 轮后结算：verify → 审计（audit.enabled 时）→ done/打回；done 尾检 cleanup+裸文件。
    // 验收命令在账本锁外执行（命令可能回调 relay.js，持锁跑子进程会自锁死）；
    // 审计会话同样在锁外起，结论文件读完后回锁内结算。
    const doc = plan.loadPlan();
    if (!doc)
        return;
    const t = plan.findTask(doc, taskId);
    if (!t || t.status !== "doing")
        return;
    const [passed] = plan.runVerify(t, st.projectRoot());
    const result = t.result;
    let verdict = null;
    let auditNotes = "";
    if (passed === true && tpl && audit.enabled()) {
        if ((t.audit || {}).status === "pass") {
            verdict = "pass"; // 手动重审已放行，不再重复审计
        }
        else {
            [verdict, auditNotes] = await runAuditRound(taskId, tpl, agent, timeoutSecs, roundNo);
        }
    }
    const [, msg] = await plan.updatePlan((doc2) => {
        if (!doc2)
            return [taskId, null];
        const t2 = plan.findTask(doc2, taskId);
        if (!t2 || t2.status !== "doing")
            return [taskId, null];
        t2.attempts = (Number.parseInt(String(t2.attempts ?? 0), 10) || 0) + 1;
        t2.claimed_by = null;
        t2.claimed_at = null;
        if (result !== null && result !== undefined)
            t2.result = result;
        if (passed === null) {
            t2.status = "todo";
            return [taskId, `${t2.id} 为手动验收且未确认——释放认领，下轮重试（第 ${t2.attempts} 次尝试）`];
        }
        if (!passed) {
            t2.status = "failed";
            return [taskId, `${t2.id} 轮后验收失败（failed）`];
        }
        if (health) {
            // 验收「过」但会话输出命中 API 错误特征——疑似提供商故障假完成，作废本轮回 todo。
            // 不置 done、不烧崩溃计数；复跑由下轮认领完成。
            t2.status = "todo";
            return [taskId,
                `${t2.id} 验收虽过，但会话输出命中 API 错误特征（health=${health}）——疑似假完成，本轮作废回 todo 复跑`];
        }
        if (verdict !== null) {
            const status = audit.apply(t2, verdict, auditNotes);
            const rounds = Number.parseInt(String((t2.audit || {}).rounds ?? 0), 10);
            let msg = `${t2.id} 审计${verdict === "pass" ? "通过" : "打回"}（第 ${rounds} 轮）→ ${status}`;
            if (status === "todo")
                msg += "，意见已注入下轮开场简报";
            else if (status === "blocked")
                msg += "，已写 .relay/ALERT.md";
            return [taskId, msg];
        }
        t2.status = "done";
        return [taskId, `${t2.id} 轮后验收通过（done）`];
    });
    if (msg)
        console.log(`[chain] ${msg}`);
    const doc2 = plan.loadPlan();
    const t2 = doc2 ? plan.findTask(doc2, taskId) : null;
    if (t2 && t2.status === "done") {
        audit.doneTail(t2); // done 结算尾巴：cleanup + 裸文件报告（确定性）
    }
}
function exitIfDone(roundNo) {
    try {
        const planMd = fs.readFileSync(path.join(st.relayDir(), "PLAN.md"), "utf-8");
        if (planMd.includes("<!-- RELAY:EXIT -->")) {
            console.log(`[chain] 检测到退出标记，计划完成，共 ${roundNo - 1} 轮`);
            return EXIT_DONE;
        }
    }
    catch {
        /* 无 PLAN.md */
    }
    if (st.loadState().status === "done") {
        console.log(`[chain] state.json status=done，计划完成，共 ${roundNo - 1} 轮`);
        return EXIT_DONE;
    }
    return null;
}
function injectPlaceholder(tpl, name, varName) {
    // 把 {name} 收敛成带引号的变量引用；先吃掉占位符两侧的引号。
    // ``"{prompt}"`` 直接替换成 ``"${RELAY_PROMPT}"``（若只替换花括号，会得到
    // ``""${RELAY_PROMPT}""``——中间是未加引号的展开，仍会被分词）。
    for (const q of ['"', "'"]) {
        tpl = tpl.replaceAll(`${q}{${name}}${q}`, `"\${${varName}}"`);
    }
    return tpl.replaceAll(`{${name}}`, `"\${${varName}}"`);
}
export function renderAgentCmd(tpl, prompt, cwd) {
    // 把 {prompt}/{cwd} 展开为 shell 安全的变量引用；返回 [cmd, extra_env]。
    // 提示词/路径不进命令行：任务标题、审计意见、宪法条目里的 ``$``、反引号、
    // 引号、反斜杠都会原样作为单个 argv 传给宿主 CLI。
    let cmd = injectPlaceholder(tpl, "prompt", "RELAY_PROMPT");
    cmd = injectPlaceholder(cmd, "cwd", "RELAY_CWD");
    return [cmd, { RELAY_PROMPT: prompt, RELAY_CWD: cwd }];
}
function roundLogName(taskId, roundNo, laneNo) {
    // 轮日志名：T3-2.log（任务-轮次）/ milestone-1.log（纯推进轮）/ -l2（多 lane）。
    return `${taskId || "milestone"}-${roundNo}${laneNo ? `-l${laneNo}` : ""}.log`;
}
function launch(tpl, task, agent, roundNo, laneNo) {
    const body = process.env.RELAY_PROMPT || ROUND_PROMPT_DEFAULT;
    let taskPart = "";
    if (task) {
        taskPart =
            ` 本轮目标任务：${task.id} ${task.title}` +
                `（里程碑 ${task.milestone || "-"}）。已为你认领；` +
                `完成即运行 task verify ${task.id}（手动验收则 task done ${task.id}），` +
                '关键发现用 note "…" 落盘。';
        const auditNotes = ((task.audit || {}).notes || "").trim();
        if ((task.audit || {}).status === "fail" && auditNotes) {
            taskPart += " 上轮审计打回意见（必须逐条整改并自检）：" + plan.clip(auditNotes, 400);
        }
    }
    const label = laneNo ? `[lane${laneNo}] ` : "";
    const prompt = `${label}[relay 第${roundNo}轮] ${body}${taskPart}`;
    const [cmd, extraEnv] = renderAgentCmd(tpl, prompt, st.projectRoot());
    const env = { ...process.env, ...extraEnv };
    env.RELAY_NO_AUTO = "1"; // 子会话别再自行排程——链条由 runner 拥有
    env.RELAY_HEADLESS = "1"; // 无头会话没有 ToolSearch/跨会话读取，简报按无头能力降级
    // 0.13 详情落盘：输出 tee 到 .relay/runs/（看板任务详情/健康检查的数据源），
    // 同时保持直通 runner 控制台（原 inherit 视觉不变）；提示词同路径落 .prompt.md。
    const logRel = path.join("runs", roundLogName(task?.id ?? null, roundNo, laneNo));
    const logAbs = path.join(st.relayDir(), logRel);
    let file = null;
    try {
        fs.mkdirSync(path.dirname(logAbs), { recursive: true });
        file = fs.createWriteStream(logAbs, { flags: "a" });
        fs.writeFileSync(logAbs.replace(/\.log$/, ".prompt.md"), prompt, "utf-8");
    }
    catch {
        file = null; // 日志失败不阻断链
    }
    const child = spawn("/bin/sh", ["-c", cmd], {
        cwd: st.projectRoot(),
        env,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
    });
    for (const src of [child.stdout, child.stderr]) {
        if (!src)
            continue;
        src.pipe(process.stdout);
        if (file)
            src.pipe(file, { end: false });
    }
    // stdout 'end' = 子进程输出已全部流过 pipe（waitProc 的 'exit' 早于它）——
    // 结算前等它，保证 tee 文件完整（详情落盘/健康检查读到的是全量输出）。
    const stdoutDone = child.stdout
        ? new Promise((r) => {
            child.stdout.once("end", r);
            child.stdout.once("close", r);
        })
        : Promise.resolve();
    return { child, prompt, logRel, logAbs, file, stdoutDone };
}
export async function cmdRun(argv, ctx) {
    const opts = parseRun(argv);
    if (opts.project)
        process.env.RELAY_PROJECT_DIR = opts.project;
    const [tpl, agent] = templateFor(opts, ctx);
    const maxRounds = opts.max;
    const lanes = opts.lanes;
    // 链锁：全机同时只允许一条 runner 链，防交接后重复拉起双链失控
    if (!st.tryFileLock("chain.lock")) {
        console.log("[chain] 已有无人值守链在运行（chain.lock 被占），本条不启动以防双链。");
        return EXIT_CHAIN_BUSY;
    }
    // 门禁执行侧强制：账本停在 clarify/design/plan（门2 未过）→ 拒跑。
    // watchdog 同判据不拉链（action=gated），双保险防空转烧重启计数。
    const gateDoc = plan.loadPlan();
    if (gateDoc) {
        const gate = plan.gateBlocked(gateDoc);
        if (gate) {
            console.log(`[chain] ${gate}`);
            st.releaseFileLock("chain.lock");
            return EXIT_GATE;
        }
    }
    try {
        const cfg = runnerCfg();
        const timeout = roundTimeout(cfg);
        const backoff = backoffSchedule(cfg);
        const multi = lanes > 1;
        console.log(`[chain] 执行器启动（宿主 ${agent}，上限 ${maxRounds} 轮，` +
            `并行 ${lanes} lane，无进展熔断 ${opts.fuse} 轮，轮超时 ${timeout}s）`);
        heartbeatTouch();
        let prevFp = null;
        let stall = 0;
        let crashStreak = 0;
        for (let i = 1; i <= maxRounds; i++) {
            const done = exitIfDone(i);
            if (done !== null)
                return done;
            if (budgetExhausted("启动前"))
                return EXIT_BUDGET;
            const [picked, allDone] = await claimRound(i, lanes, opts.lease);
            if (allDone) {
                const doc = plan.loadPlan();
                const n = (doc?.tasks || []).length;
                console.log(`[chain] 任务账本全部完成（${n}/${n} done）——计划完成`);
                return EXIT_DONE;
            }
            const procs = [];
            for (let k = 0; k < picked.length; k++) {
                const h = launch(tpl, picked[k], agent, i, multi ? k + 1 : 0);
                procs.push({ child: h.child, task: picked[k], exit: null, prompt: h.prompt, logRel: h.logRel, logAbs: h.logAbs, file: h.file, stdoutDone: h.stdoutDone });
            }
            if (!picked.length) {
                // 无账本/无可认领任务：单会话纯里程碑推进轮
                const h = launch(tpl, null, agent, i, 0);
                procs.push({ child: h.child, task: null, exit: null, prompt: h.prompt, logRel: h.logRel, logAbs: h.logAbs, file: h.file, stdoutDone: h.stdoutDone });
            }
            const label = procs.filter((it) => it.task)
                .map((it) => `${it.task.id} ${it.task.title}`).join("；") || "（无任务，里程碑推进）";
            console.log(`[chain] 第 ${i}/${maxRounds} 轮（宿主 ${agent}，${procs.length} 会话）：${label}`);
            const t0 = Date.now();
            let crashed = 0;
            for (const item of procs) {
                item.exit = await waitProc(item.child, timeout * 1000, roundIdleTimeout(cfg) * 1000);
                if (item.exit.crash)
                    crashed += 1;
                // stdout 'end' 早于/伴随 exit，但 pipe→file 的落盘可能滞后——封顶 2s 等 flush，
                // 保证 tee 文件完整再结算（读 out_tail/健康检查依赖全量输出）。
                if (item.stdoutDone) {
                    await Promise.race([
                        item.stdoutDone,
                        new Promise((r) => setTimeout(r, 2000)),
                    ]);
                }
                // 子会话已退，关本轮日志文件流并等 flush（tee 目标；pipe 端 end:false 手动收尾）。
                // 2026-12-05 实证：end() 不等待时重载下 tailOfFile 读不到尾块，out_tail 丢标记行。
                try {
                    await new Promise((resolve) => {
                        if (item.file)
                            item.file.end(() => resolve());
                        else
                            resolve();
                    });
                }
                catch {
                    /* 关流失败无碍 */
                }
            }
            for (const item of procs) {
                const task = item.task;
                const { health } = healthVerdict(item.logAbs, cfg);
                appendRun({
                    round: i, ts: st.nowIso(), agent,
                    task: task ? task.id : null, exit: item.exit.rec,
                    secs: Math.round((Date.now() - t0) / 100) / 10,
                    ...(item.prompt ? { prompt_head: plan.clip(item.prompt, 200) } : {}),
                    ...(item.logAbs ? { out_tail: st.tailOfFile(item.logAbs, 500) } : {}),
                    ...(item.logRel ? { log: item.logRel } : {}),
                    ...(health ? { health } : {}),
                });
                if (!task)
                    continue;
                if (item.exit.crash) {
                    crashTask(task.id, item.exit.rec);
                }
                else {
                    await settleTask(task.id, tpl, agent, timeout, i, health);
                }
            }
            try {
                board.refresh(); // 结算侧刷新看板（失败不阻断）
            }
            catch {
                /* 看板失败不阻断 */
            }
            heartbeatTouch(); // 每轮结束 touch 心跳，L2 watchdog 以此判活
            const budget = await bumpBudget();
            if (budget && budget[1] > 0 && budget[0] >= budget[1]) {
                console.log(`[chain] 预算熔断（轮尾）：已执行 ${budget[0]} 轮 ` +
                    `>= budget.max_rounds=${budget[1]}，停止（调整账本预算或改计划）`);
                return EXIT_BUDGET; // 预算熔断优先于 stall 熔断判断
            }
            const state = st.loadState();
            const fp = fingerprint(state, plan.loadPlan());
            const progressed = fp !== prevFp;
            if (progressed)
                prevFp = fp;
            if (crashed) {
                crashStreak += 1;
                console.log(`[chain] 本轮 ${crashed} 个会话崩溃（连续第 ${crashStreak} 轮）` +
                    "——崩溃独立计数，不计入无进展熔断");
                // 崩溃轮跳过 stall 判断：崩溃有 crash_count/blocked 上限兜底
            }
            else {
                crashStreak = 0;
                if (progressed) {
                    stall = 0;
                }
                else {
                    stall += 1;
                    console.log(`[chain] 无进展第 ${stall}/${opts.fuse} 轮`);
                }
                if (stall >= opts.fuse) {
                    console.log(`[chain] 连续 ${stall} 轮无进展，熔断停止` +
                        "（任务账本无变化，最新交接见 .relay/journal/）");
                    return EXIT_NO_PROGRESS;
                }
            }
            if (opts.once) {
                console.log("[chain] --once 单轮执行完毕");
                return EXIT_DONE;
            }
            if (crashed && i < maxRounds && backoff.length) {
                const delay = backoff[Math.min(crashStreak, backoff.length) - 1];
                if (delay > 0) {
                    console.log(`[chain] 崩溃退避 ${delay}s 后进入第 ${i + 1} 轮`);
                    await new Promise((r) => setTimeout(r, delay * 1000));
                }
            }
        }
        console.log(`[chain] 达到最大轮数 ${maxRounds}，熔断停止（计划未完成，最新交接见 .relay/journal/）`);
        return EXIT_MAX_ROUNDS;
    }
    finally {
        st.releaseFileLock("chain.lock");
    }
}
