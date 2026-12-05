// audit —— 审计轮：独立会话质量门（只审不改）、打回结算与轮次上限。
//
// 设计铁律：判定只看确定性信号——`.relay/audit/<id>-N.md` 的首行 PASS/FAIL、
// 账本 `audit` 字段、出会话退出码；不信模型自述。审计会话是独立无头会话，
// 唯一产物是结论文件，绝不改代码/账本（提示词里写死）。
//
// 流程（由 runner.settleTask 驱动，也可 `relay.js audit <task>` 手动重审）：
//   verify 通过 → startRound（rounds+1，status=pending）→ 起审计会话
//   → readConclusion 首行判定 → apply：
//        PASS → 任务 done（audit.status=pass）
//        FAIL → 任务回 todo，意见注入下轮开场简报（audit.notes）
//        rounds > audit.max_rounds（缺省 2）→ blocked + .relay/ALERT.md
//   审计会话崩溃/没产出结论文件 = 无有效结论 → 视为 FAIL（确定性，不猜）。
//   done 结算尾巴：cleanup 命令确定性执行 → git status 裸文件报告（对比 deliver）。
//
// 开关：`.relay/config.json` 的 `audit.enabled`（缺省 false，保持既有行为）；
// `audit.max_rounds` 覆盖轮次上限。坏值回退缺省，不让链条停摆。
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as constitution from "./constitution.js";
import * as plan from "./plan.js";
import * as st from "./state.js";
export const AUDIT_DIR = "audit";
export const MAX_AUDIT_ROUNDS = 2; // audit.rounds 超过此值 → blocked + ALERT
export const SESSION_TIMEOUT = 1800; // 审计会话缺省超时（秒；runner 传入轮超时覆盖）
export const CLEANUP_TIMEOUT = 120; // cleanup 命令超时
export const GIT_TIMEOUT = 30;
// --------------------------------------------------------------------------- #
// 配置（.relay/config.json 的 audit 段；缺省/损坏按内置值）                      #
// --------------------------------------------------------------------------- #
function cfg() {
    try {
        const parsed = JSON.parse(fs.readFileSync(path.join(st.relayDir(), "config.json"), "utf-8"));
        const a = parsed && typeof parsed === "object" ? parsed.audit : null;
        return a && typeof a === "object" && !Array.isArray(a) ? a : {};
    }
    catch {
        return {};
    }
}
export function enabled() {
    // 审计质量门开关，缺省关闭（不改变既有 runner 行为；T10 文档说明）
    const value = cfg().enabled;
    if (typeof value === "string") {
        return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
    }
    return value === true;
}
export function maxRounds() {
    const n = Number.parseInt(String(cfg().max_rounds ?? MAX_AUDIT_ROUNDS), 10);
    return Number.isFinite(n) && n >= 1 ? n : MAX_AUDIT_ROUNDS;
}
export function auditDir() {
    return path.join(st.relayDir(), AUDIT_DIR);
}
export function docPath(taskId, roundNo) {
    return path.join(auditDir(), `${taskId}-${roundNo}.md`);
}
// --------------------------------------------------------------------------- #
// 审计提示词：验收标准 + 宪法清单 + 交付清单 + git 裸文件                       #
// --------------------------------------------------------------------------- #
function checklistItems(constitutionText) {
    // 宪法正文 → 编号条目清单（也接受已拆好的列表）
    if (Array.isArray(constitutionText)) {
        return constitutionText.map((x) => String(x).trim()).filter(Boolean);
    }
    const lines = [];
    for (const line of (constitutionText || "").split("\n")) {
        const s = line.trim();
        if (s && /^[0-9]/.test(s[0]) && s.slice(0, 4).includes("."))
            lines.push(s);
    }
    return lines;
}
function porcelainPath(line) {
    // git status --porcelain 行 → 路径（处理改名与带引号路径）
    let raw = line.length > 3 ? line.slice(3).trim() : line.trim();
    if (raw.includes(" -> "))
        raw = raw.split(" -> ")[1];
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"'))
        raw = raw.slice(1, -1);
    return raw;
}
function covered(p, deliver) {
    const norm = path.normalize(p).replaceAll("\\", "/").replace(/\/+$/, "");
    for (const entry of deliver || []) {
        const d = path.normalize(String(entry)).replaceAll("\\", "/").replace(/\/+$/, "");
        if (d && (norm === d || norm.startsWith(d + "/")))
            return true;
    }
    return false;
}
export function gitDirty(root) {
    // 工作区脏文件（porcelain 行），剔除 .relay/ 内部账本与产物
    const cwd = root || st.projectRoot();
    let r;
    try {
        r = spawnSync("git", ["status", "--porcelain"], {
            cwd, encoding: "utf-8", timeout: GIT_TIMEOUT * 1000,
        });
    }
    catch {
        return [];
    }
    if (r.status !== 0)
        return [];
    const rows = [];
    for (const line of (r.stdout || "").split("\n")) {
        if (!line.trim())
            continue;
        const p = porcelainPath(line);
        if (p === ".relay" || p.startsWith(".relay/"))
            continue;
        rows.push(line.replace(/\s+$/, ""));
    }
    return rows;
}
export function bareFiles(dirty, deliver) {
    // 脏文件里不在任何 deliver 登记路径下的行（= 裸文件，未完成信号）
    return dirty.filter((line) => !covered(porcelainPath(line), deliver));
}
export function buildPrompt(task, constitutionText, gitDirtyRows, roundNo = 1) {
    // 审计会话提示词：验收标准 + 宪法清单 + deliver 清单 + 裸文件 + 结论格式
    const cText = constitutionText === undefined ? constitution.load() : constitutionText;
    const checklist = checklistItems((cText || ""));
    const v = task.verify || {};
    const verifyDesc = v.type === "shell" && v.cmd
        ? `真实执行（可复跑）：\`${v.cmd}\``
        : "手动验收：对照交付物逐项检查";
    const deliver = (task.deliver || []).map((p) => String(p));
    const bare = bareFiles(gitDirtyRows || [], deliver);
    const a = task.audit || {};
    const prevNotes = (a.notes || "").trim();
    const outPath = `.relay/audit/${task.id}-${roundNo}.md`;
    const lines = [
        "# 独立审计轮（只审不改）",
        "",
        "你是独立审计会话：对照验收标准与项目宪法审查本次任务产物，产出一份结论文件。",
        "纪律：只读审查；不要修改任何代码/账本，不要运行 task done/verify/claim，" +
            "不要继续实施任务；结论文件是唯一产物。",
        "",
        `## 任务\n${task.id} ${task.title ?? ""}` +
            `（里程碑 ${task.milestone || "-"}，第 ${roundNo} 轮审计）`,
        "",
        "## 验收标准",
        `- ${verifyDesc}`,
        "",
        "## 交付物（deliver 登记路径）",
    ];
    const deliverLines = deliver.map((p) => `- \`${p}\``);
    lines.push(...(deliverLines.length ? deliverLines : ["- （未登记 deliver：以裸文件清单与验收标准为准）"]));
    lines.push("", "## 项目宪法清单（逐条对照）");
    const checklistLines = checklist.map((c) => `- ${c}`);
    lines.push(...(checklistLines.length ? checklistLines : ["- （宪法缺失：按验收标准与交付物审查）"]));
    lines.push("", "## git 裸文件（工作区有但不在 deliver 登记路径）");
    const bareLines = bare.map((line) => `- ${line}`);
    lines.push(...(bareLines.length ? bareLines : ["- （无）"]));
    if (prevNotes) {
        lines.push("", "## 上轮审计意见（本轮须确认是否已整改）", prevNotes);
    }
    lines.push("", "## 结论文件（必须落盘）", `把结论写到 \`${outPath}\`：`, "- 第 1 行只能是 `PASS` 或 `FAIL`（其他任何内容都按 FAIL 处理）；", "- 第 2 行起逐条列出意见：FAIL 必须给出可执行的整改项（文件:行号或命令），" +
        "PASS 列出核对过的条目；", "- 判定标准：验收标准是否被真实满足、宪法条目是否逐条守住、" +
        "裸文件是否属于交付物；任何一条不满足即 FAIL。");
    return lines.join("\n");
}
// --------------------------------------------------------------------------- #
// 结论解析与账本回写                                                            #
// --------------------------------------------------------------------------- #
function cleanFirstLine(line) {
    return line.trim().replace(/^[#*>-\s\t]+/, "").trim().toUpperCase();
}
export function parseConclusion(text) {
    // 结论文件 → [PASS|FAIL|None, 意见文本]。
    // 只认首个非空行：PASS 开头 = 通过；FAIL 开头 = 打回；其余 = 无有效结论。
    const lines = (text || "").split("\n");
    for (let i = 0; i < lines.length; i++) {
        if (!lines[i].trim())
            continue;
        const head = cleanFirstLine(lines[i]);
        if (head.startsWith("PASS"))
            return ["pass", lines.slice(i + 1).join("\n").trim()];
        if (head.startsWith("FAIL"))
            return ["fail", lines.slice(i + 1).join("\n").trim()];
        return [null, ""];
    }
    return [null, ""];
}
export function readConclusion(taskId, roundNo) {
    // 读结论文件 → [verdict|None, notes, path]；文件缺失/不可读记无有效结论
    const p = docPath(taskId, roundNo);
    let text;
    try {
        text = fs.readFileSync(p, "utf-8");
    }
    catch {
        return [null, "", p];
    }
    const [verdict, notes] = parseConclusion(text);
    return [verdict, notes, p];
}
export async function startRound(taskId) {
    // 锁内开一轮审计：rounds+1、status=pending；返回轮次（任务不存在返回 null）
    return plan.updatePlan((doc) => {
        if (!doc)
            return null;
        const t = plan.findTask(doc, taskId);
        if (!t)
            return null;
        const a = t.audit && typeof t.audit === "object" ? t.audit : { status: "none", notes: "", rounds: 0 };
        t.audit = a;
        a.rounds = (Number.parseInt(String(a.rounds ?? 0), 10) || 0) + 1;
        a.status = "pending";
        t.updated = st.nowIso();
        return a.rounds;
    });
}
function appendAlert(task, notes) {
    // 审计轮次超限的告警：ALERT.md 存在即人工介入信号（追加，不覆盖他源告警）
    const p = path.join(st.relayDir(), "ALERT.md");
    const ok = notes ? notes.split("\n").slice(-3).join("，") : "（审计未给意见）";
    const rounds = Number.parseInt(String((task.audit || {}).rounds ?? 0), 10) || 0;
    const block = `\n## 审计轮次超限：${task.id} ${task.title ?? ""}\n` +
        `- 时间：${st.nowIso()}\n` +
        `- 审计 ${rounds} 轮未通过，任务已 blocked。\n` +
        `- 最近意见：${ok}\n` +
        `- 处置：人工审查整改后运行 \`relay.js task todo ${task.id}\` 重开，` +
        `再 \`relay.js audit ${task.id}\` 手动重审。\n`;
    try {
        let existing;
        try {
            existing = fs.readFileSync(p, "utf-8");
        }
        catch {
            existing = "# ALERT：无人值守链需要人工介入\n";
        }
        st.atomicWrite(p, existing.replace(/\n+$/, "") + "\n" + block);
        return p;
    }
    catch {
        return null;
    }
}
export function apply(task, verdict, notes = "") {
    // 把审计结论回写任务（就地修改，调用方负责持锁保存）。
    // PASS → status=pass + 任务 done；FAIL → status=fail + 任务回 todo，
    // notes 注入下轮简报；rounds > maxRounds() → blocked + ALERT。
    // 返回任务新状态（done/todo/blocked）。
    const a = task.audit && typeof task.audit === "object"
        ? task.audit
        : { status: "none", notes: "", rounds: 0 };
    task.audit = a;
    task.claimed_by = null;
    task.claimed_at = null;
    task.updated = st.nowIso();
    if (verdict === "pass") {
        a.status = "pass";
        if (notes)
            a.notes = notes;
        task.status = "done";
        return "done";
    }
    a.status = "fail";
    a.notes = (notes || "").trim();
    if ((Number.parseInt(String(a.rounds ?? 0), 10) || 0) > maxRounds()) {
        task.status = "blocked";
        appendAlert(task, a.notes);
        return "blocked";
    }
    task.status = "todo";
    return "todo";
}
export function settle(task, _doc) {
    // 读 `.relay/audit/<id>-N.md` 首行判定并回写 task；返回 pass|fail。
    // `doc` 参数保留设计签名（账本对象），结算按 task 内 audit.rounds 定位结论文件。
    const rounds = Number.parseInt(String((task.audit || {}).rounds ?? 0), 10) || 0;
    let [verdict, notes] = readConclusion(task.id, rounds);
    if (verdict === null) {
        verdict = "fail";
        notes = notes || `审计结论缺失（${docPath(task.id, rounds)}），视为未放行`;
    }
    apply(task, verdict, notes);
    return verdict;
}
// --------------------------------------------------------------------------- #
// 会话启动（独立无头会话）与 CLI 手动重审                                        #
// --------------------------------------------------------------------------- #
export async function runSession(prompt, tpl, agent, timeoutSecs, logRel) {
    // 起独立审计无头会话并等它结束；返回 exit 记录（同 runner：超时/僵尸为 "timeout"/"idle"）。
    // 提示词经环境变量注入（runner.renderAgentCmd），不拼进命令行：
    // 宪法条目/上轮意见里的 ``$``、反引号、引号不会被 shell 展开或命令替换。
    // 0.13：logRel 给定时输出 tee 到该相对路径（.relay/ 下），供看板/健康检查回看。
    const runner = await import("./runner.js"); // 延迟导入：runner 反向依赖本模块，避免模块环
    const [cmd, extraEnv] = runner.renderAgentCmd(tpl, prompt, st.projectRoot());
    const env = { ...process.env, ...extraEnv };
    env.RELAY_NO_AUTO = "1"; // 排程权归 runner
    env.RELAY_HEADLESS = "1"; // 无头能力降级
    console.log(`[chain] 审计轮启动（宿主 ${agent || "自定义"}，输出 ` +
        `${path.join(st.relayDir(), AUDIT_DIR)}/）`);
    let file = null;
    if (logRel) {
        try {
            const abs = path.join(st.relayDir(), logRel);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            file = fs.createWriteStream(abs, { flags: "a" });
        }
        catch {
            file = null;
        }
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
    const { rec } = await runner.waitProc(child, (timeoutSecs || SESSION_TIMEOUT) * 1000, 0);
    try {
        file?.end();
    }
    catch {
        /* 关流失败无碍 */
    }
    return rec;
}
export async function cmdAudit(argv, ctx) {
    // 手动重审：relay.js audit <task>（忽略 audit.enabled，人工显式要求即执行）
    const runner = await import("./runner.js"); // 延迟导入（模板解析在 runner）
    if (!argv.length) {
        console.error("用法：audit <T#>（手动起独立审计会话重审指定任务）");
        process.exit(1);
    }
    const key = argv[0];
    const doc = plan.loadPlan();
    if (!doc) {
        console.error(`未找到 ${plan.planJsonPath()}：先 task add 建立任务账本。`);
        process.exit(1);
    }
    const task = plan.findTask(doc, key);
    if (!task) {
        console.error(`没有匹配的任务：${key}`);
        process.exit(1);
    }
    if (task.status === "blocked") {
        console.error(`${task.id} 处于 blocked：先整改并 task todo ${task.id}，再手动 audit。`);
        process.exit(1);
    }
    if (task.status === "doing" && task.claimed_by) {
        console.log(`[audit] ${task.id} 正被「${task.claimed_by}」持有——审计照跑，结论以文件为准`);
    }
    const [tpl, agent] = runner.templateFor({ agent: null }, ctx);
    const roundNo = await startRound(task.id);
    if (roundNo === null) {
        console.error(`${task.id} 审计轮启动失败：任务已不在账本。`);
        process.exit(1);
    }
    fs.mkdirSync(auditDir(), { recursive: true });
    const fresh = plan.findTask(plan.loadPlan() || {}, task.id) || task;
    const prompt = buildPrompt(fresh, constitution.load(), gitDirty(), roundNo);
    const started = Date.now();
    const exitRec = await runSession(prompt, tpl, agent);
    let [verdict, notes, verdictPath] = readConclusion(task.id, roundNo);
    if (verdict === null) {
        verdict = "fail";
        notes = (notes ? notes + "\n" : "") +
            `审计会话未产出有效结论（exit=${exitRec}），视为未放行`;
    }
    const status = await plan.updatePlan(async (doc2) => {
        if (!doc2)
            return null;
        const t2 = plan.findTask(doc2, task.id);
        if (!t2)
            return null;
        t2.attempts = (Number.parseInt(String(t2.attempts ?? 0), 10) || 0) + 1;
        const applied = apply(t2, verdict, notes);
        if (applied === "done") {
            const spec = await import("./spec.js");
            spec.noteTasksSettled(doc2);
        }
        return applied;
    });
    const board = await import("./board.js");
    board.refresh();
    const rel = path.relative(st.projectRoot(), verdictPath);
    const secs = Math.round((Date.now() - started) / 100) / 10;
    console.log(`[audit] ${task.id} 第 ${roundNo} 轮审计：${verdict.toUpperCase()} → ${status}` +
        `（${roundNo} 轮，${secs}s，exit=${exitRec}）\n` +
        `  结论：${rel}`);
    if (status === "todo") {
        console.log("  打回意见已写入 audit.notes，下轮开场简报自动带上。");
    }
    else if (status === "blocked") {
        console.log("  审计轮次超限：已写 .relay/ALERT.md，人工介入后 task todo 重开。");
    }
    if (status === "done")
        doneTail(fresh);
    return verdict === "pass" ? 0 : 1;
}
// --------------------------------------------------------------------------- #
// done 结算尾巴：cleanup + 裸文件报告                                            #
// --------------------------------------------------------------------------- #
export function doneTail(task, root) {
    // done 结算尾巴（确定性脚本）：执行 cleanup → git 裸文件报告。
    // 返回 [cleanup 退出码|None, 裸文件行列表]。cleanup 失败只告警不翻状态
    // （验收与审计都已放行，清理失败记日志待人工确认）。
    const cwd = root || st.projectRoot();
    const cmd = (task.cleanup || "").trim();
    let rc = null;
    if (cmd) {
        try {
            const r = spawnSync("/bin/sh", ["-c", cmd], {
                cwd, encoding: "utf-8", timeout: CLEANUP_TIMEOUT * 1000,
            });
            rc = r.status;
            if (rc !== 0) {
                const tail = ((r.stderr || "") + (r.stdout || "")).trim().slice(-200);
                console.log(`[chain] cleanup 失败（exit ${rc}）：${cmd}\n  ${tail}`);
            }
        }
        catch (err) {
            rc = -1;
            console.log(`[chain] cleanup 执行异常：${cmd}（${err?.message || err}）`);
        }
    }
    const dirty = gitDirty(cwd);
    const bare = bareFiles(dirty, task.deliver || []);
    if (bare.length) {
        console.log(`[chain] done 尾检：${task.id} 有 ${bare.length} 个裸文件（不在 deliver），` +
            "人工确认归属：");
        for (const line of bare.slice(0, 10))
            console.log(`  ${line}`);
    }
    else {
        console.log(`[chain] done 尾检：${task.id} cleanup=${cmd ? "已执行" : "无"}，无裸文件`);
    }
    return [rc, bare];
}
