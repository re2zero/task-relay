// relay.ts —— session-relay 的 pi / omp 扩展适配
//
// pi 与 omp 没有声明式 hooks.json，只有扩展 API（pi.on(event, handler)）。
// 本扩展把宿主事件翻译成 relay.js 的规范事件，注入走
// `context` 事件前置到最新一条用户消息（与 trinity_pi.ts 的 anchor 模式一致）。
//
// 安装：
//   cp relay.ts ~/.pi/agent/extensions/relay.ts     # pi
//   cp relay.ts ~/.omp/agent/extensions/relay.ts    # omp
//   export RELAY_CLI=/abs/path/to/session-relay/ts/dist/src/relay.js
//   export RELAY_PROFILE_FILE=/abs/path/to/session-relay/adapters/pi-extension/profile_pi.mjs
//
// 说明：
// - 钩子失败一律静默降级（返回 undefined / continue），绝不影响主流程；
// - 注入内容由 relay.js 去重（计划未变时不重复灌）；
// - pi/omp 的 turn_end 没有 block 语义，profile_pi 声明 block:false，
//   内核自动降级为注入/提示；出站为规范 JSON（{action, text|reason}），
//   兼容旧 hookSpecificOutput 形状。

import { spawnSync } from "node:child_process"

const RELAY = process.env.RELAY_CLI || ""
const RELAY_PROFILE_FILE = process.env.RELAY_PROFILE_FILE || ""
const LOG = "[relay]"

function callRelay(args: string[], payload: Record<string, unknown>): any {
  if (!RELAY) return null
  const profileArgs = RELAY_PROFILE_FILE
    ? ["--profile-file", RELAY_PROFILE_FILE]
    : ["--profile", "pi"]
  try {
    const r = spawnSync(process.execPath, [RELAY, ...profileArgs, ...args], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 8000,
    })
    if (r.status !== 0 || !r.stdout) return null
    return JSON.parse(r.stdout)
  } catch {
    return null
  }
}

function injectedText(out: any): string {
  if (!out) return ""
  if (out.action === "inject") return out.text || ""
  if (out.action === "block") return out.reason || "" // pi 无 block：作为提示展示
  return out?.hookSpecificOutput?.additionalContext || ""
}

export default function relayExtension(pi: any) {
  let pending = "" // 待注入的接力锚点（session-start 简报 / user-prompt 重锚）

  const sessionId = (ctx: any) =>
    ctx?.sessionManager?.getSessionId?.() || process.env.CLAUDE_SESSION_ID || "pi"

  pi.on("session_start", async (event: any, ctx: any) => {
    const out = callRelay(["hook", "session-start"], {
      session_id: sessionId(ctx),
      reason: event?.reason || "startup",
    })
    pending = injectedText(out)
    if (pending) console.error(`${LOG} 接力简报已就绪（session ${sessionId(ctx)}）`)
  })

  pi.on("input", async (event: any, ctx: any) => {
    if (event?.source === "extension") return { action: "continue" }
    const out = callRelay(["hook", "user-prompt"], {
      session_id: sessionId(ctx),
      prompt: event?.text || "",
    })
    const text = injectedText(out)
    if (text) pending = text
    return { action: "continue" }
  })

  pi.on("context", async (event: any) => {
    if (!pending) return undefined
    const messages = event?.messages
    if (!Array.isArray(messages)) return undefined
    const anchor = pending
    pending = ""
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m?.role !== "user") continue
      const content =
        typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")
      messages[i] = { ...m, content: `${anchor}\n\n${content}` }
      return { messages }
    }
    return undefined
  })

  pi.on("turn_end", async (_event: any, ctx: any) => {
    const out = callRelay(["hook", "stop"], { session_id: sessionId(ctx) })
    const reason = injectedText(out)
    if (reason) {
      try {
        ctx?.ui?.notify?.(String(reason).slice(0, 400), "warning")
      } catch {}
    }
  })

  pi.registerCommand?.("relay", {
    description: "会话接力状态（session-relay）",
    handler: async () => {
      const profileArgs = RELAY_PROFILE_FILE
        ? ["--profile-file", RELAY_PROFILE_FILE]
        : ["--profile", "pi"]
      const r = RELAY
        ? spawnSync(process.execPath, [RELAY, ...profileArgs, "status"], { encoding: "utf8" })
        : null
      const text = r?.stdout?.trim() || "未设置 RELAY_CLI，或 .relay/ 未初始化。"
      return { content: [{ type: "text", text }] }
    },
  })
}
