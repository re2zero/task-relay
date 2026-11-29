// capabilities —— 宿主能力表：内核策略选择的唯一宿主输入。
//
// 内核绝不写 `if host == "pi"`；它只在策略点询问能力：能否拦截、注入走什么
// 通道、宿主能否开新会话贴接力提示词、有无跨会话读取工具。接入新宿主 =
// 一份能力表 + 一个 Profile，内核零改动。

export type Caps = Record<string, unknown>;

// 缺省能力 = 保守缺省（0.x 时代被硬编码进内核的那套钩子假设）。
// 「开新会话贴接力提示词」是一等能力（schedule_mode）：
//   headless     —— 无头 CLI 可带提示词开新会话（headless_cmd 模板）；接力主通道，
//                   0.12.0 起由 CLI 代码级拉链（handoff 直接 spawn run）
//   session-tool —— 宿主有会话工具（ListProjects/CreateSession/WaitSessions），
//                   仅交互会话可用（无头/runner 子会话拿不到）；仅看管辅助——
//                   CreateSession 必向用户弹授权，无人值守不走
//   manual       —— 没有可编程通道，只能请用户手动开新会话。
// （cron-tool 档已删：ZCode CronCreate 自续链实证封死——自动化开出的会话无权
//   再排程、prompt 会 delivery=queue 塞回属主会话，见 docs/ADAPTERS.md 实证节。）
export const DEFAULTS: Caps = {
  inject: "context",      // context=hookSpecificOutput 注入 / prepend=前置消息 / none
  block: true,            // Stop 可 decision:block 拦回续跑
  block_limit: 3,         // 宿主续跑拦截上限
  precompact: true,       // 有独立 PreCompact 事件
  schedule_mode: "manual",
  session_tool: false,    // 交互会话是否具备 ListProjects/CreateSession/WaitSessions
  headless_cmd: null,     // 无头命令模板，占位符 {prompt} {cwd}
  cross_session_read: "ReadSessionContext", // 跨会话上下文工具；null=无
  session_id: "stdin+env",
};

export function merge(overrides?: Caps | null): Caps {
  return { ...DEFAULTS, ...(overrides || {}) };
}

export function canBlock(caps?: Caps | null): boolean {
  return Boolean((caps || {}).block);
}

export function injectMode(caps?: Caps | null): string {
  return ((caps || {}).inject as string) || "none";
}

export function scheduleMode(caps?: Caps | null): string {
  return ((caps || {}).schedule_mode as string) || "manual";
}

export function hasSessionTool(caps?: Caps | null): boolean {
  // 宿主画像层面是否具备会话工具（运行期可用性还要看 RELAY_HEADLESS/NO_AUTO）
  return Boolean((caps || {}).session_tool);
}
