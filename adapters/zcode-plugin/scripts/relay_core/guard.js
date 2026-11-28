// guard —— 权限策略闸：不可逆操作的确定性 deny 白名单。
//
// PreToolUse / PermissionRequest 钩子的唯一判定入口。纯 stdlib、无网络、
// 不写盘：一条命令的判定在微秒级，远低于钩子 50ms 预算。
//
// 规则分三层（命中即 deny，理由以 ``deny:`` 前缀返回）：
// 1. **内置禁区**（对应 CONSTITUTION「安全禁区」，配置文件删不掉）：
//    ``rm -rf`` 绝对路径/家目录、``sudo rm``、``mkfs``、``dd if=``、
//    ``git push --force``、``git reset --hard``、``git clean -f``、
//    直写块设备（``> /dev/sd*``）、``shutdown/reboot/poweroff/halt``。
// 2. **项目追加**：``.relay/config.json`` 的 ``guard.extra_rules``
//    （``[{"id": "...", "pattern": "正则", "reason": "..."}]``）。
// 3. **项目豁免**：同文件的 ``guard.exempt``（正则列表，命中则放行）。
//
// 配置文件缺失/损坏一律按空配置处理（内置禁区照常生效）。本闸只拦
// 「命令文本里出现不可逆操作」，不做沙箱：变量拼接、脚本文件内部的删除
// 不在覆盖范围——那是审计轮与权限模式的职责。
//
// 判定边界（如实）：只检查 shell 类工具（Bash/Shell/...）的 command 字段；
// Write/Edit 等非 shell 工具不看内容（写脚本本身不是不可逆操作，执行才
// 是，执行时会再次经过本闸）。
import fs from "node:fs";
import path from "node:path";
import * as st from "./state.js";
export const DENY_PREFIX = "deny:";
// 视为「shell 命令」的工具名（大小写不敏感）。宿主新增工具名时可在
// config.json 的 guard.tools 追加（见 shellTools）。
export const DEFAULT_SHELL_TOOLS = new Set([
    "bash", "shell", "sh", "zsh", "fish", "terminal", "run_command",
    "exec_command", "shell_command", "bash_command",
]);
// 可写在命令前面的包装器：其后的参数不是命令本体（sudo rm 由专门规则
// 兜底，这里剥离是为了识别 `env FOO=1 rm ...` 之类的形态）。
const WRAPPERS = new Set(["sudo", "doas", "command", "nohup", "time", "exec", "env"]);
const SUDO_OPTS_WITH_ARG = new Set([
    "-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U", "-T", "-D", "-R",
    "--user", "--group", "--prompt", "--close-from", "--host", "--role",
    "--type", "--other-user", "--command-timeout", "--chdir",
]);
// 命令位置：行首 / 分号、&&、||、管道之后 / 命令替换（$( 与反引号）之后。
const CMD_START = "(?:^|[;&|]\\s*|\\$\\(\\s*|`\\s*)";
const SUDO = "(?:sudo|doas)\\s+(?:-\\S+\\s+)*";
// 文本类规则（正则扫原文，能覆盖引号内拼接与命令替换）。
export const TEXT_RULES = [
    ["sudo-rm", new RegExp(CMD_START + SUDO + "\\brm\\b"), "sudo rm 删除（宪法禁区）"],
    ["mkfs", new RegExp(CMD_START + "(?:" + SUDO + ")?mkfs(?:\\.\\w+)?\\b"), "格式化文件系统（mkfs，宪法禁区）"],
    ["dd", new RegExp(CMD_START + "(?:" + SUDO + ")?dd\\b[^\\n;&|]*\\bif\\s*="), "裸设备/镜像写入（dd if=，宪法禁区）"],
    ["blockdev", new RegExp(">\\s*/dev/(?:sd[a-z](?![a-z])|hd[a-z](?![a-z])|vd[a-z](?![a-z])|" +
            "nvme\\d|mmcblk\\d|disk[0-9/]|mapper/|loop\\d|rd\\d|raw\\d)"), "直接写块设备（宪法禁区）"],
    ["shutdown", new RegExp(CMD_START + "(?:" + SUDO + ")?(?:shutdown|reboot|poweroff|halt)\\b"), "关机/重启（宪法禁区）"],
];
const SEPARATOR = /(?:&&|\|\||[;&|\n])/g;
function asList(val) {
    return Array.isArray(val) ? val.filter((x) => typeof x === "string") : [];
}
export function configPath() {
    return path.join(st.relayDir(), "config.json");
}
const CFG_CACHE = {
    key: null,
    value: {},
};
export function loadConfig(pathname) {
    // 读 .relay/config.json（带 mtime 缓存）；缺失/损坏返回 {}。
    // 损坏时不抛错也不禁用内置规则：护栏失效只影响项目自定义层。
    const p = pathname || configPath();
    let info;
    try {
        info = fs.statSync(p);
    }
    catch {
        return {};
    }
    const key = `${p}\u0000${info.mtimeMs}\u0000${info.size}`;
    if (CFG_CACHE.key === key)
        return CFG_CACHE.value;
    let value = {};
    try {
        value = JSON.parse(fs.readFileSync(p, "utf-8"));
        if (!value || typeof value !== "object" || Array.isArray(value))
            value = {};
    }
    catch {
        value = {};
    }
    CFG_CACHE.key = key;
    CFG_CACHE.value = value;
    return value;
}
function guardCfg(cfg) {
    const g = cfg?.guard;
    return g && typeof g === "object" && !Array.isArray(g) ? g : {};
}
function shellTools(cfg) {
    const tools = new Set(DEFAULT_SHELL_TOOLS);
    for (const name of asList(guardCfg(cfg).tools)) {
        tools.add(name.trim().toLowerCase());
    }
    return tools;
}
function extractCommand(payload) {
    // 从钩子 payload 取 shell command 文本；取不到返回空串
    if (typeof payload === "string")
        return payload;
    if (!payload || typeof payload !== "object")
        return "";
    function fromDict(src, depth = 0) {
        for (const key of ["command", "cmd", "shell_command", "command_line"]) {
            const val = src[key];
            if (typeof val === "string")
                return val;
        }
        if (depth < 2) {
            for (const key of ["tool_input", "toolInput", "input", "raw"]) {
                const val = src[key];
                if (typeof val === "string")
                    return val;
                if (val && typeof val === "object" && !Array.isArray(val)) {
                    const found = fromDict(val, depth + 1);
                    if (found)
                        return found;
                }
            }
        }
        return "";
    }
    return fromDict(payload);
}
// posix shlex 简版：空白切分、单双引号成组；引号不闭合 → 退回空白切分
//（python 版 shlex.split 抛 ValueError 后同样退化，宁可多拦不漏拦）。
function tokens(segment) {
    const out = [];
    let cur = "";
    let hasTok = false;
    let quote = null;
    for (const ch of segment) {
        if (quote) {
            if (ch === quote) {
                quote = null;
            }
            else {
                cur += ch;
            }
        }
        else if (ch === "'" || ch === '"') {
            quote = ch;
            hasTok = true;
        }
        else if (/\s/.test(ch)) {
            if (hasTok || cur) {
                out.push(cur);
                cur = "";
                hasTok = false;
            }
        }
        else {
            cur += ch;
            hasTok = true;
        }
    }
    if (quote) {
        return segment.trim() ? segment.trim().split(/\s+/) : [];
    }
    if (hasTok || cur)
        out.push(cur);
    return out;
}
function basenameOf(p) {
    const norm = p.replaceAll("\\", "/");
    const idx = norm.lastIndexOf("/");
    return idx >= 0 ? norm.slice(idx + 1) : norm;
}
function stripWrappers(tokensIn) {
    let i = 0;
    while (i < tokensIn.length) {
        const word = basenameOf(tokensIn[i]);
        if (!WRAPPERS.has(word))
            break;
        i += 1;
        if (word === "sudo" || word === "doas") {
            while (i < tokensIn.length && tokensIn[i].startsWith("-")) {
                const opt = tokensIn[i];
                i += 1;
                if (SUDO_OPTS_WITH_ARG.has(opt) && i < tokensIn.length)
                    i += 1;
            }
        }
        else {
            while (i < tokensIn.length && tokensIn[i].startsWith("-"))
                i += 1;
            if (word === "env") {
                while (i < tokensIn.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokensIn[i]))
                    i += 1;
            }
        }
    }
    return tokensIn.slice(i);
}
// 短选项合并串：-rf / -fr / -fdx → 'rffdx'（每个 token 的字母合并）
function shortFlags(args) {
    return args
        .filter((a) => /^-[A-Za-z]+$/.test(a))
        .map((a) => a.slice(1))
        .join("");
}
// rm 的目标是否属于不可逆范围：绝对路径、家目录、通配、上级目录
function dangerPath(p) {
    if (p.startsWith("/") || p.startsWith("~"))
        return true;
    if ([".", "..", "*", "./", "../", "./*", "../*"].includes(p))
        return true;
    return p.startsWith("../");
}
function checkRm(tokensIn) {
    const args = tokensIn.slice(1);
    const short = shortFlags(args);
    const recursive = short.includes("r") || args.includes("--recursive");
    const force = short.includes("f") || args.includes("--force");
    if (!(recursive && force))
        return null;
    const targets = args.filter((a) => !a.startsWith("-"));
    if (targets.some(dangerPath)) {
        return "递归强制删除（rm -rf 绝对路径/家目录/通配，宪法禁区）";
    }
    return null;
}
function checkGit(tokensIn) {
    if (tokensIn.length < 2)
        return null;
    const sub = tokensIn[1];
    const args = tokensIn.slice(2);
    const short = shortFlags(args);
    if (sub === "push") {
        if (args.includes("--force") || short.includes("f")) {
            return "强制推送（git push --force，宪法禁区）";
        }
    }
    else if (sub === "reset" && args.includes("--hard")) {
        return "丢弃工作区（git reset --hard，宪法禁区）";
    }
    else if (sub === "clean") {
        if (args.includes("--force") || short.includes("f")) {
            return "清理未跟踪文件（git clean -f[d]，宪法禁区）";
        }
    }
    return null;
}
const TOKEN_RULES = [
    ["rm", checkRm],
    ["git", checkGit],
];
function compiledExtra(cfg) {
    const rules = [];
    for (const item of guardCfg(cfg).extra_rules || []) {
        if (!item || typeof item !== "object" || Array.isArray(item))
            continue;
        const pattern = item.pattern;
        if (typeof pattern !== "string" || !pattern)
            continue;
        try {
            rules.push([
                String(item.id || "custom"),
                new RegExp(pattern),
                String(item.reason || "项目自定义禁区"),
            ]);
        }
        catch {
            /* 坏正则忽略，不拖垮整张表 */
        }
    }
    return rules;
}
function compiledExempt(cfg) {
    const out = [];
    for (const pattern of asList(guardCfg(cfg).exempt)) {
        try {
            out.push(new RegExp(pattern));
        }
        catch {
            /* 坏正则忽略 */
        }
    }
    return out;
}
function rules(cfg) {
    // [id, matcher, reason]；matcher 是 compiled regex 或 callable(tokens)
    const out = [
        ...TEXT_RULES,
        ...compiledExtra(cfg).map((r) => r),
    ];
    for (const [name, checker] of TOKEN_RULES) {
        out.push([name, checker, null]);
    }
    return out;
}
export function decide(tool, payload) {
    // 判定一次工具调用。返回 ``null``（放行）或 ``"deny:<理由>"``。
    // tool: 宿主工具名（Bash/Shell/...）；payload: 规范钩子 payload，需带
    // tool_input.command（兼容 raw/input/toolInput 与纯字符串）。
    try {
        const cfg = loadConfig();
        if (!(tool || "").trim().toLowerCase())
            return null;
        if (!shellTools(cfg).has((tool || "").trim().toLowerCase()))
            return null;
        const command = extractCommand(payload).trim();
        if (!command)
            return null;
        for (const rx of compiledExempt(cfg)) {
            if (rx.test(command))
                return null;
        }
        for (const [ruleId, matcher, reason] of rules(cfg)) {
            if (typeof matcher === "function") {
                for (const segment of command.split(SEPARATOR)) {
                    const toks = stripWrappers(tokens(segment));
                    if (!toks.length || basenameOf(toks[0]) !== ruleId)
                        continue;
                    const hit = matcher(toks);
                    if (hit)
                        return DENY_PREFIX + hit;
                }
            }
            else if (matcher.test(command)) {
                return DENY_PREFIX + (reason || "");
            }
        }
        return null;
    }
    catch {
        // 护栏自身故障不得卡死会话：放行并交给宿主权限模式兜底。
        return null;
    }
}
