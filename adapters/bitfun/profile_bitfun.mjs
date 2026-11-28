// BitFun（OpenBitFun）宿主画像（适配器私有，配合 --profile-file / RELAY_PROFILE_PATH）。
// python 版 profile_bitfun.py 与本文件并存，切换后退役。
//
// 实查事实（docs/ADAPTERS.md「BitFun」）：
// - hook 契约 = Codex：只支持 type:"command"；不注入插件根变量——RELAY_CLI 指路；
// - Stop 续跑上限 3；PreCompact 事件存在但本适配器未接；
// - 无调度器：自动接力走无头 `openbitfun exec --auto` / 手动。

// 注意：本文件不在 scripts/relay_core 的两级搜索路径内，经 RELAY_PROFILE_PATH 指路
import { Profile } from "./relay_core/profiles.js";

export const PROFILE = new Profile({
  precompact: false,
  schedule_mode: "headless",
  headless_cmd: 'cd "{cwd}" && "${BITFUN_BIN:-openbitfun}" exec "{prompt}" --auto',
  cross_session_read: null,
});
