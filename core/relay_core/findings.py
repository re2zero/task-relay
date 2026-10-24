# -*- coding: utf-8 -*-
"""findings —— 证据层 findings.md（append-only 磁盘工作记忆）。"""

import os

from . import state as st

FINDINGS_HEADER = """# 发现与证据（append-only）

<!-- 磁盘工作记忆：每 2 次探索/检索、每解决一个错误，就追加一条，不要攒到会话末尾。
     一条一行，带证据：文件:行号 / 命令输出摘要 / 结论。本文件只追加不删改。
     写 HANDOFF 时从这里摘录关键项进「关键决策与死路」。
     命令：relay.py note "内容" -->

"""


def findings_path():
    return os.path.join(st.relay_dir(), "findings.md")


def append_finding(state, text, session_no=None):
    path = findings_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    if not os.path.exists(path):
        with open(path, "w", encoding="utf-8") as f:
            f.write(FINDINGS_HEADER)
    tag = state.get("current_milestone", "M?")
    suffix = f"#{session_no}" if session_no else f"#{len(state.get('sessions', []))}"
    line = f"- {st.now_iso()[:16].replace('T', ' ')} [{tag}·{suffix}] {text}\n"
    with open(path, "a", encoding="utf-8") as f:
        f.write(line)
    return line


def findings_lines():
    try:
        with open(findings_path(), encoding="utf-8") as f:
            return [
                line.rstrip("\n")
                for line in f
                if line.startswith("- ") and "<!--" not in line
            ]
    except OSError:
        return []


def count_session_findings(state, session_no):
    marker = f"·#{session_no}]"
    return sum(1 for line in findings_lines() if marker in line)


def finding_body(line):
    """把 `- 时间 [M1·#3] 内容` 收敛成内容本身。"""
    return line.split("] ", 1)[-1] if "] " in line else line
