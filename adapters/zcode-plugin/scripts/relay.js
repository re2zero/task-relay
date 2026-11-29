#!/usr/bin/env node
// relay —— 「任务规划 → 自动完成 → 会话接力」的账本、钩子与执行器（TS 入口）。
//
// 分层与数据契约见 help 文本；钩子经 stdin 收宿主事件 JSON，Profile 归一为规范
// payload，内核产出规范响应（inject/block/none）后 Profile 渲染回宿主形状。
// python 版 sys.exit 的等价：UsageError 族 → stderr 消息 + 退出码 1。
import fs from "node:fs";
import * as audit from "./relay_core/audit.js";
import * as board from "./relay_core/board.js";
import * as cli from "./relay_core/cli.js";
import * as contract from "./relay_core/contract.js";
import * as engine from "./relay_core/engine.js";
import * as profiles from "./relay_core/profiles.js";
import * as runner from "./relay_core/runner.js";
import * as spec from "./relay_core/spec.js";
import * as st from "./relay_core/state.js";
import * as watchdog from "./relay_core/watchdog.js";
// 帮助文本 = python relay.js 的 __doc__（过渡期逐字保留，切换时随 golden 一起重生成）
const DOC = `relay —— 「任务规划 → 自动完成 → 会话接力」的账本、钩子与执行器。

分层（依赖只允许向下）：
  宿主层    各 agent 的钩子/命令/CLI，只触发事件、渲染注入
  适配层    每宿主一个 Profile：normalize（入站归一）+ render（出站渲染）+ 能力表
  契约层    relay_core.contract / profiles / capabilities：
            规范事件 ×7、规范响应 ×4、能力表（含「能否开新会话贴接力提示词」）
  内核层    engine（七事件域逻辑）/ plan（任务账本）/ runner（执行闭环）/
            findings（证据层）/ brief（文本生成）/ state（原子账本）
  数据契约  被接力项目根下 .relay/（宿主无关的真相）

项目数据目录：
  .relay/PLAN.md                计划层人读视图：目标、决策死路为散文；里程碑/任务看板由命令渲染
  .relay/plan.json              任务真相：任务/依赖/验收/认领租约（task 命令维护）
  .relay/findings.md            证据层：append-only 的发现/错误/命令输出摘要
  .relay/state.json             机读会话账本（本脚本唯一写入的簿记文件）
  .relay/journal/HANDOFF-NNN.md 每会话交接文档（由模型按协议撰写，本脚本只登记）
  .relay/runs.jsonl             无人值守执行器逐轮日志

用法：
  relay.js [--profile <name> | --profile-file <path>] <子命令> [参数...]
  环境变量 RELAY_PROFILE 等价 --profile；缺省 generic = claude/zcode 同形钩子。

子命令：
  init [名称]        初始化 .relay/（幂等，已存在则只提示）
  status             人读状态摘要
  milestone M2       设置当前里程碑
  note "内容"        追加一条发现到 findings.md（别名 finding）
  phase [add|done|list <名称>]  阶段维护（有任务账本时等价 task）
  new "<目标>" [--name x]  建立变更包+规划期账本（阶段 clarify，门1/门2 待批）
  approve proposal|plan   人工放行门1/门2（无人值守会话拒绝）
  archive             全任务 done 后归档计划/账本/变更包/交接
  board               渲染看板 board.md + board.html（账本投影）
  task <add|list|lint|done|blocked|todo|claim|verify>  任务账本（plan.json 真相源）
  next-task          打印下一个可执行任务（依赖解析 + 领取指引）
  verify T1          执行任务验收命令并回写状态
  migrate            从旧版 PLAN.md 刮取生成 plan.json 任务账本
  audit T1           手动起独立审计会话重审任务（结论落 .relay/audit/<id>-N.md）
  digest             打印轻量计划锚点（无钩子宿主首条消息前置注入用）
  handoff [路径]     登记本会话交接文档（缺省取 journal/ 最新一篇 HANDOFF）；
                     auto_relay 开启时直接拉起无人值守接力链（RELAY_NO_SPAWN=1 可关闭）
  skip               声明本会话与计划无关（Stop 钩子不再提醒）
  next               打印接力简报（新会话的接力入口）
  auto [on|off|delay N]  查看/设置自动接力（交接后自动开新会话）
  complete           将计划置为完成（无人值守链请同时在 PLAN.md 写退出标记）
  run [--max N] ...  无人值守执行闭环：认领→执行→验收→熔断（详见 runner）
  watchdog <check|install|uninstall|status|reset>  L2 监护人：心跳判据/重拉链/ALERT/定时器
  hook <event>       [钩子] 统一入口：session-start|user-prompt|compact|stop|pre-tool|post-tool|permission
  hook-session-start / hook-stop   [钩子] 旧接口保留

钩子经 stdin 收宿主事件 JSON，Profile 归一为规范 payload；内核产出规范响应
（inject/block/none），Profile 渲染回宿主形状。宿主能力差异（能否拦截续跑、
注入通道、能否开新会话贴接力提示词、有无跨会话读取工具）见
relay_core/capabilities.py 与 docs/ADAPTERS.md。
`;
const HOOK_USAGE = "用法：hook <session-start|stop|user-prompt|compact|pre-tool|post-tool|permission>";
// python sys.exit(msg)：消息落 stderr、退出码 1
function die(msg) {
    process.stderr.write(msg + "\n");
    process.exit(1);
}
async function readStdinJson() {
    const chunks = [];
    for await (const chunk of process.stdin)
        chunks.push(chunk);
    const data = Buffer.concat(chunks).toString("utf-8");
    if (!data.trim())
        return {};
    try {
        return JSON.parse(data);
    }
    catch {
        return {};
    }
}
async function runHook(p, rest) {
    const rawEvent = rest[0] || "";
    const ev = contract.canonicalEvent(rawEvent);
    if (!ev)
        die(`${HOOK_USAGE}（收到：${rawEvent || "(空)"}）`);
    const payload = p.normalize(ev, await readStdinJson());
    const resp = await engine.HOOK_DISPATCH[ev](payload, p.capabilities, p.scriptHint());
    const text = p.render(ev, resp);
    if (text !== null)
        console.log(text);
    const code = p.exitCode(ev, resp);
    if (code)
        process.exit(code);
}
const TABLE = {
    init: cli.cmdInit,
    status: cli.cmdStatus,
    milestone: cli.cmdMilestone,
    note: cli.cmdNote,
    finding: cli.cmdNote,
    phase: cli.cmdPhase,
    new: cli.cmdNew,
    approve: cli.cmdApprove,
    archive: cli.cmdArchive,
    board: cli.cmdBoard,
    digest: cli.cmdDigest,
    handoff: cli.cmdHandoff,
    skip: cli.cmdSkip,
    next: cli.cmdNext,
    auto: cli.cmdAuto,
    complete: cli.cmdComplete,
    task: cli.cmdTask,
    "next-task": cli.cmdNextTask,
    verify: cli.cmdVerify,
    migrate: cli.cmdMigrate,
    audit: audit.cmdAudit,
    run: runner.cmdRun,
    watchdog: cli.cmdWatchdog,
};
async function main() {
    let argv = process.argv.slice(2);
    let profileName = null;
    let profileFile = null;
    while (argv.length && (argv[0] === "--profile" || argv[0] === "--profile-file")) {
        const flag = argv.shift();
        if (!argv.length)
            die(`用法：${flag} <值>`);
        if (flag === "--profile")
            profileName = argv.shift();
        else
            profileFile = argv.shift();
    }
    const p = await profiles.loadProfile(profileName, profileFile);
    const ctx = { profile: p, caps: p.capabilities, hint: p.scriptHint() };
    if (!argv.length || ["-h", "--help", "help"].includes(argv[0])) {
        console.log(DOC.replace(/\n$/, ""));
        return;
    }
    const [cmd, ...rest] = argv;
    if (cmd === "hook")
        return runHook(p, rest);
    if (cmd === "hook-session-start")
        return runHook(p, ["session-start"]); // 旧接口保留
    if (cmd === "hook-stop")
        return runHook(p, ["stop"]); // 旧接口保留
    if (Object.hasOwn(TABLE, cmd)) {
        if (!fs.existsSync(st.statePath()) && !["init", "new"].includes(cmd)) {
            die(`未找到 ${st.statePath()}：先在项目根运行 init 初始化接力。`);
        }
        const rc = await TABLE[cmd](rest, ctx);
        selfReport();
        if (typeof rc === "number" && rc)
            process.exit(rc);
        return;
    }
    die(`未知子命令：${cmd}（见 --help）`);
}
function selfReport() {
    // 项目自报注册（0.12.0 根修）：凡 CLI 子命令成功跑完且 plan.json 在，即 upsert
    // 到看板注册表——Bash 直调（/relay 命令路径）与 MCP spawn 全覆盖，杜绝
    // 「计划建好了面板没有」的漏注册。放命令出口而非 savePlan 内部：board 与 plan
    // 互相 import 会成环；放 process.exit 之前必须同步执行。失败静默（看板是旁路）。
    try {
        board.regUpsertProject(st.projectRoot(), "auto");
    }
    catch {
        /* 注册失败看板少一项而已 */
    }
}
main().catch((err) => {
    const known = err instanceof cli.UsageError ||
        err instanceof watchdog.UsageError ||
        err instanceof runner.RunUsageError ||
        err instanceof spec.SpecError;
    // python 版这些路径走 sys.exit("消息")：只打消息不打栈；未知异常打全栈便于排障
    process.stderr.write((known ? err.message : err?.stack || String(err)) + "\n");
    process.exit(1);
});
