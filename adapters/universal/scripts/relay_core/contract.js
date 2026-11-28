// contract —— 契约层：规范事件与规范响应的类型。
//
// 这是宿主知识的边界墙：内核只面对这里的规范类型，适配器（Profile）负责
// 「宿主事件名/payload/输出形状 ↔ 规范类型」的双向翻译。详见 docs/ADAPTERS.md。
// 七个规范事件
export const CANONICAL_EVENTS = [
    "session-start", "user-prompt", "compact", "stop", "pre-tool", "post-tool",
    "permission",
];
// 宿主事件名别名 → 规范事件（大小写/连字符/下划线/点号不敏感）
export const HOOK_EVENTS = {
    sessionstart: "session-start",
    startup: "session-start",
    resume: "session-start",
    start: "session-start",
    userpromptsubmit: "user-prompt",
    userprompt: "user-prompt",
    prompt: "user-prompt",
    precompact: "compact",
    compact: "compact",
    stop: "stop",
    pretooluse: "pre-tool",
    pretool: "pre-tool",
    posttooluse: "post-tool",
    posttool: "post-tool",
    permissionrequest: "permission",
    permission: "permission",
};
// 规范响应：inject=注入上下文 / block=请求续跑拦回 / deny=权限闸拒绝 / none=静默
export const RESP_INJECT = "inject";
export const RESP_BLOCK = "block";
export const RESP_DENY = "deny";
export const RESP_NONE = "none";
export function inject(text) {
    return { action: RESP_INJECT, text };
}
export function block(reason) {
    return { action: RESP_BLOCK, reason };
}
export function deny(reason) {
    return { action: RESP_DENY, reason };
}
export function silent() {
    return { action: RESP_NONE, reason: null };
}
export function canonicalEvent(raw) {
    const key = (raw || "").toLowerCase().replaceAll(/[-_.]/g, "");
    return HOOK_EVENTS[key] ?? null;
}
