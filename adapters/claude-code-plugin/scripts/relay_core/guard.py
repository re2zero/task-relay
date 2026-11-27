# -*- coding: utf-8 -*-
"""guard —— 权限策略闸：不可逆操作的确定性 deny 白名单。

PreToolUse / PermissionRequest 钩子的唯一判定入口。纯 stdlib、无网络、
不写盘：一条命令的判定在微秒级，远低于钩子 50ms 预算。

规则分三层（命中即 deny，理由以 ``deny:`` 前缀返回）：

1. **内置禁区**（对应 CONSTITUTION「安全禁区」，配置文件删不掉）：
   ``rm -rf`` 绝对路径/家目录、``sudo rm``、``mkfs``、``dd if=``、
   ``git push --force``、``git reset --hard``、``git clean -f``、
   直写块设备（``> /dev/sd*``）、``shutdown/reboot/poweroff/halt``。
2. **项目追加**：``.relay/config.json`` 的 ``guard.extra_rules``
   （``[{"id": "...", "pattern": "正则", "reason": "..."}]``）。
3. **项目豁免**：同文件的 ``guard.exempt``（正则列表，命中则放行）。

配置文件缺失/损坏一律按空配置处理（内置禁区照常生效）。本闸只拦
“命令文本里出现不可逆操作”，不做沙箱：变量拼接、脚本文件内部的删除
不在覆盖范围——那是审计轮与权限模式的职责。

判定边界（如实）：只检查 shell 类工具（Bash/Shell/...）的 command 字段；
Write/Edit 等非 shell 工具不看内容（写脚本本身不是不可逆操作，执行才
是，执行时会再次经过本闸）。
"""

import json
import os
import re
import shlex

from . import state as st

DENY_PREFIX = "deny:"

# 视为「shell 命令」的工具名（大小写不敏感）。宿主新增工具名时可在
# config.json 的 guard.tools 追加（见 _shell_tools）。
DEFAULT_SHELL_TOOLS = frozenset({
    "bash", "shell", "sh", "zsh", "fish", "terminal", "run_command",
    "exec_command", "shell_command", "bash_command",
})

# 可写在命令前面的包装器：其后的参数不是命令本体（sudo rm 由专门规则
# 兜底，这里剥离是为了识别 `env FOO=1 rm ...` 之类的形态）。
WRAPPERS = frozenset({"sudo", "doas", "command", "nohup", "time", "exec", "env"})
SUDO_OPTS_WITH_ARG = frozenset({
    "-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U", "-T", "-D", "-R",
    "--user", "--group", "--prompt", "--close-from", "--host", "--role",
    "--type", "--other-user", "--command-timeout", "--chdir",
})

# 命令位置：行首 / 分号、&&、||、管道之后 / 命令替换（$( 与反引号）之后。
_CMD_START = r"(?:^|[;&|]\s*|\$\(\s*|`\s*)"
_SUDO = r"(?:sudo|doas)\s+(?:-\S+\s+)*"

# 文本类规则（正则扫原文，能覆盖引号内拼接与命令替换）。
TEXT_RULES = (
    ("sudo-rm", re.compile(_CMD_START + _SUDO + r"\brm\b"),
     "sudo rm 删除（宪法禁区）"),
    ("mkfs", re.compile(_CMD_START + r"(?:" + _SUDO + r")?mkfs(?:\.\w+)?\b"),
     "格式化文件系统（mkfs，宪法禁区）"),
    ("dd", re.compile(_CMD_START + r"(?:" + _SUDO + r")?dd\b[^\n;&|]*\bif\s*="),
     "裸设备/镜像写入（dd if=，宪法禁区）"),
    ("blockdev", re.compile(
        r">\s*/dev/(?:sd[a-z](?![a-z])|hd[a-z](?![a-z])|vd[a-z](?![a-z])|"
        r"nvme\d|mmcblk\d|disk[0-9/]|mapper/|loop\d|rd\d|raw\d)"),
     "直接写块设备（宪法禁区）"),
    ("shutdown", re.compile(_CMD_START + r"(?:" + _SUDO + r")?"
                            r"(?:shutdown|reboot|poweroff|halt)\b"),
     "关机/重启（宪法禁区）"),
)

_SEPARATOR = re.compile(r"(?:&&|\|\||[;&|\n])")


def _as_list(val):
    return [x for x in val if isinstance(x, str)] if isinstance(val, list) else []


def config_path():
    return os.path.join(st.relay_dir(), "config.json")


_CFG_CACHE = {"key": None, "value": {}}


def load_config(path=None):
    """读 .relay/config.json（带 mtime 缓存）；缺失/损坏返回 {}。

    损坏时不抛错也不禁用内置规则：护栏失效只影响项目自定义层。
    """
    path = path or config_path()
    try:
        info = os.stat(path)
    except OSError:
        return {}
    key = (path, info.st_mtime_ns, info.st_size)
    if _CFG_CACHE["key"] == key:
        return _CFG_CACHE["value"]
    try:
        with open(path, "r", encoding="utf-8") as f:
            value = json.load(f)
        if not isinstance(value, dict):
            value = {}
    except (OSError, ValueError):
        value = {}
    _CFG_CACHE["key"], _CFG_CACHE["value"] = key, value
    return value


def _guard_cfg(cfg):
    g = cfg.get("guard") if isinstance(cfg, dict) else None
    return g if isinstance(g, dict) else {}


def _shell_tools(cfg):
    tools = set(DEFAULT_SHELL_TOOLS)
    for name in _as_list(_guard_cfg(cfg).get("tools")):
        tools.add(name.strip().lower())
    return tools


def _extract_command(payload):
    """从钩子 payload 取 shell command 文本；取不到返回空串。"""
    if isinstance(payload, str):
        return payload
    if not isinstance(payload, dict):
        return ""

    def from_dict(src, depth=0):
        for key in ("command", "cmd", "shell_command", "command_line"):
            val = src.get(key)
            if isinstance(val, str):
                return val
        if depth < 2:
            for key in ("tool_input", "toolInput", "input", "raw"):
                val = src.get(key)
                if isinstance(val, str):
                    return val
                if isinstance(val, dict):
                    found = from_dict(val, depth + 1)
                    if found:
                        return found
        return ""

    return from_dict(payload)


def _tokens(segment):
    try:
        return shlex.split(segment, comments=False, posix=True)
    except ValueError:  # 引号不闭合等：退化为空白切分，宁可多拦不漏拦
        return segment.split()


def _strip_wrappers(tokens):
    i = 0
    while i < len(tokens):
        word = os.path.basename(tokens[i])
        if word not in WRAPPERS:
            break
        i += 1
        if word in ("sudo", "doas"):
            while i < len(tokens) and tokens[i].startswith("-"):
                opt = tokens[i]
                i += 1
                if opt in SUDO_OPTS_WITH_ARG and i < len(tokens):
                    i += 1
        else:
            while i < len(tokens) and tokens[i].startswith("-"):
                i += 1
            if word == "env":
                while i < len(tokens) and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", tokens[i]):
                    i += 1
    return tokens[i:]


def _short_flags(args):
    """短选项合并串：-rf / -fr / -fdx → 'rffdx'（每个 token 的字母合并）。"""
    return "".join(a[1:] for a in args if re.fullmatch(r"-[A-Za-z]+", a))


def _danger_path(path):
    """rm 的目标是否属于不可逆范围：绝对路径、家目录、通配、上级目录。"""
    if path.startswith(("/", "~")):
        return True
    if path in (".", "..", "*", "./", "../", "./*", "../*"):
        return True
    return path.startswith("../")


def _check_rm(tokens):
    args = tokens[1:]
    short = _short_flags(args)
    recursive = "r" in short or "--recursive" in args
    force = "f" in short or "--force" in args
    if not (recursive and force):
        return None
    targets = [a for a in args if not a.startswith("-")]
    if any(_danger_path(t) for t in targets):
        return "递归强制删除（rm -rf 绝对路径/家目录/通配，宪法禁区）"
    return None


def _check_git(tokens):
    if len(tokens) < 2:
        return None
    sub, args = tokens[1], tokens[2:]
    short = _short_flags(args)
    if sub == "push":
        if "--force" in args or "f" in short:
            return "强制推送（git push --force，宪法禁区）"
    elif sub == "reset" and "--hard" in args:
        return "丢弃工作区（git reset --hard，宪法禁区）"
    elif sub == "clean":
        if "--force" in args or "f" in short:
            return "清理未跟踪文件（git clean -f[d]，宪法禁区）"
    return None


TOKEN_RULES = (
    ("rm", _check_rm),
    ("git", _check_git),
)


def _compiled_extra(cfg):
    rules = []
    for item in _guard_cfg(cfg).get("extra_rules") or []:
        if not isinstance(item, dict):
            continue
        pattern = item.get("pattern")
        if not isinstance(pattern, str) or not pattern:
            continue
        try:
            rules.append((item.get("id") or "custom", re.compile(pattern),
                          item.get("reason") or "项目自定义禁区"))
        except re.error:
            continue  # 坏正则忽略，不拖垮整张表
    return rules


def _compiled_exempt(cfg):
    out = []
    for pattern in _as_list(_guard_cfg(cfg).get("exempt")):
        try:
            out.append(re.compile(pattern))
        except re.error:
            continue
    return out


def _rules(cfg):
    """(id, matcher, reason)；matcher 是 compiled regex 或 callable(tokens)。"""
    rules = list(TEXT_RULES) + list(_compiled_extra(cfg))
    for name, checker in TOKEN_RULES:
        rules.append((name, checker, None))
    return rules


def decide(tool, payload=None):
    """判定一次工具调用。返回 ``None``（放行）或 ``"deny:<理由>"``。

    tool: 宿主工具名（Bash/Shell/...）；payload: 规范钩子 payload，需带
    tool_input.command（兼容 raw/input/toolInput 与纯字符串）。
    """
    try:
        cfg = load_config()
        if (tool or "").strip().lower() not in _shell_tools(cfg):
            return None
        command = _extract_command(payload).strip()
        if not command:
            return None
        for rx in _compiled_exempt(cfg):
            if rx.search(command):
                return None
        for rule_id, matcher, reason in _rules(cfg):
            if callable(matcher):
                for segment in _SEPARATOR.split(command):
                    tokens = _strip_wrappers(_tokens(segment))
                    if not tokens or os.path.basename(tokens[0]) != rule_id:
                        continue
                    hit = matcher(tokens)
                    if hit:
                        return DENY_PREFIX + hit
            elif matcher.search(command):
                return DENY_PREFIX + reason
        return None
    except Exception:
        # 护栏自身故障不得卡死会话：放行并交给宿主权限模式兜底。
        return None
