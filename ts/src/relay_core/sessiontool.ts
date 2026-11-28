// sessiontool —— 交互会话的 session-tool 接力通道：只生成指引文案。
//
// 本模块不直接调用宿主工具（那是会话内模型的职责）。它把「怎么开新会话」
// 写成模型可执行的步骤，铁律：
//
// - project 三元组 kind + projectId + sourceServerId 必须**逐字重放** ListProjects
//   的返回值——缺 sourceServerId 即 "Target is outside the trusted scope"；
// - CreateSession 之后必须 WaitSessions 确认入列，且结论一律先落盘：本会话进程
//   结束后无法再指挥新会话；
// - 无头/runner 托管的会话（RELAY_HEADLESS/RELAY_NO_AUTO）没有这些工具，文案
//   直接降级为无头链或人工开新会话，绝不诱导模型空调用。

import os from "node:os";
import * as capabilities from "./capabilities.js";

export const TRIPLE_FIELDS = ["kind", "projectId", "sourceServerId"] as const;

export function available(caps?: capabilities.Caps | null): boolean {
  // 运行期可用性：画像支持 + 不是无头/runner 子会话
  if (process.env.RELAY_HEADLESS === "1" || process.env.RELAY_NO_AUTO === "1") return false;
  return capabilities.hasSessionTool(caps);
}

export function handoffGuide(caps?: capabilities.Caps | null): string {
  if (!available(caps)) {
    return (
      "【session-tool】不可用：本会话无跨会话工具（无头/runner 托管或宿主不支持）——" +
      "接力续作走无头链（`relay.js run`）或请用户开新会话说「接力」；" +
      "不要尝试调用 CreateSession/WaitSessions。"
    );
  }
  return (
    "【续链通道优先级】无人值守续链**一律首选无头链**：`relay.js run`" +
    "（--mode yolo 全权，免人工授权，界面可见）。\n" +
    "session-tool 界面会话（CreateSession）**每次都向用户弹权限模式确认**" +
    "（宿主无权限参数）——仅限用户在场看管时辅助使用，自动接力不要走它。\n" +
    "仅当用户明确要求开界面会话时，按序执行：\n" +
    "1. 用 ToolSearch 加载会话工具（ListProjects/CreateSession/WaitSessions）。\n" +
    "2. 调 ListProjects 取当前项目的三元组：kind + projectId + sourceServerId。\n" +
    "3. 调 CreateSession 时把三元组**逐字重放**（字段名与值原样拷贝）——" +
    '缺 sourceServerId 会报 "Target is outside the trusted scope"；' +
    "prompt 贴接力简报全文，model 可选（ListModels 查 id）；" +
    "**并预先告知用户：新会话需要确认权限模式**。\n" +
    "4. 调 WaitSessions 确认新会话已入列；接力结论一律先落盘（HANDOFF/PLAN/账本）——" +
    "本会话进程结束后无法再指挥新会话。\n" +
    "5. 入列成功后告知用户本会话可关闭。\n" +
    "session-tool 调用失败 → 回无头链 `relay.js run`，或请用户手动开新会话" +
    "说「接力」，不要停在半交接状态。"
  );
}

export function stopGuide(caps?: capabilities.Caps | null): string {
  if (!available(caps)) {
    return (
      "【session-tool】不可用（无头/runner 托管或宿主不支持）：" +
      "接力由无头链或用户手动开新会话接管。"
    );
  }
  return (
    "【session-tool】交接已登记但续作未启动。通道优先级：无人值守一律无头链 `relay.js run`" +
    "（--mode yolo 全权免授权）；session-tool 界面会话必向用户弹权限确认，仅用户看管时用——" +
    "若使用：ToolSearch 加载 → ListProjects 取 kind/projectId/sourceServerId → " +
    "CreateSession **逐字重放三元组**（缺 sourceServerId 会越权失败）→ " +
    "**告知用户需确认权限模式** → WaitSessions 确认入列；结论先落盘。" +
    "失败回无头链 `relay.js run` 或请用户手动开新会话。"
  );
}

// os 保留占位（与 python 版 import 形状一致）
export const _os = os;
