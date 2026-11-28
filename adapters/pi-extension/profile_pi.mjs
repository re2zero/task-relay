// pi / omp 宿主画像（适配器私有，配合 relay.js）。
// python 版 profile_pi.py 与本文件并存，切换后退役。
//
// - 无 hooks.json，只有扩展 API：注入走 context 事件前置到最新 user 消息（inject=prepend）；
// - turn_end 无 block 语义：拦截降级为 ui.notify；
// - 无调度器实查（pi -p / omp -p 未确认）：排程降级 manual；
// - 出站渲染为规范 JSON 直出，由宿主扩展消费 action/text/reason。

import { Profile } from "./relay_core/profiles.js";
import { pyJson } from "./relay_core/pyjson.js";

class PiProfile extends Profile {
  static name = "pi";
  name = "pi";

  render(event, response) {
    if (response === null || response === undefined) return null;
    const action = response.action;
    if (action === "inject") {
      return pyJson({ action: "inject", text: response.text ?? "" });
    }
    if (action === "block") {
      return pyJson({ action: "block", reason: response.reason ?? "" });
    }
    return "{}";
  }
}

export const PROFILE = new PiProfile({
  inject: "prepend",
  block: false,
  precompact: false,
  schedule_mode: "manual",
  headless_cmd: null,
  cross_session_read: null,
});
