// engine —— 七个规范事件的域逻辑：规范 payload 进 → 规范响应出。零宿主知识。
//
// 行为差异全部走能力表（caps）：能否 block、注入通道、能否感知 PreCompact。
import { createHash } from "node:crypto";
import fs from "node:fs";
import * as brief from "./brief.js";
import * as guard from "./guard.js";
import * as plan from "./plan.js";
import * as capsMod from "./capabilities.js";
import * as st from "./state.js";
import * as watchdog from "./watchdog.js";
import { block, deny, inject, silent } from "./contract.js";
export const INJECT_REFRESH_ROUNDS = 5;
export const WRITE_TOOLS = ["write", "edit", "multiedit", "apply_patch", "str_replace"];
export async function hookSessionStart(pl, caps, hint) {
    if (!fs.existsSync(st.statePath()))
        return silent();
    st.touchHeartbeat(); // L2 watchdog 判据：只 utime，必须极轻
    let state;
    try {
        state = st.loadState();
    }
    catch {
        return silent();
    }
    return st.stateLock(async () => {
        const nBefore = (state.sessions || []).length;
        const entry = st.registerSession(state, pl.session_id);
        const created = (state.sessions || []).length > nBefore;
        const autoWake = Boolean(state.pending_auto_relay);
        if (created) {
            state.pending_auto_relay = false;
            if (autoWake) {
                // 通道记账：本会话抢答了接力唤醒——cron/desktop/手工开会话都会到这，
                // 事后可审计是哪条通道响应了自动接力
                state.last_wakeup = {
                    at: st.nowIso(),
                    via: "session-start",
                    session_id: pl.session_id || null,
                };
            }
            // 僵尸清扫：超 24h 仍 active 且无交接的旧会话视为已消亡
            // （进程不在即无争用；崩溃/失联会话不再永久挂账本）
            const cut = Date.now() - 24 * 3600 * 1000;
            for (const old of state.sessions || []) {
                const started = old.started ? Date.parse(old.started) : NaN;
                if (old.status === "active" && Number.isFinite(started) && started < cut &&
                    (old.session_id || "") !== (pl.session_id || "")) {
                    old.status = "skipped";
                    old.ended = old.ended || st.nowIso();
                }
            }
        }
        const reason = pl.reason || "startup";
        if (state.status !== "active") {
            st.saveState(state);
            return silent();
        }
        let ctx = brief.relayBriefing(state, reason, autoWake, caps, hint);
        if (entry)
            ctx += `\n（已登记为会话 #${entry.n}。）`;
        st.saveState(state);
        return inject(ctx);
    });
}
function stopEmit(strict, caps, msg) {
    if (strict && capsMod.canBlock(caps))
        return block(msg);
    if (capsMod.injectMode(caps) !== "none")
        return inject(msg);
    return silent();
}
export async function hookStop(pl, caps, hint) {
    if (!fs.existsSync(st.statePath()))
        return null;
    st.touchHeartbeat(); // L2 watchdog 判据：交互会话活着也算活
    let state;
    try {
        state = st.loadState();
    }
    catch {
        return null;
    }
    if (state.status !== "active")
        return null;
    const strict = state.strict_stop !== false;
    const s = st.findSession(state, pl.session_id || "");
    // 断链防护：交接已登记，但接力续作还没启动——按宿主能力补上再走
    if (s !== null && s.handoff && state.pending_auto_relay) {
        // 通道钉死：链活着（代码级拉链已生效）→ 不拦不催，清防重位直接放行结束
        if (watchdog.chainBusy()) {
            return st.stateLock(async () => {
                state.pending_auto_relay = false;
                state.last_wakeup = { at: st.nowIso(), via: "stop-chain-active" };
                st.saveState(state);
                return null;
            });
        }
        return stopEmit(strict, caps, brief.brokenChainText(state, caps, hint));
    }
    // 会话进行中却没交接就停：不是每次都要切会话——先问"还有没有下一步"
    if (s === null || s.status !== "active" || s.handoff)
        return null;
    const msg = "【会话接力】计划未完成" + plan.planFocusHint() + "，本会话尚未交接。请二选一：\n" +
        "a) 上下文仍充裕 → 直接继续推进上面的「下一步精确动作」，不要停下等待指示；\n" +
        "b) 上下文将满、或本轮工作需要收束 → 执行交接三步（更新 PLAN.md → 写 .relay/journal/HANDOFF-0" +
        String((s.n ?? 0) + 1).padStart(2, "0") +
        ".md → " + hint + " handoff），登记后按【自动接力】指引续链，即可结束。\n" +
        "若本会话与计划无关：运行 " + hint + " skip。";
    return stopEmit(strict, caps, msg);
}
export async function hookUserPrompt(pl, caps, hint) {
    // 每轮提交时的轻量重锚。计划未变且未到刷新轮次就静默，避免每轮灌 context
    if (!fs.existsSync(st.statePath()))
        return silent();
    st.touchHeartbeat(); // L2 watchdog 判据：只 utime
    let state;
    try {
        state = st.loadState();
    }
    catch {
        return silent();
    }
    if (state.status !== "active")
        return silent();
    const digest = plan.planDigest(state);
    const h = createHash("sha1").update(digest, "utf-8").digest("hex").slice(0, 12);
    return st.stateLock(async () => {
        const memo = state.inject || {};
        const rounds = Number.parseInt(String(memo.rounds ?? 0), 10) || 0;
        const changed = memo.hash !== h || rounds >= INJECT_REFRESH_ROUNDS;
        state.inject = { hash: h, rounds: changed ? 0 : rounds + 1, at: st.nowIso() };
        st.saveState(state);
        return changed ? inject(digest) : silent();
    });
}
export async function hookCompact(pl, caps, hint) {
    // 压缩前后强重锚：清掉注入去重记忆，逼迫下一轮重新注入
    if (!fs.existsSync(st.statePath()))
        return silent();
    st.touchHeartbeat(); // compact 属 SessionStart 变体，同样计入心跳
    let state;
    try {
        state = st.loadState();
    }
    catch {
        return silent();
    }
    if (state.status !== "active")
        return silent();
    return st.stateLock(async () => {
        st.registerSession(state, pl.session_id);
        state.inject = {};
        st.saveState(state);
        return inject(brief.relayBriefing(state, "compact", false, caps, hint));
    });
}
export function hookGuard(pl, _caps, _hint) {
    // 权限策略闸：PreToolUse 与 PermissionRequest 共用的确定性 deny 判定。
    // 只对 shell 类工具检查 command；命中不可逆操作返回 deny（Profile 渲染成
    // 宿主形状）。其余工具/命令一律放行，钩子保持轻量（无锁、无写盘）。
    const decision = guard.decide(pl.tool_name, pl);
    if (decision)
        return deny(decision.slice(guard.DENY_PREFIX.length));
    return silent();
}
export function hookTool(pl, _caps, _hint, eventName) {
    // 工具后：默认静默（零开销）；RELAY_WRITE_GUARD=1 时按写操作计数催落盘
    if (eventName !== "post-tool" || process.env.RELAY_WRITE_GUARD !== "1")
        return silent();
    if (!fs.existsSync(st.statePath()))
        return silent();
    const tool = (pl.tool_name || "").toLowerCase();
    if (!WRITE_TOOLS.includes(tool))
        return silent();
    let count = 0;
    try {
        // 同步读改写：单线程内天然串行，跨进程并发与 python 版一样靠 state.json.lock
        const state = st.loadState();
        const wg = state.write_guard || { count: 0 };
        wg.count = (Number.parseInt(String(wg.count ?? 0), 10) || 0) + 1;
        state.write_guard = wg;
        st.saveState(state);
        count = wg.count;
    }
    catch {
        return silent();
    }
    if (count % 3 !== 0)
        return silent();
    return inject('【接力·落盘】已连续改了几轮文件：把关键发现/结论追加进 .relay/findings.md' +
        '（relay.js note "…"），阶段完成就 phase done。');
}
export const HOOK_DISPATCH = {
    "session-start": hookSessionStart,
    "user-prompt": hookUserPrompt,
    compact: hookCompact,
    stop: hookStop,
    "pre-tool": hookGuard,
    "post-tool": (pl, caps, hint) => hookTool(pl, caps, hint, "post-tool"),
    permission: hookGuard,
};
