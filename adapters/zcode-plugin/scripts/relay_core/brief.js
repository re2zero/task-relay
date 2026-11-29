// brief —— 面向模型的文本生成：接力简报、自动接力指引、断链提示。
//
// 全部文案按能力表措辞：有无跨会话读取工具、宿主能否开新会话贴接力提示词。
// 缺省能力与 0.x 文案逐字节一致（黄金样本锁定）。
import * as fd from "./findings.js";
import * as plan from "./plan.js";
import * as sessiontool from "./sessiontool.js";
import * as st from "./state.js";
import { scheduleMode } from "./capabilities.js";
import { FALLBACK_HINT } from "./profiles.js";
function readToolName(caps) {
    // 跨会话读取工具名；无头会话没有 ToolSearch（工具面收窄），只走交接文件
    if (process.env.RELAY_HEADLESS === "1")
        return null;
    const v = (caps || {}).cross_session_read;
    return v === null || v === undefined ? "ReadSessionContext" : v;
}
export function relayBriefing(state, reason, autoWake = false, caps, hint) {
    // 生成注入给模型的接力上下文（SessionStart / next 共用）
    const script = hint || FALLBACK_HINT;
    const last = st.lastDoneSession(state);
    const readTool = readToolName(caps);
    if (reason === "compact") {
        return ("【会话接力】本会话刚经历上下文压缩。" +
            "若正在推进 .relay 计划：核对最后一篇 HANDOFF 之后的进展（文件改动、关键决策）是否已落盘；" +
            "未落盘的立即补写/更新 .relay/journal/ 最新交接文档并重新登记，" +
            `然后继续 PLAN.md「当前焦点」的下一步。簿记命令：${script}`);
    }
    const wake = autoWake ? "本会话由自动接力排程唤起。\n" : "";
    const head = wake +
        `【会话接力】项目「${state.project ?? ""}」处于接力协议中` +
        `（当前里程碑 ${state.current_milestone ?? ""}）。`;
    let tail;
    if (last) {
        const sid = last.session_id || "";
        tail =
            `\n上一会话交接：${last.handoff}（session_id: ${sid}）。` +
                "\n开始工作前：1) 读该交接文档；";
        if (readTool) {
            tail +=
                `2) 可调用 ${readTool}(strategy="handoff", sessionId="${sid}") 拉取上一会话上下文；` +
                    "\n3) 从交接文档的「下一步精确动作」直接继续，不要重新调查已定事项。";
        }
        else {
            tail += "\n2) 从交接文档的「下一步精确动作」直接继续，不要重新调查已定事项。";
        }
    }
    else {
        tail = "\n计划刚初始化：读 .relay/PLAN.md，把目标与里程碑填实后从当前焦点开始。";
    }
    const phases = plan.openPhases(3);
    if (phases.length) {
        tail += "\n未完成阶段：" + phases.map((p) => plan.clip(p, 40)).join("；");
    }
    const recent = fd.findingsLines().slice(-2);
    if (recent.length) {
        tail += "\n最近发现：" + recent.map((line) => plan.clip(fd.findingBody(line), 60)).join("；");
    }
    const escape = `\n若本会话与该计划无关：运行 ${script} skip，Stop 钩子即不再提醒。`;
    return head + tail + escape;
}
export function autoRelayPrompt(state, lastSid, caps) {
    // 接力提示词全文（排程/拉链时贴给新会话的正文）
    const readTool = readToolName(caps);
    const parts = [
        "自动接力（session-relay）：本项目 .relay/ 计划进行中。",
        "1) 读 .relay/state.json 与 .relay/journal/ 最新 HANDOFF-*.md；若上一会话交接未登记，先按 session-relay 技能补交接三步；",
    ];
    if (lastSid) {
        if (readTool) {
            parts.push(`2) 调 ${readTool}(strategy="handoff", sessionId="${lastSid}") 拉取上一会话上下文；`);
        }
        else {
            parts.push("2) 读上一会话交接文档，从「下一步精确动作」直接续作；");
        }
    }
    parts.push("3) 用不超过三行向用户汇报接力点（上次到哪/本次做什么/第一个动作），随即继续推进当前里程碑；", "4) 完成里程碑或上下文将满时按协议交接，登记后即可结束——续作由接力链驱动方接管（本会话不要再调用 CronCreate/排程工具）；", "5) 计划完成：把 state.json 的 status 置为 done，链自动停止。");
    return parts.join(" ");
}
// {script} 由 scriptHint 填充——本身已是完整命令（如 node /abs/relay.js），
// 模板不再叠加引擎名（0.x 的 "nohup python3 python3 …" 双写 wart 一并修掉）
const CHAIN_CMD = "nohup {script} run --max 8 >> .relay/chain.log 2>&1 &";
export function autoRelayNotice(state, caps, hint) {
    // handoff 登记后的【自动接力】指引——按宿主「开新会话贴提示词」的能力分流。
    // 实证基线（2026-10-27，ZCode 0.17.0）：cron 自续链被平台封死（自动化所开
    // 会话无权再排程、子 agent/无头环境拿不到调度器工具），headless 链是主通道。
    const last = st.lastDoneSession(state);
    const delay = state.auto_relay_delay ?? 2;
    const script = hint || FALLBACK_HINT;
    const prompt = autoRelayPrompt(state, last ? last.session_id || null : null, caps);
    const mode = scheduleMode(caps);
    let text;
    if (mode === "headless") {
        text =
            "\n【自动接力】auto_relay 已开启且计划未完成——现在就在项目根拉起无人值守接力链，不要等用户指示：\n" +
                `  ${CHAIN_CMD.replace("{script}", script)}\n` +
                "链会逐轮开无头会话认领任务推进直到完成或熔断。拉起成功后告知用户：接力链已启动（日志 .relay/chain.log），本会话可以关闭；" +
                "无法运行后台进程时，退回请用户开新会话说「接力」。";
    }
    else if (mode === "cron-tool") {
        text =
            "\n【自动接力】auto_relay 已开启且计划未完成。宿主调度器只能辅助一跳（自动化开出的会话无权再排程），" +
                "优先用无头链续作：\n" +
                `  ${CHAIN_CMD.replace("{script}", script)}\n` +
                `无头链不可用时才调 CronCreate 排单次唤醒：delayMinutes: ${delay}，recurring: false（相对延时不带 maxRuns），\n` +
                `  title: 会话接力·自动续作\n  prompt: ${prompt}\n` +
                "并告知用户：新会话无法再自排程，届时需人工说「接力」或运行 run 续链。";
    }
    else {
        text =
            "\n【自动接力】auto_relay 已开启且计划未完成，但本宿主暂无可编程的开新会话通道——" +
                "请用户开新会话说「接力」续作；或用任意无头 CLI 执行下面的提示词：\n" +
                `  ${prompt}`;
    }
    if (sessiontool.available(caps)) {
        // 交互驾驶舱可选通道：无头链仍是缺省续链，session-tool 由用户/模型择机使用
        text += "\n\n" + sessiontool.handoffGuide(caps);
    }
    return text;
}
export function brokenChainText(state, caps, hint) {
    // Stop 断链防护文案：交接已登记但续作未启动，按宿主能力给出补救动作。
    // 通道优先级铁律（0.12.0 钉死）：headless 无头链永远在 session-tool 之前——
    // Stop 压力下模型看到的第一指令必须是拉无头链；session-tool 界面会话
    // （CreateSession 必向用户弹授权）降为末位看管通道，绝不自动选用。
    if (process.env.RELAY_NO_AUTO === "1") {
        return "【会话接力】交接已登记；接力续作由无人值守执行器（run 循环）负责，本会话可以直接结束。";
    }
    const script = hint || FALLBACK_HINT;
    const mode = scheduleMode(caps);
    if (mode === "headless" || sessiontool.available(caps)) {
        return ("【会话接力】交接已登记，但接力链尚未启动。请在项目根立即运行：\n" +
            `  ${CHAIN_CMD.replace("{script}", script)}\n` +
            "拉起后即可结束本会话（正常情况下 handoff 登记时已由脚本直接拉链，看到本提示说明拉链失败）。\n" +
            "不要用 CronCreate/排程工具自续链（实证：自动化会话无权再排程，且 prompt 会塞回当前会话）；" +
            "不要调 CreateSession 开桌面会话（必向用户弹授权）；无法运行后台命令时告知用户开新会话说「接力」。");
    }
    if (mode === "cron-tool") {
        return ("【会话接力】交接已登记，但接力续作尚未启动。优先运行 `" +
            `${script} run --once\` 开无头会话续作；或按 handoff 输出的【自动接力】指引排一次 CronCreate` +
            "（注意：自动化开出的会话无权再排程，只能辅助一跳）。无法排程时告知用户开新会话说「接力」。");
    }
    return "【会话接力】交接已登记，但本宿主无可编程排程——请告知用户开新会话说「接力」续作。";
}
export const _EnvLike = undefined;
