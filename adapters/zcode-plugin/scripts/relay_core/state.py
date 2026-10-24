# -*- coding: utf-8 -*-
"""state —— .relay/state.json 会话账本：路径、原子写、跨进程锁、会话登记。"""

import contextlib
import json
import os
from datetime import datetime, timezone

RELAY_DIRNAME = ".relay"


def now_iso():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def project_root():
    return (
        os.environ.get("ZCODE_PROJECT_DIR")
        or os.environ.get("CLAUDE_PROJECT_DIR")
        or os.environ.get("RELAY_PROJECT_DIR")
        or os.environ.get("PROJECT_DIR")
        or os.getcwd()
    )


def relay_dir():
    return os.path.join(project_root(), RELAY_DIRNAME)


def state_path():
    return os.path.join(relay_dir(), "state.json")


def load_state():
    with open(state_path(), "r", encoding="utf-8") as f:
        return json.load(f)


def save_state(state):
    """原子写（临时文件 + os.replace），并发钩子下不会留下半截 JSON。"""
    state["updated"] = now_iso()
    tmp = state_path() + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, state_path())


@contextlib.contextmanager
def state_lock():
    """账本读改写互斥（钩子可能并发）；无 fcntl 的平台退化为无锁。"""
    path = state_path() + ".lock"
    try:
        import fcntl
    except ImportError:
        yield
        return
    os.makedirs(os.path.dirname(path), exist_ok=True)
    f = open(path, "w")
    try:
        fcntl.flock(f.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(f.fileno(), fcntl.LOCK_UN)
        f.close()


def update_state(fn):
    """加锁执行 load → fn(state) → save，返回 fn 结果。"""
    with state_lock():
        state = load_state()
        result = fn(state)
        save_state(state)
        return result


def current_session_id_env():
    return os.environ.get("CLAUDE_SESSION_ID") or os.environ.get("ZCODE_SESSION_ID")


def find_session(state, sid):
    for s in state.get("sessions", []):
        if s.get("session_id") == sid:
            return s
    return None


def register_session(state, sid):
    """按 session_id 幂等登记会话；返回该会话条目。"""
    if not sid:
        active = [s for s in state["sessions"] if s.get("status") == "active"]
        if active:
            return active[-1]
        sid = "adhoc"
    s = find_session(state, sid)
    if s:
        return s
    entry = {
        "n": len(state["sessions"]) + 1,
        "session_id": sid,
        "started": now_iso(),
        "ended": None,
        "handoff": None,
        "status": "active",
    }
    state["sessions"].append(entry)
    return entry


def last_done_session(state):
    done = [s for s in state.get("sessions", []) if s.get("handoff")]
    return done[-1] if done else None


def session_no(state, sid=None):
    entry = find_session(state, sid) if sid else None
    if entry:
        return entry["n"]
    active = [s for s in state.get("sessions", []) if s.get("status") == "active"]
    if active:
        return active[-1]["n"]
    return len(state.get("sessions", [])) + 1
