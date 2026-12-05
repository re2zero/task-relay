// cli —— relay 入口的人读子命令：init/status/note/phase/task/handoff/auto/…
//
// python 版 sys.exit("消息") 的等价物是 throw UsageError：入口捕获后
// stderr 打消息、退出码 1（库代码禁止 process.exit，测试进程会被带走）。
import fs from "node:fs";
import path from "node:path";
import * as audit from "./audit.js";
import * as board from "./board.js";
import * as brief from "./brief.js";
import * as diagnostics from "./diagnostics.js";
import * as guard from "./guard.js";
import * as findings from "./findings.js";
import * as plan from "./plan.js";
import * as spec from "./spec.js";
import * as st from "./state.js";
import { scheduleMode } from "./capabilities.js";
import { pyBool } from "./pyjson.js";
import * as watchdog from "./watchdog.js";
export class UsageError extends Error {
}
export const TASK_USAGE = "用法：task <add|list|lint|done|blocked|todo|reset|claim|verify> …\n" +
    '  add "标题" [--m M2] [--verify "命令"] [--depends T1,T2] [--deliver 路径,...] [--cleanup "命令"]\n' +
    "  lint  规划期静态检查：依赖环/未知依赖/无验收/交付路径交集/粒度\n" +
    "  reset T#  一条龙重开：回 todo 并清零 attempts/审计轮次/崩溃计数/租约/验收结果（失败任务再战用）";
function hintOf(ctx) {
    return ctx?.hint || "relay.js";
}
function capsOf(ctx) {
    return ctx ? ctx.caps : null;
}
function latestHandoffFile() {
    const dir = path.join(st.relayDir(), "journal");
    let names = [];
    try {
        names = fs.readdirSync(dir).filter((n) => n.startsWith("HANDOFF-") && n.endsWith(".md"));
    }
    catch {
        return null;
    }
    if (!names.length)
        return null;
    names.sort();
    return path.join(dir, names[names.length - 1]);
}
// python urllib.parse.quote(s)（safe="/"）的对齐实现
function quote(s) {
    return encodeURIComponent(s)
        .replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
        .replace(/%2F/g, "/");
}
// python f"{x:<w}" 左对齐补空格
function pad(s, w) {
    return s.length >= w ? s : s + " ".repeat(w - s.length);
}
// --------------------------------------------------------------------------- #
// init / new / approve / archive / board                                       #
// --------------------------------------------------------------------------- #
export function cmdInit(argv, ctx) {
    const d = st.relayDir();
    const name = argv[0] || path.basename(st.projectRoot());
    if (fs.existsSync(st.statePath())) {
        console.log(`已存在 ${st.statePath()}，无需重复初始化。当前状态：`);
        cmdStatus([], ctx);
        return;
    }
    fs.mkdirSync(path.join(d, "journal"), { recursive: true });
    const planFile = path.join(d, "PLAN.md");
    if (!fs.existsSync(planFile)) {
        fs.writeFileSync(planFile, plan.PLAN_TEMPLATE.replaceAll("{name}", name).replaceAll("{date}", st.nowIso().slice(0, 10)), "utf-8");
    }
    const state = {
        version: 1,
        project: name,
        created: st.nowIso(),
        updated: st.nowIso(),
        status: "active",
        strict_stop: true,
        auto_relay: true,
        auto_relay_delay: 2,
        pending_auto_relay: false,
        current_milestone: "M1",
        sessions: [],
    };
    st.saveState(state);
    console.log(`接力已初始化：${d}
  PLAN.md    —— 把模板里的目标、里程碑、验收标准填成真话，再开始干活
  state.json —— 会话账本（strict_stop:true 表示会话结束未交接时会被 Stop 钩子拦下提醒）

接下来按 session-relay 技能的协议工作；会话收尾务必执行「交接三步」。
关闭强提醒：把 state.json 的 strict_stop 改为 false，或 ${hintOf(ctx)} skip。`);
}
export function cmdNew(argv, ctx) {
    // 建立变更包 + 规划期账本：new "<目标>" [--name x] [--force]
    let name = null;
    let force = false;
    const pos = [];
    let i = 0;
    while (i < argv.length) {
        const a = argv[i];
        if (a === "--name" && i + 1 < argv.length) {
            name = argv[i + 1];
            i += 2;
        }
        else if (a === "--force") {
            force = true;
            i += 1;
        }
        else {
            pos.push(a);
            i += 1;
        }
    }
    const goal = pos.join(" ").trim();
    if (!goal)
        throw new UsageError('用法：new "<目标>" [--name <变更包名>] [--force]');
    if (!fs.existsSync(st.statePath()))
        cmdInit([path.basename(st.projectRoot())], ctx);
    let info;
    try {
        info = spec.newPlan(goal, name, force);
    }
    catch (e) {
        if (e instanceof spec.SpecError)
            throw new UsageError(String(e.message));
        throw e;
    }
    console.log(`变更包已建立：${info.spec}（阶段 ${info.stage}，门1/门2 待批）
  新建：${info.created.join(", ") || "（无）"}`);
    if (info.kept.length) {
        console.log(`  保留已有（不覆盖）：${info.kept.join(", ")}`);
    }
    console.log(`宪法：${info.constitution}${info.constitution_created ? "（新建）" : "（沿用已有）"}`);
    console.log("澄清问题清单：");
    spec.CLARIFY_QUESTIONS.forEach((q, idx) => {
        console.log(`  ${idx + 1}. ${q}`);
    });
    console.log(`下一步：逐条答完 proposal.md → node ${hintOf(ctx)} approve proposal（人工）→ 写 design.md + task add 建计划 → approve plan（人工）`);
    board.refresh();
}
export async function cmdApprove(argv, ctx) {
    // 人工放行门禁：approve proposal|plan
    if (argv.length !== 1 || !spec.GATES.includes(argv[0])) {
        throw new UsageError("用法：approve proposal|plan");
    }
    let info;
    try {
        info = await spec.approve(argv[0]);
    }
    catch (e) {
        if (e instanceof spec.SpecError)
            throw new UsageError(String(e.message));
        throw e;
    }
    if (info.gate === "proposal") {
        console.log(`门1（proposal）已批准：阶段 ${info.from} → ${info.to}。\n` +
            "下一步：完善 design.md，用 task add 建立任务账本并跑 task lint，" +
            "再由负责人 approve plan 过门2。");
    }
    else {
        console.log(`门2（plan）已批准：阶段 ${info.from} → ${info.to}。\n` +
            `可起无人值守链：node ${hintOf(ctx)} run --lanes 2`);
    }
    board.refresh();
}
export function cmdArchive(_argv, _ctx) {
    // 全任务 done 后归档变更包与账本
    let info;
    try {
        info = spec.archive();
    }
    catch (e) {
        if (e instanceof spec.SpecError)
            throw new UsageError(String(e.message));
        throw e;
    }
    console.log(`已归档 → ${info.dest}\n收录：${info.copied.join(", ")}`);
    board.refresh();
}
export function cmdBoard(argv, ctx) {
    // 看板（账本的只读投影）：board 渲染三件套；start/stop/status 管理 Hub 守护服务
    const hint = hintOf(ctx);
    const sub = argv[0] || "";
    if (sub === "start") {
        return (async () => {
            board.render();
            const [reg, fresh] = await board.hubStart();
            const url = `http://127.0.0.1:${reg.port}/board.html`;
            const p = st.loadState().project || path.basename(st.projectRoot());
            const deep = `${url}?p=${quote(String(p))}`;
            if (fresh) {
                console.log(`看板 Hub 已启动（多项目总览+单项目切换）：\n  总览：${url}\n` +
                    `  本项目：${deep}\n停止：node ${hint} board stop`);
            }
            else {
                console.log(`看板 Hub 已在运行：\n  总览：${url}\n  本项目：${deep}`);
            }
        })();
    }
    if (sub === "stop") {
        console.log(board.hubStop() ? "看板 Hub 已停止" : "看板 Hub 未在运行");
        return Promise.resolve();
    }
    if (sub === "status") {
        const reg = board.hubRegistry();
        if (reg) {
            console.log(`看板 Hub 运行中：http://127.0.0.1:${reg.port}/board.html（pid ${reg.pid}）\n` +
                `停止：node ${hint} board stop`);
        }
        else {
            console.log("看板 Hub 未在运行（board start 启动）");
        }
        return Promise.resolve();
    }
    if (sub === "serve") {
        const opts = {};
        for (let i = 1; i + 1 < argv.length; i += 2)
            opts[argv[i]] = argv[i + 1];
        const port = Number.parseInt(opts["--port"] ?? "8766", 10);
        const host = opts["--host"] ?? "127.0.0.1";
        board.render();
        console.log(`单项目看板服务：http://${host}:${port}/board.html（Ctrl-C 停止）`);
        board.serveSingle(host, port, path.resolve(st.relayDir()));
        return Promise.resolve();
    }
    return (async () => {
        let md;
        let html;
        try {
            [md, html] = board.render();
        }
        catch (err) {
            throw new UsageError(`看板渲染失败：${err?.message ?? err}`);
        }
        console.log(`看板已渲染：\n  ${md}\n  ${html}\n  ${path.join(st.relayDir(), "board.json")}\n` +
            `活看板：node ${hint} board start（守护化，自动多项目总览）`);
    })();
}
// --------------------------------------------------------------------------- #
// status / milestone / note                                                    #
// --------------------------------------------------------------------------- #
export function cmdStatus(_argv, _ctx) {
    const state = st.loadState();
    const lines = [
        `项目：${state.project}  状态：${state.status}  当前里程碑：${state.current_milestone}`,
        `严格交接（strict_stop）：${pyBool(state.strict_stop)}`,
        "会话账本：",
    ];
    for (const s of state.sessions || []) {
        const h = s.handoff || "-";
        const sid = String(s.session_id ?? "").slice(0, 28);
        lines.push(`  #${s.n}  ${pad(sid, 28)} ${pad(String(s.status), 8)} 交接:${h}`);
    }
    const last = st.lastDoneSession(state);
    if (last) {
        lines.push(`最新交接：${last.handoff}（会话 ${last.session_id}）`);
    }
    const doc = plan.loadPlan();
    if (doc && doc.tasks) {
        const done = doc.tasks.filter((t) => t.status === "done").length;
        lines.push(`任务账本：${done}/${doc.tasks.length} 完成（relay.js task list 查看）`);
    }
    if (doc && doc.stage) {
        const gates = doc.gates || {};
        lines.push(`计划阶段：${doc.stage}（门1 ${gates.proposal ?? "-"}，门2 ${gates.plan ?? "-"}）`);
    }
    console.log(lines.join("\n"));
}
export function cmdMilestone(argv, _ctx) {
    if (!argv.length)
        throw new UsageError("用法：milestone M2");
    st.updateState((state) => {
        state.current_milestone = argv[0];
        const doc = plan.loadPlan();
        if (doc) {
            const m = plan.milestoneOf(doc, argv[0]);
            if (m && m.status !== "done") {
                m.status = "active";
                plan.savePlan(doc);
            }
        }
        return state;
    });
    // 同步 PLAN.md 的「当前焦点」，避免账本与计划层漂移
    const lines = plan.planLines();
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].trim().startsWith("- 当前里程碑：")) {
            lines[i] = `- 当前里程碑：${argv[0]}`;
            plan.writePlan(lines);
            break;
        }
    }
    console.log(`当前里程碑 → ${argv[0]}`);
}
export function cmdNote(argv, _ctx) {
    if (!argv.length) {
        throw new UsageError('用法：note "发现/结论/错误（带证据：文件:行号或命令输出摘要）"');
    }
    const state = st.loadState();
    const sid = st.currentSessionIdEnv();
    const line = findings.appendFinding(state, argv.join(" "), st.sessionNo(state, sid));
    console.log(`已追加到 .relay/findings.md：\n${line.replace(/\n+$/, "")}`);
}
// --------------------------------------------------------------------------- #
// task 账本                                                                    #
// --------------------------------------------------------------------------- #
function maybeMilestoneDone(doc, task) {
    const mid = task.milestone;
    if (!mid)
        return;
    const m = plan.milestoneOf(doc, mid);
    if (!m || m.status === "done")
        return;
    const siblings = (doc.tasks || []).filter((t) => t.milestone === mid);
    if (siblings.length && siblings.every((t) => t.status === "done")) {
        m.status = "done";
    }
}
function csv(value) {
    return value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
}
function parseFlags(args) {
    const flags = {};
    const pos = [];
    let i = 0;
    while (i < args.length) {
        const a = args[i];
        if (a === "--m" && i + 1 < args.length) {
            flags.milestone = args[i + 1];
            i += 2;
        }
        else if (a === "--verify" && i + 1 < args.length) {
            flags.verify = args[i + 1];
            i += 2;
        }
        else if (a === "--depends" && i + 1 < args.length) {
            // 累积而不是覆盖：0.7.0 第二个 --depends 会把第一个吃掉（T9 只挂上 T8）
            const acc = flags.depends || [];
            flags.depends = acc.concat(csv(args[i + 1]));
            i += 2;
        }
        else if (a === "--deliver" && i + 1 < args.length) {
            const acc = flags.deliver || [];
            flags.deliver = acc.concat(csv(args[i + 1]));
            i += 2;
        }
        else if (a === "--cleanup" && i + 1 < args.length) {
            flags.cleanup = args[i + 1];
            i += 2;
        }
        else {
            pos.push(a);
            i += 1;
        }
    }
    return { pos, flags };
}
export function cmdTask(argv, ctx) {
    const state = st.loadState();
    const hint = hintOf(ctx);
    if (!argv.length)
        throw new UsageError(TASK_USAGE);
    const [sub, ...rest] = argv;
    if (sub === "add") {
        return (async () => {
            const { pos, flags } = parseFlags(rest);
            if (!pos.length) {
                throw new UsageError('用法：task add "任务标题" [--m M2] [--verify "命令"] [--depends T1,T2] [--deliver 路径,...] [--cleanup "命令"]');
            }
            const title = pos.join(" ");
            let added;
            let mid = null;
            await st.planLock(async () => {
                let doc = plan.loadPlan();
                if (doc === null) {
                    doc = plan.newPlanDoc(state.project || path.basename(st.projectRoot()));
                }
                mid = flags.milestone || state.current_milestone || null;
                if (mid)
                    plan.ensureMilestone(doc, mid);
                const task = plan.addTask(doc, title, mid, flags.verify ?? null, flags.depends ?? null, flags.deliver ?? null, flags.cleanup ?? null);
                spec.noteTaskAdded(doc); // design → plan（门1 已过才前移）
                plan.renderPlanMd(doc, state);
                plan.savePlan(doc);
                added = task;
            });
            const task = added;
            const v = task.verify.cmd || "手动（完成后附证据再 task done）";
            const extra = task.deliver.length ? `\n交付：${task.deliver.join(",")}` : "";
            // python f"{mid}" 对 None 会打字面 "None"——保持逐字一致
            const midText = mid === null ? "None" : mid;
            console.log(`已添加任务：${task.id} ${title}（里程碑 ${midText}）\n验收：${v}${extra}\n` +
                `开始前领取：node ${hint} task claim ${task.id}`);
        })();
    }
    if (sub === "list") {
        const flt = rest[0] || "open";
        const doc = plan.loadPlan();
        if (doc === null) {
            throw new UsageError(`未找到 ${plan.planJsonPath()}：先 task add 或 migrate 生成任务账本。`);
        }
        const lines = [];
        for (const t of doc.tasks || []) {
            if (flt === "open" && t.status === "done")
                continue;
            if (["todo", "doing", "done", "blocked", "failed"].includes(flt) && t.status !== flt) {
                continue;
            }
            const mark = t.status === "done" ? "x" : " ";
            let extra = t.depends?.length ? `，依赖 ${t.depends.join(",")}` : "";
            if (t.deliver?.length)
                extra += `，交付 ${t.deliver.join(",")}`;
            if (t.verify.type === "shell" && t.verify.cmd)
                extra += `，验收 \`${t.verify.cmd}\``;
            const holder = t.claimed_by ? `，持有人 ${t.claimed_by}` : "";
            lines.push(`- [${mark}] ${t.id} ${t.title}（${t.milestone || "-"}，${t.status}${extra}${holder}）`);
        }
        console.log(lines.length ? lines.join("\n") : "（无任务）");
        return Promise.resolve();
    }
    if (sub === "lint") {
        return (async () => {
            const issues = await plan.updatePlan((doc) => doc === null ? null : plan.lintPlan(doc));
            if (issues === null) {
                throw new UsageError(`未找到 ${plan.planJsonPath()}：先 task add 或 migrate 生成任务账本。`);
            }
            const errors = issues.filter((x) => x.level === "error");
            const warns = issues.filter((x) => x.level === "warn");
            const doc = plan.loadPlan() || {};
            console.log(`任务账本 lint：${(doc.tasks || []).length} 个任务，` +
                `${errors.length} 个错误，${warns.length} 个警告`);
            for (const x of issues) {
                const mark = x.level === "error" ? "错误" : "警告";
                console.log(`- [${mark}] ${x.task}：${x.message}`);
            }
            if (!issues.length)
                console.log("未发现问题。");
            if (errors.length)
                return 1; // python 版 return 1 → 入口 sys.exit(1)
        })();
    }
    const { pos } = parseFlags(rest);
    if (!pos.length)
        throw new UsageError(`用法：task ${sub} <T#>`);
    if (!["done", "blocked", "todo", "reset", "claim", "verify"].includes(sub)) {
        throw new UsageError(TASK_USAGE);
    }
    const key = pos[0];
    if (sub === "claim") {
        return (async () => {
            const holder = pos
                .slice(1)
                .filter((x) => x !== "--force")
                .join(" ")
                .trim() ||
                st.currentSessionIdEnv() ||
                "runner";
            const [ok, info] = await plan.tryClaim(key, holder, 60, rest.includes("--force"));
            if (!ok) {
                throw new UsageError(`${key} 认领被拒：正被「${info}」持有（租约内，防多会话重复执行）。` +
                    `确认对方已死/要强制抢占：task claim ${key} --force`);
            }
            console.log(`${key} 已认领（${holder}）：${info}。完成后 task verify ${key}，手动验收则 task done ${key}。`);
        })();
    }
    if (sub === "verify") {
        return (async () => {
            // 验收命令在锁外执行：命令本身可能回调 relay（如 `task lint`），
            // 持 plan.json.lock 跑子进程会自锁死（T1 首跑踩中）。
            const doc = plan.loadPlan();
            if (doc === null) {
                throw new UsageError(`未找到 ${plan.planJsonPath()}：先 task add 或 migrate 生成任务账本。`);
            }
            let t = plan.findTask(doc, key);
            if (!t)
                throw new UsageError(`没有匹配的任务：${key}`);
            const v = t.verify || {};
            if (v.type !== "shell" || !v.cmd) {
                throw new UsageError(`${t.id} 是手动验收：完成后附证据并 task done ${t.id}。`);
            }
            const [passed, detail] = plan.runVerify(t, st.projectRoot());
            const result = t.result;
            t = (await plan.updatePlan((doc2) => {
                const t2 = plan.findTask(doc2, key);
                if (!t2)
                    return null;
                t2.attempts = Number.parseInt(String(t2.attempts ?? 0), 10) + 1;
                t2.status = passed ? "done" : "failed";
                t2.claimed_by = null;
                t2.claimed_at = null;
                if (result !== null && result !== undefined)
                    t2.result = result;
                if (passed) {
                    // 0.13 审计门：同自报 done——审计开启时置 pending（不静默放行）
                    if (audit.enabled() && (t2.audit || {}).status !== "pass") {
                        t2.audit = { ...(t2.audit || {}), status: "pending" };
                    }
                    maybeMilestoneDone(doc2, t2);
                    spec.noteTasksSettled(doc2);
                }
                plan.renderPlanMd(doc2, state);
                return t2;
            })) || t;
            board.refresh();
            console.log(`${t.id} 验收${t.status === "done" ? "通过，已置 done" : "失败，已置 failed"}。\n输出尾部：${detail}`);
        })();
    }
    return (async () => {
        let t = null;
        await st.planLock(async () => {
            const doc = plan.loadPlan();
            if (doc === null) {
                throw new UsageError(`未找到 ${plan.planJsonPath()}：先 task add 或 migrate 生成任务账本。`);
            }
            const found = plan.findTask(doc, key);
            if (!found)
                throw new UsageError(`没有匹配的任务：${key}`);
            t = found;
            if (sub === "done") {
                t.status = "done";
                t.claimed_by = null;
                t.claimed_at = null;
                // 0.13 审计门：审计开启时自报 done 不再静默绕过——置审计 pending，
                // 看板徽章可见、complete 收尾前可要求补审（runner 结算路径本就过审计轮）。
                if (audit.enabled() && (t.audit || {}).status !== "pass") {
                    t.audit = { ...(t.audit || {}), status: "pending" };
                }
                maybeMilestoneDone(doc, t);
                spec.noteTasksSettled(doc);
                plan.savePlan(doc);
                plan.renderPlanMd(doc, state);
            }
            else if (sub === "blocked") {
                const reason = pos.slice(1).join(" ").trim();
                t.status = "blocked";
                if (reason)
                    t.result = { reason };
                plan.savePlan(doc);
                plan.renderPlanMd(doc, state);
            }
            else if (sub === "todo") {
                // 轻量重开：状态回 todo 之外，把「重开即再 blocked」的残留一并清
                //（attempts/审计轮次不清，重开就失去自动重试资格、审计轮立即再 blocked）
                t.status = "todo";
                t.attempts = 0;
                t.crash_count = 0;
                t.audit = { status: "none", notes: "", rounds: 0 };
                t.claimed_by = null;
                t.claimed_at = null;
                t.result = null;
                t.updated = st.nowIso();
                plan.savePlan(doc);
                plan.renderPlanMd(doc, state);
            }
            else if (sub === "reset") {
                plan.resetTask(t);
                plan.savePlan(doc);
                plan.renderPlanMd(doc, state);
            }
        });
        board.refresh();
        if (sub === "done") {
            console.log(`${t.id} 已完成：${t.title}`);
        }
        else if (sub === "blocked") {
            const reason = pos.slice(1).join(" ").trim();
            console.log(`${t.id} 已标记受阻${reason ? "：" + reason : ""}`);
        }
        else if (sub === "todo") {
            console.log(`${t.id} 已重开为 todo（attempts/审计轮次/崩溃计数已清零）`);
        }
        else if (sub === "reset") {
            console.log(`${t.id} 已重置为 todo：attempts/审计轮次/崩溃计数/租约/验收结果全清，可重新认领。`);
        }
    })();
}
export function cmdNextTask(argv, ctx) {
    const state = st.loadState();
    const hint = hintOf(ctx);
    // 0.13 执行通道钉死：缺省读 config relay.next_task_mode（默认 headless）——
    // MCP 领任务即转无头链，不再把「领取并直接开工」的指令交给当前会话；
    // 小修就地干显式 --mode local（返回现行领取文案）。
    return (async () => {
        let mode = nextTaskMode(guard.loadConfig());
        for (let i = 0; i < argv.length; i++) {
            if (argv[i] === "--mode") {
                const v = argv[i + 1];
                if (v !== "headless" && v !== "local") {
                    throw new UsageError('用法：next-task [--mode headless|local]');
                }
                mode = v;
                i++;
            }
        }
        let lines = [];
        let headlessResult = null;
        await st.planLock(async () => {
            const doc = plan.loadPlan();
            if (!doc || !doc.tasks) {
                console.log("任务账本为空：用 task add 建任务，或按 PLAN.md「当前焦点」直接推进。");
                return;
            }
            plan.releaseStaleClaims(doc);
            const gate = plan.gateBlocked(doc);
            if (gate) {
                console.log(gate);
                return;
            }
            const t = plan.nextActionable(doc);
            if (!t) {
                const blocked = doc.tasks
                    .filter((x) => x.status === "blocked" || x.status === "failed")
                    .map((x) => `${x.id}（${x.status}）`);
                if (!blocked.length) {
                    console.log("全部任务已完成：核对验收后运行 relay.js complete 收尾。");
                }
                else {
                    const reopen = blocked
                        .filter((b) => b.includes("failed"))
                        .map((b) => `node ${hint} task reset ${b.slice(0, b.indexOf("（"))}`);
                    console.log("暂无可执行任务（依赖未满足或租约占用中）。受阻：" + blocked.join("；") +
                        (reopen.length ? `。重开：${reopen.join("；")}（清零 attempts/审计轮次后可再战）` : ""));
                }
                plan.savePlan(doc);
                return;
            }
            const buildLocal = () => {
                const ls = [
                    `【接力·下一任务】${t.id} ${t.title}（里程碑 ${t.milestone || "-"}，${t.status}）`,
                ];
                const deps = t.depends || [];
                if (deps.length)
                    ls.push("依赖已就绪：" + deps.join("、"));
                const v = t.verify || {};
                ls.push("验收：" +
                    (v.type === "shell" && v.cmd ? v.cmd : "手动（完成后附证据再 task done）"));
                const focus = plan.planFocusItems()["下一步精确动作"] || "";
                if (focus && !focus.includes("<")) {
                    ls.push(`PLAN 下一步精确动作：${focus}`);
                }
                ls.push(`领取：node ${hint} task claim ${t.id}；完成即 task verify ${t.id}（手动验收 task done ${t.id}）。`);
                return ls;
            };
            if (mode === "headless") {
                // 0.13 执行通道钉死：任务保持 todo（认领权归 runner），本会话不实施。
                let launched = null;
                let busy = false;
                if (watchdog.chainBusy()) {
                    busy = true;
                }
                else if (process.env.RELAY_NO_SPAWN !== "1" && process.env.RELAY_HEADLESS !== "1") {
                    try {
                        launched = watchdog.spawnChain(["run", "--max", "8"], "chain.log");
                    }
                    catch {
                        launched = null;
                    }
                }
                if (launched !== null || busy) {
                    await st.updateState((cur) => {
                        cur.last_wakeup = launched !== null
                            ? { at: st.nowIso(), via: "next-task-chain", pid: launched }
                            : { at: st.nowIso(), via: "already-running" };
                        return cur;
                    });
                    try {
                        board.refresh();
                    }
                    catch {
                        /* 看板失败不阻断 */
                    }
                    headlessResult = launched !== null
                        ? `【接力·已转无头链】下一任务 ${t.id} ${t.title} 已交由无人值守链执行` +
                            `（pid=${launched}，上限 8 轮，日志 .relay/chain.log）。` +
                            "当前会话不要实施该任务：看进度看看板 board.html，链会逐轮认领推进；" +
                            "需在本会话就地实施请用 relay_next_task(mode=\"local\")。"
                        : "【接力·链已在跑】下一任务 " + t.id + " 将由运行中的无头链认领执行；" +
                            "当前会话不要实施该任务，以免与链冲突。";
                }
                else {
                    lines = buildLocal();
                    lines.push("（无头链未能拉起：受限环境回退本地指引——确需转链请检查 RELAY_NO_SPAWN/RELAY_HEADLESS）");
                }
            }
            else {
                lines = buildLocal();
            }
            plan.savePlan(doc);
        });
        const out = mode === "headless"
            ? (headlessResult ?? (lines.length ? lines.join("\n") : null))
            : lines.length
                ? lines.join("\n")
                : null;
        if (out)
            console.log(out);
    })();
}
export function cmdVerify(argv, ctx) {
    if (!argv.length)
        throw new UsageError("用法：verify T1");
    return cmdTask(["verify", ...argv], ctx);
}
// --------------------------------------------------------------------------- #
// chain reset（0.13 清障重启：熔断后一条命令恢复，不再手改 plan.json）          #
// --------------------------------------------------------------------------- #
export function cmdChain(argv, ctx) {
    const sub = argv[0] || "";
    if (sub === "reset")
        return cmdChainReset(argv.slice(1), ctx);
    throw new UsageError('用法：chain <reset>（清障重启：预算/ALERT/残锁全清，之后可重新 run）');
}
export async function cmdChainReset(_argv, _ctx) {
    // 预算熔断/无进展熔断/watchdog ALERT 之后 run 启动即退——全手动清理清单（8 项里
    // 曾有 2 项只能手改 plan.json）收拢为一条命令。
    if (watchdog.chainBusy()) {
        console.log("链正在运行（chain.lock 被占）：先等链停或 relay.js watchdog 层处置，再 chain reset。");
        return;
    }
    const removed = [];
    for (const name of ["ALERT.md", "watchdog.json", "chain.lock", "chain.log"]) {
        const p = path.join(st.relayDir(), name);
        try {
            fs.unlinkSync(p);
            removed.push(name);
        }
        catch {
            /* 本就没有 */
        }
    }
    let usedRounds = 0;
    await st.planLock(async () => {
        const doc = plan.loadPlan();
        if (!doc)
            return;
        doc.budget = doc.budget || {};
        doc.budget.used_rounds = 0;
        doc.budget.used_restarts = 0;
        usedRounds = Number.parseInt(String(doc.budget.used_rounds ?? 0), 10) || 0;
        plan.savePlan(doc);
    });
    try {
        fs.unlinkSync(path.join(st.relayDir(), "heartbeat"));
        removed.push("heartbeat（重置）");
    }
    catch {
        /* 本就没有 */
    }
    await watchdog.cmdReset([], null); // watchdog 采样/日志重置（幂等）
    try {
        board.refresh();
    }
    catch {
        /* 看板失败不阻断 */
    }
    console.log(`链已清障：used_rounds=${usedRounds}（清零）、used_restarts=0，` +
        `删除 ${removed.length ? removed.join(", ") : "（无文件）"}。可重新 relay.js run。`);
}
// --------------------------------------------------------------------------- #
// phase（有账本时是 task 的兼容别名）                                          #
// --------------------------------------------------------------------------- //
function phaseViaTasks(sub, rest, ctx) {
    // 有任务账本时，phase 命令作为 task 的兼容别名。rest 是标题词。
    if (sub === "list")
        return cmdTask(["list"], ctx);
    if (sub === "add") {
        const title = rest.join(" ").trim().replace(/^P\d+\s+/, "");
        if (!title)
            throw new UsageError('用法：phase add "P2 阶段名"');
        return cmdTask(["add", title], ctx);
    }
    if (sub === "done") {
        return (async () => {
            const key = rest.join(" ").trim();
            if (!key)
                throw new UsageError("用法：phase done P2");
            const state = st.loadState();
            const cur = state.current_milestone;
            const doc = plan.loadPlan();
            for (const t of doc?.tasks || []) {
                if ((t.status === "todo" || t.status === "doing") &&
                    t.title.includes(key) &&
                    (!cur || t.milestone === null || t.milestone === cur)) {
                    return cmdTask(["done", t.id], ctx);
                }
            }
            throw new UsageError(`没有未完成任务匹配「${key}」。`);
        })();
    }
    throw new UsageError("用法：phase [list|add <名称>|done <名称>]");
}
export function cmdPhase(argv, ctx) {
    const sub = argv[0] || "list";
    const doc = plan.loadPlan();
    if (doc && doc.tasks)
        return phaseViaTasks(sub, argv.slice(1), ctx);
    // —— 0.x 刮取路径（无任务账本时，行为不变） ——
    return (async () => {
        const lines = plan.planLines();
        const span = plan.sectionSpan(lines, "阶段拆解");
        if (sub === "list") {
            if (!span) {
                console.log('PLAN.md 没有「阶段拆解」段落。用 phase add "P1 …" 自动创建。');
                return;
            }
            const [start, end] = span;
            const body = lines
                .slice(start + 1, end)
                .filter((line) => line.trim().startsWith("- ["));
            console.log(body.length ? body.join("\n") : "（空）");
            return;
        }
        if (sub === "add") {
            if (argv.length < 2)
                throw new UsageError('用法：phase add "P2 阶段名"');
            let name = argv.slice(1).join(" ").trim();
            if (!name.startsWith("- [ ] ") && !name.startsWith("- [x] "))
                name = "- [ ] " + name;
            if (span) {
                const [start, end] = span;
                let insertAt = end;
                while (insertAt > start + 1 && !lines[insertAt - 1].trim())
                    insertAt -= 1;
                lines.splice(insertAt, 0, name);
            }
            else {
                const anchor = plan.sectionSpan(lines, "决策与死路");
                const at = anchor ? anchor[0] : lines.length;
                lines.splice(at, 0, "## 阶段拆解（当前里程碑内，可选）", "", name, "");
            }
            plan.writePlan(lines);
            console.log(`已添加阶段：${name}`);
            return;
        }
        if (sub === "done") {
            if (argv.length < 2)
                throw new UsageError("用法：phase done P2");
            const key = argv.slice(1).join(" ").trim();
            if (!span)
                throw new UsageError("PLAN.md 没有「阶段拆解」段落。");
            const [start, end] = span;
            let hit = 0;
            for (let i = start + 1; i < end; i++) {
                if (lines[i].trim().startsWith("- [ ]") && lines[i].includes(key)) {
                    lines[i] = lines[i].replace("- [ ]", "- [x]");
                    hit += 1;
                }
            }
            if (!hit)
                throw new UsageError(`没有未完成阶段匹配「${key}」。`);
            plan.writePlan(lines);
            console.log(`已标记完成：${key}`);
            return;
        }
        throw new UsageError("用法：phase [list|add <名称>|done <名称>]");
    })();
}
// --------------------------------------------------------------------------- #
// digest / handoff / skip / auto / complete / next / migrate                    #
// --------------------------------------------------------------------------- #
export function cmdDigest(_argv, _ctx) {
    console.log(plan.planDigest(st.loadState()));
}
export function cmdHandoff(argv, ctx) {
    return (async () => {
        const given = argv[0] || latestHandoffFile();
        let resolved = given;
        if (resolved && !path.isAbsolute(resolved)) {
            resolved = path.join(st.projectRoot(), resolved);
        }
        if (!resolved || !fs.existsSync(resolved)) {
            throw new UsageError(`交接文档不存在：${given || "(journal/ 下没有 HANDOFF-*.md)"}\n先用编辑工具写好交接文档，再来登记。`);
        }
        const rel = path.relative(st.projectRoot(), resolved);
        const [s, auto, state] = await st.updateState((cur) => {
            const sess = st.registerSession(cur, st.currentSessionIdEnv());
            sess.handoff = rel;
            sess.ended = st.nowIso();
            sess.status = "done";
            const noAuto = process.env.RELAY_NO_AUTO === "1";
            const ar = cur.auto_relay === undefined ? true : cur.auto_relay;
            const doAuto = cur.status === "active" && !!ar && !noAuto;
            if (doAuto)
                cur.pending_auto_relay = true;
            return [sess, doAuto, cur];
        });
        let tail = "收尾前确认 PLAN.md 的「当前焦点/下一步精确动作」已是最新——那是新会话的第一入口。\n" +
            "新会话里说「接力」或运行 /relay next 即可续作。";
        if (auto) {
            // 通道钉死（代码级拉链）：auto_relay 开启时 CLI 直接 spawn 无头链，不再依赖
            // 会话内模型照文案执行——relay.md 旧 CronCreate 文案、Stop 断链文案分歧导致的
            // cron/desktop/同会话续跑抖动就此根除。spawn 失败才回退指引文案（仍置位
            // pending_auto_relay，链没起来时 Stop 钩子会再拦）。
            let launched = null;
            let busy = false;
            if (watchdog.chainBusy()) {
                busy = true;
            }
            else if (process.env.RELAY_HEADLESS !== "1" &&
                process.env.RELAY_NO_SPAWN !== "1" // 测试逃生口/显式关闭：不真拉链，走指引文案
            ) {
                try {
                    launched = watchdog.spawnChain(["run", "--max", "8"], "chain.log");
                }
                catch {
                    launched = null; // spawn 异常 → 走回退文案
                }
            }
            if (launched !== null || busy) {
                await st.updateState((cur) => {
                    cur.pending_auto_relay = false; // 链已接管（或已在跑），防重位清掉
                    cur.last_wakeup = launched !== null
                        ? { at: st.nowIso(), via: "handoff-chain", pid: launched }
                        : { at: st.nowIso(), via: "already-running" };
                    return cur;
                });
                tail += launched !== null
                    ? `\n\n【自动接力】接力链已拉起（pid=${launched}，上限 8 轮）：无头会话逐轮认领任务推进，` +
                        "日志 .relay/chain.log。告知用户：接力链已启动，本会话可以关闭。"
                    : "\n\n【自动接力】接力链已在运行（chain.lock 被占）——续作由既有链接管，本会话可以关闭。";
            }
            else {
                tail += brief.autoRelayNotice(state, capsOf(ctx), hintOf(ctx));
            }
        }
        const n = findings.countSessionFindings(state, s.n);
        if (n) {
            tail +=
                `\n提示：本会话在 .relay/findings.md 记了 ${n} 条发现——` +
                    "确认关键项已摘录进 HANDOFF 的「关键决策与死路」。";
        }
        console.log(`交接已登记：会话 #${s.n}（${s.session_id}）→ ${rel}\n\n${tail}`);
    })();
}
export function cmdSkip(_argv, _ctx) {
    return (async () => {
        const s = await st.updateState((state) => {
            const sess = st.registerSession(state, st.currentSessionIdEnv());
            sess.status = "skipped";
            return sess;
        });
        console.log(`会话 #${s.n} 已标记为 skipped，Stop 钩子不再提醒交接。`);
    })();
}
export function cmdAuto(argv, ctx) {
    return (async () => {
        const sub = argv[0] || "show";
        const state = await st.updateState((cur) => {
            if (sub === "on") {
                cur.auto_relay = true;
            }
            else if (sub === "off") {
                cur.auto_relay = false;
            }
            else if (sub === "delay") {
                const raw = argv[1];
                if (!raw || !/^\d+$/.test(raw) || Number.parseInt(raw, 10) < 1) {
                    throw new UsageError("用法：auto delay <分钟数≥1>（给用户关闭旧会话留出时间）");
                }
                cur.auto_relay_delay = Number.parseInt(raw, 10);
            }
            else if (sub !== "show") {
                throw new UsageError("用法：auto [on|off|delay N]");
            }
            return cur;
        });
        const mode = state.auto_relay ? "开启" : "关闭";
        const caps = capsOf(ctx);
        const sm = caps ? scheduleMode(caps) : "manual";
        let how;
        if (sm === "headless") {
            how =
                "开启时每次交接登记后，脚本直接拉起无人值守接力链（代码级拉链，0.12.0）：" +
                    "无头会话逐轮认领任务推进，直到计划完成或熔断；拉链失败才回退指引文案。";
        }
        else {
            how = "开启时交接登记后会提示开新会话接力；本宿主无可编程排程，需人工开新会话。";
        }
        console.log(`自动接力：${mode}（延迟 ${state.auto_relay_delay ?? 2} 分钟）。\n` +
            `${how}\n` +
            "要求：桌面端保持运行；自动化任务默认全自动权限模式——若环境权限策略要求逐工具确认，接力会停在授权上。");
    })();
}
export function cmdComplete(_argv, ctx) {
    return (async () => {
        await st.updateState((state) => {
            state.status = "done";
            state.pending_auto_relay = false;
            for (const s of state.sessions || []) {
                if (s.status === "active") {
                    s.status = "done";
                    s.ended = s.ended || st.nowIso();
                }
            }
            return state;
        });
        await spec.complete(); // 账本阶段同步收尾（无 plan.json 时为空操作）
        board.refresh();
        let tail = "";
        if (board.hubRegistry()) {
            tail = `\n看板 Hub 仍在运行——看完了记得收：node ${hintOf(ctx)} board stop`;
        }
        console.log(`计划已置为 done。
若还有无人值守链在跑，请同时在 .relay/PLAN.md 顶部写入：<!-- RELAY:EXIT -->（链据此停止）${tail}`);
    })();
}
export function cmdNext(_argv, ctx) {
    const state = st.loadState();
    if (state.status !== "active") {
        console.log("计划已结束（status=done），无需接力。");
        return;
    }
    st.registerSession(state, st.currentSessionIdEnv());
    st.saveState(state);
    console.log(brief.relayBriefing(state, "next", false, capsOf(ctx), hintOf(ctx)));
    console.log("\n（本简报同时由 SessionStart 钩子在每次新会话自动注入。）");
}
export function cmdMigrate(_argv, _ctx) {
    // 从旧版 PLAN.md 生成 plan.json 任务账本（一次性迁移）
    if (!fs.existsSync(path.join(st.relayDir(), "PLAN.md"))) {
        throw new UsageError("未找到 PLAN.md：migrate 需要旧版计划文件。");
    }
    const state = st.loadState();
    const doc = plan.loadPlan() || plan.newPlanDoc(state.project || path.basename(st.projectRoot()));
    const [milestones, scraped, cur] = plan.scrapePlanMd();
    if (milestones.length)
        doc.milestones = milestones;
    const existing = new Set((doc.tasks || []).map((t) => t.title));
    let added = 0;
    for (const item of scraped) {
        if (existing.has(item.title))
            continue;
        const task = plan.addTask(doc, item.title, cur);
        if (item.done)
            task.status = "done";
        added += 1;
    }
    plan.savePlan(doc);
    plan.renderPlanMd(doc, state);
    const total = (doc.tasks || []).length;
    console.log(`已生成 ${plan.planJsonPath()}：里程碑 ${doc.milestones.length} 个，` +
        `任务共 ${total} 条（本次新增 ${added}）。`);
    console.log("此后 PLAN.md 的「里程碑/阶段拆解」由 task/phase 命令渲染；散文段照旧自由维护。");
}
// --------------------------------------------------------------------------- #
// watchdog / run / audit 转发                                                  #
// --------------------------------------------------------------------------- #
export function cmdWatchdog(argv, ctx) {
    return watchdog.cmdWatchdog(argv, ctx);
}
export function nextTaskMode(cfg) {
    // 0.13 起缺省 headless：MCP 领任务即转无头链；小修就地干用 local。
    const relay = cfg?.relay;
    const v = relay && typeof relay === "object" ? relay.next_task_mode : undefined;
    return v === "local" ? "local" : "headless";
}
function segOf(cfg, name) {
    const seg = cfg[name];
    return seg && typeof seg === "object" && !Array.isArray(seg)
        ? seg
        : {};
}
export async function cmdDoctor(_argv, _ctx) {
    // 配置生效值一览 + 模型链路诊断：一眼看出「配了什么、生效没有」。
    try {
        await diagnostics.refreshModelCatalog(); // 模型可用清单要 API 目录证实（0.14）
    }
    catch {
        /* 拉取失败按缓存/磁盘规则展示 */
    }
    const cfg = guard.loadConfig();
    const lines = [];
    lines.push(`项目根：${st.projectRoot()}`);
    const runner = segOf(cfg, "runner");
    lines.push(`runner：round_timeout=${runner.round_timeout_secs ?? 7200}s idle_timeout=${runner.round_idle_timeout_secs ?? 900}s backoff=${JSON.stringify(runner.backoff_secs ?? [30, 120, 300])} agent_cmd=${runner.agent_cmd ? "（自定义）" : "（预设）"}`);
    const audit = segOf(cfg, "audit");
    lines.push(`audit：enabled=${audit.enabled === true ? "开" : "关（缺省）"} max_rounds=${audit.max_rounds ?? 2}`);
    const wd = segOf(cfg, "watchdog");
    lines.push(`watchdog：heartbeat_stale=${wd.heartbeat_stale_secs ?? 600}s check_interval=${wd.check_interval_secs ?? 300}s`);
    const bd = segOf(cfg, "board");
    lines.push(`board：scan_roots=${JSON.stringify(bd.scan_roots ?? ["~/projects"])} scan_depth=${bd.scan_depth ?? 3}`);
    lines.push(`relay：next_task_mode=${nextTaskMode(cfg)}（headless=MCP 领任务转无头链）`);
    lines.push("");
    for (const l of diagnostics.renderModelDiag(diagnostics.modelDiagnostics()))
        lines.push(l);
    console.log(lines.join("\n"));
}
