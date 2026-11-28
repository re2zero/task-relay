// Claude Code 宿主画像（适配器私有，不随 dist 同步）。
// python 版 profile_claude.py 与本文件并存，切换后退役。
//
// - 钩子与 ZCode 同形（command 字符串型），另有 PreCompact 事件直连规范 compact；
// - 无 CronCreate 类调度器：自动接力走无头 `claude -p` / 手动；
// - 无 ReadSessionContext 工具：简报不引导跨会话拉取，只读交接文档。

import { Profile } from "./relay_core/profiles.js";

export const PROFILE = new Profile({
  precompact: true,
  schedule_mode: "headless",
  headless_cmd: 'cd "{cwd}" && "${CLAUDE_BIN:-claude}" -p "{prompt}"',
  cross_session_read: null,
});
