// ZCode 宿主画像（适配器私有，不随 dist 同步）。TS 版 profile：由 relay.js
// 经 --profile zcode 或 RELAY_PROFILE=zcode 加载（在 scripts/ 下按 profile_<name>
// .{js,mjs,ts} 搜索）。python 版 profile_zcode.py 与本文件并存，切换后退役。
//
// 实查事实（docs/ADAPTERS.md「ZCode」；2026-10-27 于 0.17.0 实证复核）：
// - 钩子 process 型、stdin 带 session_id；无 PreCompact——压缩重锚靠 SessionStart(matcher 含 compact)；
// - Stop 可 decision:block 拦回续跑，上限 3 次；
// - 跨会话读取：ReadSessionContext 工具（交互会话；无头会话无 ToolSearch，拿不到）；
// - 调度器 CronCreate 仅交互会话可用，且只能单跳辅助：自动化开出的会话无权再排程
//   （"already belongs to a scheduled task"）、子 agent/无头环境无 Cron 工具、工具契约
//   禁止 prompt 再排程——cron 自续链不可行，接力主通道 = 无头链（zcode.cjs -p）。
// - session-tool 通道（2026-11-27 实证）：ListProjects/CreateSession/WaitSessions 仅交互
//   会话可用；project 三元组（kind/projectId/sourceServerId）须逐字重放。缺省续链仍走
//   无头链，交互会话的交接/Stop 文案追加 session-tool 驾驶舱指引（见 T8）。

import { Profile } from "./relay_core/profiles.js";

export const PROFILE = new Profile({
  precompact: false,
  schedule_mode: "headless", // 缺省续链仍是无头链
  session_tool: true, // 交互会话可用 ListProjects/CreateSession/WaitSessions
  headless_cmd:
    // --mode yolo + --surface terminal：从桌面会话内拉链时，无头会话缺省被接管的
    // desktop surface 管权限（yolo 被无视仍弹授权，dtk-gpui 实弹踩中）；terminal
    // 面权限由 CLI 自判，yolo 生效免授权。代价：会话不上界面列表，过程透明度由看板承担。
    'node "${ZCODE_CLI:-/opt/ZCode/resources/glm/zcode.cjs}" -p "{prompt}" --mode yolo --surface terminal --cwd "{cwd}"',
  cross_session_read: "ReadSessionContext",
});
