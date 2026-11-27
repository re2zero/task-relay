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


def atomic_write(path, text):
    """唯一临时文件 + os.replace：并发写者不再共用 .tmp 互相搬走对方的文件。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(text)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def save_state(state):
    """原子写，配合 state_lock 的互斥，并发钩子下不会留下半截 JSON。"""
    state["updated"] = now_iso()
    atomic_write(state_path(), json.dumps(state, ensure_ascii=False, indent=2) + "\n")


@contextlib.contextmanager
def file_lock(name):
    """账本侧通用互斥（state/plan/chain 各一把）；无 fcntl 的平台退化为无锁。"""
    path = os.path.join(relay_dir(), name)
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


def state_lock():
    return file_lock("state.json.lock")


def plan_lock():
    return file_lock("plan.json.lock")


def update_state(fn):
    """加锁执行 load → fn(state) → save，返回 fn 结果。"""
    with state_lock():
        state = load_state()
        result = fn(state)
        save_state(state)
        return result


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
    """最近完成交接的会话：按 ended 取最新（多 lane 时列表顺序 ≠ 完成顺序）。"""
    done = [s for s in state.get("sessions", []) if s.get("handoff")]
    if not done:
        return None
    return max(done, key=lambda s: s.get("ended") or "")


def session_no(state, sid=None):
    entry = find_session(state, sid) if sid else None
    if entry:
        return entry["n"]
    active = [s for s in state.get("sessions", []) if s.get("status") == "active"]
    if active:
        return active[-1]["n"]
    return len(state.get("sessions", [])) + 1


def current_session_id_env():
    return os.environ.get("CLAUDE_SESSION_ID") or os.environ.get("ZCODE_SESSION_ID")


def touch_heartbeat():
    """L2 watchdog 的确定性信号：只 touch mtime，失败静默。

    钩子侧每事件都调（SessionStart/UserPromptSubmit/Stop），必须保持极轻：
    1 次 utime，不取锁、不读账本。文件不存在时补建一次。
    """
    path = os.path.join(relay_dir(), "heartbeat")
    try:
        os.utime(path, None)
        return True
    except OSError:
        pass
    try:
        with open(path, "a", encoding="utf-8"):
            pass
        os.utime(path, None)
        return True
    except OSError:
        return False
