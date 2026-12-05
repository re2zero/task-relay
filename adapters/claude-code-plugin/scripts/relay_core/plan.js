// plan —— 计划层：PLAN.md（人读视图 + 散文真相）与 plan.json（任务真相）。
//
// PLAN.md 的散文段（目标/决策死路）人与模型自由维护；「里程碑/阶段拆解」两段
// 在任务账本存在时由 renderPlanMd 渲染生成；plan.json 是任务的机器真相
// （状态、依赖、验收、认领租约）。无 plan.json 的旧项目全部走 0.x 刮取路径，
// 行为不变（黄金样本锁定）。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as fd from "./findings.js";
import * as st from "./state.js";
import { pyJsonIndented } from "./pyjson.js";
export const PLAN_TEMPLATE = `# 项目计划：{name}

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
     每个阶段收尾把发现/错误写进 .relay/findings.md：relay.js note "…"
     阶段维护命令：relay.js phase add|done|list -->

- [ ] P1 <本里程碑第一步，一句话可验收>

## 决策与死路（追加式）
- {date} 初始化计划。

## 接力索引
- 会话账本：\`.relay/state.json\`
- 交接文档：\`.relay/journal/HANDOFF-*.md\`（以最新为准）
- 约定：\`.relay/\` 建议纳入版本库（团队接力）；个人项目可自行 gitignore。
`;
// --------------------------------------------------------------------------- #
// PLAN.md 刮取（0.x 路径；无任务账本时的日常路径与 migrate 的一次性路径）        #
// --------------------------------------------------------------------------- #
export function planLines() {
    try {
        return fs.readFileSync(path.join(st.relayDir(), "PLAN.md"), "utf-8").split("\n");
    }
    catch {
        return [];
    }
}
export function writePlan(lines) {
    st.atomicWrite(path.join(st.relayDir(), "PLAN.md"), lines.join("\n").replace(/\n+$/, "") + "\n");
}
export function sectionSpan(lines, titleKeyword) {
    // 返回 [start, end)：`## ` 标题含 keyword 的段落行区间（end 不含）
    let start = null;
    for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith("## ") && lines[i].includes(titleKeyword)) {
            start = i;
            break;
        }
    }
    if (start === null)
        return null;
    let end = lines.length;
    for (let j = start + 1; j < lines.length; j++) {
        if (lines[j].startsWith("## ")) {
            end = j;
            break;
        }
    }
    return [start, end];
}
export function openPhases(limit = 5) {
    // 当前里程碑内未完成的阶段条目（跳过模板占位）
    const lines = planLines();
    const span = sectionSpan(lines, "阶段拆解");
    if (!span)
        return [];
    const [start, end] = span;
    const items = lines
        .slice(start, end)
        .filter((line) => line.trim().startsWith("- [ ]"))
        .map((line) => line.trim().slice(6).trim());
    return items.filter((item) => !item.includes("<")).slice(0, limit);
}
export function planFocusItems() {
    const picks = {};
    for (const line of planLines()) {
        const s = line.trim();
        if (s.startsWith("- 当前里程碑") || s.startsWith("- 下一步精确动作")) {
            const body = s.slice(2);
            const idx = body.indexOf("：");
            const k = idx >= 0 ? body.slice(0, idx) : body;
            const v = idx >= 0 ? body.slice(idx + 1) : "";
            picks[k.trim()] = v.trim();
        }
    }
    return picks;
}
export function planFocusHint() {
    // 从 PLAN.md 抽取当前焦点两行，给 Stop 提示用；抽取不到就空串
    const picks = planLines()
        .map((s) => s.trim())
        .filter((line) => (line.startsWith("- 当前里程碑") || line.startsWith("- 下一步精确动作")) &&
        !line.includes("<"))
        .map((line) => (line.startsWith("- ") ? line.slice(2) : line));
    return picks.length ? "（" + picks.join("；") + "）" : "";
}
export function clip(text, limit = 100) {
    const squashed = text.split(/\s+/).filter(Boolean).join(" ");
    return squashed.length <= limit ? squashed : squashed.slice(0, limit - 1) + "…";
}
export function planDigest(state, maxFindings = 3) {
    // 轻量重锚文本：里程碑 + 未完成任务（或阶段）+ 下一步 + 最近发现，~300 字
    const parts = [
        `【接力锚点】${state.project || ""} · 里程碑 ${state.current_milestone || ""}`,
    ];
    const nxt = planFocusItems()["下一步精确动作"] || "";
    if (nxt && !nxt.includes("<"))
        parts.push(`下一步：${clip(nxt)}`);
    const doc = loadPlan();
    if (doc && (doc.tasks || doc.milestones)) {
        const openTasks = (doc.tasks || []).filter((t) => t.status === "todo" || t.status === "doing").slice(0, 3);
        if (openTasks.length) {
            parts.push("未完成任务：" +
                openTasks.map((t) => clip(`${t.id} ${t.title}`, 40)).join("；"));
        }
        const tail = '落盘：relay.js task done <T#> / note "…"';
        const recent = fd.findingsLines().slice(-maxFindings);
        if (recent.length) {
            parts.push("最近发现：" + recent.map((l) => clip(fd.findingBody(l), 60)).join("；"));
        }
        parts.push(tail);
    }
    else {
        const phases = openPhases(3);
        if (phases.length) {
            parts.push("未完成阶段：" + phases.map((p) => clip(p, 40)).join("；"));
        }
        const recent = fd.findingsLines().slice(-maxFindings);
        if (recent.length) {
            parts.push("最近发现：" + recent.map((l) => clip(fd.findingBody(l), 60)).join("；"));
        }
        parts.push('落盘：relay.js note "…" / phase done <名称>');
    }
    return parts.join("\n");
}
// --------------------------------------------------------------------------- #
// 任务账本 .relay/plan.json（机器真相；PLAN.md 两段为渲染视图）                  #
// --------------------------------------------------------------------------- #
export const PLAN_JSON = "plan.json";
export const MAX_VERIFY_TIMEOUT = 600; // 验收超时，单位秒
export const MAX_AUTO_RETRIES = 2; // failed 任务的自动重试上限，超过靠人介入
export const SCHEMA_VERSION = 2;
export const DEFAULT_CONSTITUTION = ".relay/CONSTITUTION.md";
export const DEFAULT_BUDGET = { max_rounds: 40, max_restarts: 3 };
// 规划期 lint 阈值（只告警，不阻塞；粒度检查用启发式，宁松勿吵）
export const LINT_TITLE_MAX = 80;
export const LINT_DELIVER_MAX = 8;
export const LINT_TASKS_PER_MILESTONE_MAX = 15;
export function planJsonPath() {
    return path.join(st.relayDir(), PLAN_JSON);
}
export function migrateDoc(doc) {
    // v1 → v2 就地补默认字段（幂等，只补缺失不覆盖已有值）。
    // 旧账本没有 stage/gates：视为主持人已放行（execute + 双 approved），
    // 行为不回退；显式写了 pending 的新账本保持 pending（门禁归 T2）。
    if (!doc || typeof doc !== "object" || Array.isArray(doc))
        return doc;
    const rawVersion = Number.parseInt(String(doc.version ?? "1"), 10);
    const version = Number.isNaN(rawVersion) ? 1 : rawVersion;
    if (version < SCHEMA_VERSION)
        doc.version = SCHEMA_VERSION;
    if (!doc.stage)
        doc.stage = "execute";
    let gates = doc.gates;
    if (!gates || typeof gates !== "object" || Array.isArray(gates)) {
        gates = {};
        doc.gates = gates;
    }
    if (!("proposal" in gates))
        gates.proposal = "approved";
    if (!("plan" in gates))
        gates.plan = "approved";
    if (!("constitution" in doc))
        doc.constitution = DEFAULT_CONSTITUTION;
    if (!("spec" in doc))
        doc.spec = "";
    let budget = doc.budget;
    if (!budget || typeof budget !== "object" || Array.isArray(budget)) {
        budget = {};
        doc.budget = budget;
    }
    for (const [k, v] of Object.entries(DEFAULT_BUDGET)) {
        if (!(k in budget))
            budget[k] = v;
    }
    for (const t of doc.tasks || []) {
        if (!("deliver" in t))
            t.deliver = [];
        if (!("cleanup" in t))
            t.cleanup = `rm -rf .relay/work/${t.id ?? "?"}/`;
        let audit = t.audit;
        if (!audit || typeof audit !== "object" || Array.isArray(audit)) {
            audit = {};
            t.audit = audit;
        }
        if (!("status" in audit))
            audit.status = "none";
        if (!("notes" in audit))
            audit.notes = "";
        if (!("rounds" in audit))
            audit.rounds = 0;
        if (!("crash_count" in t))
            t.crash_count = 0;
    }
    return doc;
}
export function loadPlan() {
    try {
        return migrateDoc(JSON.parse(fs.readFileSync(planJsonPath(), "utf-8")));
    }
    catch {
        return null;
    }
}
export function savePlan(doc) {
    migrateDoc(doc);
    doc.updated = st.nowIso();
    st.atomicWrite(planJsonPath(), pyJsonIndented(doc) + "\n");
}
export async function updatePlan(fn) {
    // 锁内执行 load → fn(doc) → save（doc 非 null 时），返回 fn 结果。
    // 所有对 plan.json 的读改写都必须走这里；裸 load+save 在多会话/多 lane
    // 并发下会互相覆盖（丢更新）或撞唯一 tmp（FileNotFoundError）。
    return st.planLock(async () => {
        const doc = loadPlan();
        const result = await fn(doc);
        if (doc !== null)
            savePlan(doc);
        return result;
    });
}
export function newPlanDoc(project) {
    return {
        version: SCHEMA_VERSION,
        project,
        created: st.nowIso(),
        updated: st.nowIso(),
        // 直接建账本（task add / migrate）视为已过双门；/relay new 的 gated
        // 流程会显式写 stage/gates（T2）。spec 留空由规划流程登记。
        stage: "execute",
        gates: { proposal: "approved", plan: "approved" },
        constitution: DEFAULT_CONSTITUTION,
        spec: "",
        budget: { ...DEFAULT_BUDGET },
        milestones: [],
        tasks: [],
    };
}
export function findTask(doc, key) {
    // 按 id 精确或唯一前缀匹配任务
    const k = (key || "").trim().toLowerCase();
    if (!k)
        return null;
    for (const t of doc.tasks || []) {
        if (String(t.id).toLowerCase() === k)
            return t;
    }
    const hits = (doc.tasks || []).filter((t) => String(t.id).toLowerCase().startsWith(k));
    return hits.length === 1 ? hits[0] : null;
}
export function dedupe(seq) {
    // 保序去重（大小写不敏感）：--depends 多写/重复写都只记一次
    const out = [];
    const seen = new Set();
    for (const x of seq || []) {
        const key = (x || "").trim().toLowerCase();
        if (key && !seen.has(key)) {
            seen.add(key);
            out.push(x.trim());
        }
    }
    return out;
}
export function resetTask(t) {
    // 0.13 一条龙重开：failed/blocked 的任务此前被 attempts/audit.rounds/crash_count
    // 多层残留架空（重开即再 blocked、失去自动重试资格）——reset 全清，一条命令可再战。
    t.status = "todo";
    t.attempts = 0;
    t.crash_count = 0;
    t.audit = { status: "none", notes: "", rounds: 0 };
    t.claimed_by = null;
    t.claimed_at = null;
    t.result = null;
    t.updated = st.nowIso();
}
export function addTask(doc, title, milestone = null, verify, depends, deliver, cleanup) {
    const nums = [];
    for (const t of doc.tasks || []) {
        const m = /^T(\d+)$/.exec(String(t.id));
        if (m)
            nums.push(Number.parseInt(m[1], 10));
    }
    const nextId = nums.length ? Math.max(...nums) + 1 : 1;
    const taskId = `T${nextId}`;
    const task = {
        id: taskId,
        title,
        milestone,
        status: "todo",
        depends: dedupe(depends),
        verify: verify ? { type: "shell", cmd: verify } : { type: "manual", cmd: null },
        deliver: dedupe(deliver),
        cleanup: cleanup !== null && cleanup !== undefined ? cleanup : `rm -rf .relay/work/${taskId}/`,
        audit: { status: "none", notes: "", rounds: 0 },
        crash_count: 0,
        attempts: 0,
        claimed_by: null,
        claimed_at: null,
        result: null,
        created: st.nowIso(),
        updated: st.nowIso(),
    };
    if (!doc.tasks)
        doc.tasks = [];
    doc.tasks.push(task);
    return task;
}
export function milestoneOf(doc, mid) {
    for (const m of doc.milestones || []) {
        if (m.id === mid)
            return m;
    }
    return null;
}
export function ensureMilestone(doc, mid, title = "") {
    let m = milestoneOf(doc, mid);
    if (!m) {
        m = { id: mid, title, acceptance: "", status: "active" };
        if (!doc.milestones)
            doc.milestones = [];
        doc.milestones.push(m);
    }
    return m;
}
function leaseValid(task, leaseMinutes) {
    if (!task.claimed_at)
        return false;
    const started = Date.parse(task.claimed_at);
    if (Number.isNaN(started))
        return false;
    const age = (Date.now() - started) / 1000;
    return age >= 0 && age < leaseMinutes * 60;
}
export function releaseStaleClaims(doc, leaseMinutes = 60) {
    // 回收过期认领（会话崩溃/超时留下的 doing），返回释放的任务 id
    const freed = [];
    for (const t of doc.tasks || []) {
        if (t.status === "doing" && !leaseValid(t, leaseMinutes)) {
            t.status = "todo";
            t.claimed_by = null;
            t.claimed_at = null;
            freed.push(t.id);
        }
    }
    return freed;
}
export function nextActionable(doc, leaseMinutes = 60) {
    // 依赖解析出下一个可执行任务：todo / 过期租约的 doing / 未超限的 failed
    const doneIds = new Set((doc.tasks || []).filter((t) => t.status === "done").map((t) => t.id));
    for (const t of doc.tasks || []) {
        const s = t.status;
        if (s === "doing" && leaseValid(t, leaseMinutes))
            continue; // 别人手里有新鲜租约
        const attempts = Number.parseInt(String(t.attempts ?? 0), 10) || 0;
        const retryableFail = s === "failed" && attempts < MAX_AUTO_RETRIES;
        if (s !== "todo" && s !== "doing" && !retryableFail)
            continue;
        const deps = t.depends || [];
        if (deps.some((d) => !doneIds.has(d)))
            continue;
        return t;
    }
    return null;
}
export function claimTask(task, holder) {
    task.status = "doing";
    task.claimed_by = holder;
    task.claimed_at = st.nowIso();
    task.updated = st.nowIso();
}
export function gateBlocked(doc) {
    // 执行侧门禁校验：账本停在 clarify/design/plan（门2 未过）→ 拦截 claim/run/watchdog。
    // 快速路径（task add/migrate 直建）由 newPlanDoc/migrateDoc 写死 stage=execute 放行；
    // /relay new 的 gated 账本（clarify + 双 pending）在这里被真正拦住——「未过门不实施」
    // 从模板嘱咐变成代码约束。
    const stage = String(doc.stage || "execute");
    if (stage === "execute" || stage === "wrap" || stage === "done")
        return null;
    const specRel = String(doc.spec || "").replace(/\/+$/, "");
    const proposal = specRel ? `${specRel}/proposal.md` : "proposal.md";
    if (stage === "clarify") {
        return (`计划未过门禁（阶段 ${stage}）：先答完 ${proposal} 的澄清问题并与用户对齐，` +
            "再由负责人 /relay approve proposal 过门1；门2 未过前禁止领取/执行/无人值守。");
    }
    return (`计划未过门禁（阶段 ${stage}）：写好 design.md 并用 task add 建计划，` +
        "跑 task lint 核对后由负责人 /relay approve plan 过门2；门2 未过前禁止领取/执行/无人值守。");
}
export async function tryClaim(taskKey, holder, leaseMinutes = 60, force = false) {
    // CAS 认领：仅在锁内检查并落账，多会话/多 lane 并发认领同一任务只有一个成功。
    // 返回 [ok, info]：成功 info=任务标题；失败 info=当前持有人（force 可抢占新鲜租约）。
    return updatePlan((doc) => {
        if (doc === null)
            return [false, "（未找到 plan.json 任务账本）"];
        const gate = gateBlocked(doc);
        if (gate)
            return [false, `（${gate}）`];
        const t = findTask(doc, taskKey);
        if (!t)
            return [false, `（没有匹配的任务：${taskKey}）`];
        if (!force &&
            t.status === "doing" &&
            t.claimed_by &&
            t.claimed_by !== holder &&
            leaseValid(t, leaseMinutes)) {
            return [false, t.claimed_by];
        }
        claimTask(t, holder);
        return [true, t.title];
    });
}
function hasBash() {
    if (!process.env.PATH)
        return false;
    for (const dir of process.env.PATH.split(path.delimiter)) {
        if (!dir)
            continue;
        try {
            fs.accessSync(path.join(dir, "bash"), fs.constants.X_OK);
            return true;
        }
        catch {
            /* 不在此目录 */
        }
    }
    return false;
}
function runVerifyCommand(cmd, cwd, timeoutSecs) {
    // 验收命令的 subprocess 参数：优先 bash -o pipefail。
    // 验收命令常写 `… | tail -n`；/bin/sh（dash）取管道末段退出码，上游测试失败
    // 会被 tail 的 0 吞成「通过」。bash pipefail 让真实失败传播；无 bash 时退回
    // shell 形（保持旧行为，仅牺牲该保护）。
    // spawnSync 的 timeout 按「毫秒」计，relay 侧语义是秒（对齐 GIT_TIMEOUT 先例；
    // 曾按毫秒直传，600 变 0.6s，多命令验收必超时）——只在边界处换算。
    const timeoutMs = timeoutSecs * 1000;
    if (process.platform !== "win32" && hasBash()) {
        return spawnSync("bash", ["-o", "pipefail", "-c", cmd], {
            cwd,
            encoding: "utf-8",
            timeout: timeoutMs,
        });
    }
    return spawnSync("/bin/sh", ["-c", cmd], { cwd, encoding: "utf-8", timeout: timeoutMs });
}
export function runVerify(task, cwd, timeoutSecs = MAX_VERIFY_TIMEOUT) {
    // 执行 shell 验收命令；返回 [passed, detail]，manual 验收返回 [null, "manual"]
    // timeoutSecs 单位是秒（spawnSync 边界换算在 runVerifyCommand 内）
    const v = task.verify || {};
    if (v.type !== "shell" || !v.cmd)
        return [null, "manual"];
    let r;
    try {
        r = runVerifyCommand(v.cmd, cwd, timeoutSecs);
    }
    catch (err) {
        task.result = { exit: "error", tail: String(err?.message || err) };
        return [false, String(err?.message || err)];
    }
    if (r.error && r.error.code === "ETIMEDOUT") {
        task.result = { exit: "timeout", tail: `验收超时（>${timeoutSecs}s）` };
        return [false, task.result.tail];
    }
    if (r.status === null && r.signal) {
        task.result = { exit: "timeout", tail: `验收超时（>${timeoutSecs}s）` };
        return [false, task.result.tail];
    }
    if (r.error) {
        const msg = String(r.error.message || r.error);
        task.result = { exit: "error", tail: msg };
        return [false, msg];
    }
    const out = (r.stdout || "") + (r.stderr || "");
    const tail = out.slice(-400);
    const exit = r.status === null ? -1 : r.status;
    task.result = { exit, tail };
    return [exit === 0, tail];
}
export function renderPlanMd(doc, state) {
    // 把「里程碑/阶段拆解」两段渲染回 PLAN.md（其余段落不动）
    const pathname = path.join(st.relayDir(), "PLAN.md");
    if (!fs.existsSync(pathname))
        return;
    let lines = fs.readFileSync(pathname, "utf-8").split("\n");
    let changed = false;
    const cur = (state || {}).current_milestone;
    if (doc.milestones && doc.milestones.length) {
        const gen = ["## 里程碑", ""];
        for (const m of doc.milestones) {
            const mark = m.status === "done" ? "x" : " ";
            let line = `- [${mark}] ${m.id} ${m.title || ""}`.replace(/\s+$/, "");
            if (m.acceptance)
                line += ` —— 验收：${m.acceptance}`;
            gen.push(line);
        }
        const span = sectionSpan(lines, "里程碑");
        if (span) {
            lines = [...lines.slice(0, span[0]), ...gen, ...lines.slice(span[1])];
            changed = true;
        }
    }
    const tasks = (doc.tasks || []).filter((t) => !cur || t.milestone === null || t.milestone === undefined || t.milestone === cur);
    if (tasks.length) {
        const gen = [
            "## 阶段拆解（当前里程碑内，可选）",
            "",
            '<!-- 由 relay.js task/phase 命令生成，真相源 .relay/plan.json；' +
                '发现记 findings：relay.js note "…" -->',
            "",
        ];
        const marks = {
            doing: "（进行中）",
            blocked: "（受阻）",
            failed: "（失败）",
        };
        for (const t of tasks) {
            const mark = t.status === "done" ? "x" : " ";
            gen.push(`- [${mark}] ${t.id} ${t.title}${marks[t.status] || ""}`);
        }
        gen.push("");
        const span = sectionSpan(lines, "阶段拆解");
        if (span) {
            lines = [...lines.slice(0, span[0]), ...gen, ...lines.slice(span[1])];
            changed = true;
        }
    }
    if (changed)
        writePlan(lines);
}
export function scrapePlanMd() {
    // 从 PLAN.md 刮取里程碑与阶段条目（migrate 的一次性路径）
    const lines = planLines();
    const milestones = [];
    const spanM = sectionSpan(lines, "里程碑");
    if (spanM) {
        for (const line of lines.slice(spanM[0] + 1, spanM[1])) {
            const m = /^- \[( |x)\]\s*(M\d+)\s*(.*?)(?:\s*——\s*验收：?\s*(.*))?$/.exec(line.trim());
            if (m) {
                milestones.push({
                    id: m[2],
                    title: m[3].trim(),
                    acceptance: (m[4] || "").trim(),
                    status: m[1] === "x" ? "done" : "todo",
                });
            }
        }
    }
    const cur = (planFocusItems()["当前里程碑"] || "").trim() || null;
    const tasks = [];
    const spanT = sectionSpan(lines, "阶段拆解");
    if (spanT) {
        for (const line of lines.slice(spanT[0] + 1, spanT[1])) {
            const m = /^- \[( |x)\]\s*(.+)$/.exec(line.trim());
            if (!m)
                continue;
            const title = m[2].trim();
            if (title.includes("<"))
                continue; // 模板占位
            tasks.push({ title, done: m[1] === "x" });
        }
    }
    return [milestones, tasks, cur];
}
// --------------------------------------------------------------------------- #
// 规划期 lint：在无人值守实施前把结构性问题挡在门外                              #
// --------------------------------------------------------------------------- #
function normpath(p) {
    let s = (p || "").trim().replaceAll("\\", "/");
    if (!s)
        return "";
    s = path.normalize(s).replaceAll("\\", "/");
    return s === "." ? "" : s.replace(/\/+$/, "");
}
function pathsIntersect(a, b) {
    // a/b 相同或互为祖先目录（按路径边界，不把 src/a 与 src/ab 判成冲突）
    if (!a || !b)
        return false;
    return a === b || a.startsWith(b + "/") || b.startsWith(a + "/");
}
function dependencyCycles(byId) {
    // DFS 找依赖环；返回 [[task_id, ...], ...]（每个环按节点集合去重）
    const color = {}; // 0=未访问 1=栈中 2=完成
    for (const k of Object.keys(byId))
        color[k] = 0;
    const stack = [];
    const found = [];
    const seen = new Set();
    function visit(key) {
        color[key] = 1;
        stack.push(key);
        for (const dep of byId[key].depends || []) {
            const dk = (dep || "").trim().toLowerCase();
            if (!(dk in byId) || color[dk] === 2)
                continue;
            if (color[dk] === 1) {
                const cycle = stack.slice(stack.indexOf(dk));
                const sig = [...cycle].sort().join("\u0000");
                if (!seen.has(sig)) {
                    seen.add(sig);
                    found.push(cycle.map((k) => byId[k].id));
                }
            }
            else {
                visit(dk);
            }
        }
        stack.pop();
        color[key] = 2;
    }
    for (const k of Object.keys(byId)) {
        if (color[k] === 0)
            visit(k);
    }
    return found;
}
export function lintPlan(doc) {
    // 规划期静态检查，返回 issue 列表。
    // error 会阻塞（task lint 退出非零）：ID 重复/未知依赖/自依赖/依赖环。
    // warn 只提示：无 shell 验收、交付路径交集、粒度可疑。
    const issues = [];
    const add = (level, code, task, message) => issues.push({ level, code, task: task || "-", message });
    const tasks = ((doc || {}).tasks || []);
    const byId = {};
    for (const t of tasks) {
        const key = (t.id || "").trim().toLowerCase();
        if (!key) {
            add("error", "missing-id", t.title, "任务缺少 ID");
            continue;
        }
        if (key in byId) {
            add("error", "duplicate-id", t.id, `任务 ID 重复：${t.id}`);
            continue;
        }
        byId[key] = t;
    }
    for (const t of tasks) {
        const tid = (t.id || "").trim();
        const deps = (t.depends || []).map((d) => (d || "").trim());
        if (new Set(deps.map((d) => d.toLowerCase())).size !== deps.length) {
            add("warn", "duplicate-depend", tid, "depends 含重复项（已忽略重复）");
        }
        for (const d of deps) {
            const dk = d.toLowerCase();
            if (dk === tid.toLowerCase()) {
                add("error", "self-depend", tid, `任务依赖自身：${d}`);
            }
            else if (!(dk in byId)) {
                add("error", "unknown-depend", tid, `依赖的任务不存在：${d}`);
            }
        }
    }
    for (const cycle of dependencyCycles(byId)) {
        add("error", "dep-cycle", cycle.join("、"), "依赖环：" + [...cycle, cycle[0]].join(" → "));
    }
    const deliverMap = new Map();
    for (const t of tasks) {
        deliverMap.set(t.id, (t.deliver || []).map((p) => normpath(p)).filter(Boolean));
    }
    for (const t of tasks) {
        const seen = new Set();
        for (const p of deliverMap.get(t.id) || []) {
            if (seen.has(p)) {
                add("warn", "duplicate-deliver", t.id, `deliver 含重复路径：${p}`);
            }
            seen.add(p);
        }
    }
    const ids = tasks.map((t) => t.id);
    for (let i = 0; i < ids.length; i++) {
        for (const right of ids.slice(i + 1)) {
            for (const x of deliverMap.get(ids[i]) || []) {
                for (const y of deliverMap.get(right) || []) {
                    if (pathsIntersect(x, y)) {
                        add("warn", "deliver-overlap", `${ids[i]}/${right}`, `交付路径有交集：${x} ↔ ${y}` +
                            "（并行 lane 可能互相覆盖，建议用 depends 串行）");
                    }
                }
            }
        }
    }
    for (const t of tasks) {
        const v = t.verify || {};
        if (v.type !== "shell" || !(v.cmd || "").trim()) {
            add("warn", "no-verify", t.id, "无 shell 验收命令（规划期任务应有可执行验收）");
        }
        const title = (t.title || "").trim();
        if (title.length > LINT_TITLE_MAX) {
            add("warn", "granularity", t.id, `任务标题过长（${title.length} 字），疑似粒度过粗，建议拆分`);
        }
        if ((deliverMap.get(t.id) || []).length > LINT_DELIVER_MAX) {
            add("warn", "granularity", t.id, `交付物过多（${(deliverMap.get(t.id) || []).length} 项），建议拆分`);
        }
    }
    const perMilestone = new Map();
    for (const t of tasks) {
        const key = t.milestone || "-";
        if (!perMilestone.has(key))
            perMilestone.set(key, []);
        perMilestone.get(key).push(t.id);
    }
    for (const [ms, mids] of perMilestone) {
        if (mids.length > LINT_TASKS_PER_MILESTONE_MAX) {
            add("warn", "granularity", ms, `里程碑任务过多（${mids.length} 个），考虑拆分里程碑或合并细项`);
        }
    }
    return issues;
}
export function lintHasErrors(issues) {
    return issues.some((i) => i.level === "error");
}
