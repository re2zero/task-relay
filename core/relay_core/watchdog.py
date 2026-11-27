# -*- coding: utf-8 -*-
"""watchdog —— L2 外环监护人：心跳判据、休眠免疫、重拉链条、ALERT 与 systemd 安装。

判据全部是确定性信号（design 铁律）：
- 计划未完成：plan.json 有任务且非全 done，无 RELAY:EXIT，state 非 done；
- 链没在跑：``.relay/chain.lock`` 可 flock（runner 活着时持有该锁）；
- 心跳超龄：``.relay/heartbeat`` 的 mtime 超过 ``watchdog.heartbeat_stale_secs``
  （缺省 600s；文件缺失视为无限超龄）。

三者同时成立才拉链。拉链计数写入账本 ``budget.used_restarts``（跨检查/跨链
持久）；若期间任务状态有进展则计数清零，连续重启且无进展超过
``budget.max_restarts`` → 写 ``.relay/ALERT.md`` 停手，等人工处置。

休眠免疫：``/proc/uptime`` 增量显著小于墙钟增量（系统睡过）→ 本轮跳过判定，
只更新采样；否则睡眠唤醒后的「心跳超龄」会误判成链条死亡。

安装：systemd user timer（缺省 5 分钟）+ ``loginctl enable-linger`` 提示；
无 systemd（容器/WSL1）退化为打印 crontab 行（不自动改用户 crontab）。
"""

import getpass
import hashlib
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import time

from . import board, plan
from . import state as st

WATCHDOG_STATE = "watchdog.json"
WATCHDOG_LOG = "watchdog.log"
CHECK_INTERVAL_DEFAULT = 300       # systemd timer 周期（秒），design §0 约定 5min
HEARTBEAT_STALE_DEFAULT = 600      # 心跳超龄阈值（秒）
SLEEP_SKIP_DEFAULT = 60            # 墙钟与 uptime 增量差超过此值视为系统睡过
LAUNCH_ARGS_DEFAULT = ["run", "--max", "8"]

USAGE = ("用法：watchdog <check|install|uninstall|status|reset> [--dry-run]\n"
         "  check        单次判定：计划未完 && 链锁可拿 && 心跳超龄 → 拉起链条\n"
         "  install      安装 systemd user timer（5min；无 systemd 打印 crontab 行）\n"
         "  uninstall    停用并移除 timer\n"
         "  status       查看心跳/链锁/重启计数/ALERT/定时器安装状态\n"
         "  reset        清 ALERT.md 与重启计数（人工修复之后用）")


# --------------------------------------------------------------------------- #
# 配置与路径                                                                   #
# --------------------------------------------------------------------------- #

def _cfg():
    """读 .relay/config.json 的 watchdog 段；缺失/损坏按空配置。"""
    path = os.path.join(st.relay_dir(), "config.json")
    try:
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    except (OSError, ValueError):
        return {}
    wd = cfg.get("watchdog") if isinstance(cfg, dict) else None
    return wd if isinstance(wd, dict) else {}


def _number(value, default, minimum=0):
    try:
        num = float(value)
    except (TypeError, ValueError):
        return default
    return num if num >= minimum else default


def _heartbeat_stale_secs(cfg):
    return _number(cfg.get("heartbeat_stale_secs"), HEARTBEAT_STALE_DEFAULT)


def _sleep_skip_secs(cfg):
    return _number(cfg.get("sleep_skip_secs"), SLEEP_SKIP_DEFAULT)


def _launch_args(cfg):
    raw = cfg.get("launch_args")
    if isinstance(raw, list) and raw and all(isinstance(x, str) for x in raw):
        return list(raw)
    return list(LAUNCH_ARGS_DEFAULT)


def _heartbeat_path():
    return os.path.join(st.relay_dir(), "heartbeat")


def _alert_path():
    return os.path.join(st.relay_dir(), "ALERT.md")


def heartbeat_age(now=None):
    """心跳 mtime 距今秒数；文件不存在返回 None（视为无限超龄）。"""
    try:
        return max(0, int((now if now is not None else time.time())
                          - os.path.getmtime(_heartbeat_path())))
    except OSError:
        return None


def _read_uptime():
    """Linux 的系统运行秒数；不可用平台返回 None（不做休眠判定）。"""
    try:
        with open("/proc/uptime", encoding="utf-8") as f:
            return float(f.read().split()[0])
    except (OSError, ValueError, IndexError):
        return None


def _slept(prev_uptime, prev_wall, uptime, wall, tolerance):
    """墙钟增量 - uptime 增量 > 容差 → 期间系统睡过（纯函数，便于单测）。"""
    if None in (prev_uptime, prev_wall, uptime, wall):
        return False
    wall_delta = wall - prev_wall
    up_delta = uptime - prev_uptime
    if wall_delta <= 0:
        return False
    return (wall_delta - up_delta) > tolerance


# --------------------------------------------------------------------------- #
# 持久化：watchdog.json / 日志 / 账本计数                                      #
# --------------------------------------------------------------------------- #

def _load_wd_state():
    path = os.path.join(st.relay_dir(), WATCHDOG_STATE)
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _save_wd_state(data):
    try:
        st.atomic_write(os.path.join(st.relay_dir(), WATCHDOG_STATE),
                        json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    except OSError:
        pass


def _log(msg):
    path = os.path.join(st.relay_dir(), WATCHDOG_LOG)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(f"{st.now_iso()} [watchdog] {msg}\n")
    except OSError:
        pass


def _limits(doc):
    """(used_restarts, max_restarts)；坏值回退缺省。"""
    b = doc.get("budget") or {}
    default = plan.DEFAULT_BUDGET["max_restarts"]
    try:
        cap = int(b.get("max_restarts", default))
    except (TypeError, ValueError):
        cap = default
    try:
        used = int(b.get("used_restarts", 0) or 0)
    except (TypeError, ValueError):
        used = 0
    return max(0, used), max(0, cap)


def _reset_restarts():
    def fn(doc):
        if not doc:
            return 0
        doc.setdefault("budget", {})["used_restarts"] = 0
        return 0
    return plan.update_plan(fn)


def _bump_restarts():
    """锁内 +1，返回 (used, cap)；无账本返回 None。"""
    def fn(doc):
        if not doc:
            return None
        b = doc.setdefault("budget", {})
        b["used_restarts"] = int(b.get("used_restarts", 0) or 0) + 1
        default = plan.DEFAULT_BUDGET["max_restarts"]
        try:
            cap = int(b.get("max_restarts", default))
        except (TypeError, ValueError):
            cap = default
        return b["used_restarts"], max(0, cap)
    return plan.update_plan(fn)


def _fingerprint(doc):
    """进展指纹：只看任务状态（租约/时间戳不算进展）。"""
    return json.dumps({t["id"]: t.get("status") for t in doc.get("tasks", [])},
                      sort_keys=True)


# --------------------------------------------------------------------------- #
# 计划与链锁判据                                                               #
# --------------------------------------------------------------------------- #

def _exit_marker():
    try:
        with open(os.path.join(st.relay_dir(), "PLAN.md"), encoding="utf-8") as f:
            return "<!-- RELAY:EXIT -->" in f.read()
    except OSError:
        return False


def _state_done():
    try:
        return st.load_state().get("status") == "done"
    except (OSError, ValueError):
        return False


def plan_status():
    """返回 (doc, kind)：kind ∈ noplan|notasks|done|active。"""
    doc = plan.load_plan()
    if not doc:
        return None, "noplan"
    tasks = [t for t in doc.get("tasks") or [] if isinstance(t, dict)]
    if not tasks:
        return doc, "notasks"
    if all(t.get("status") == "done" for t in tasks):
        return doc, "done"
    if _exit_marker() or _state_done():
        return doc, "done"
    return doc, "active"


def chain_busy():
    """chain.lock 是否被占用（runner 活着）。拿不到 flock 即忙。"""
    path = os.path.join(st.relay_dir(), "chain.lock")
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        f = open(path, "a+", encoding="utf-8")
    except OSError:
        return False
    try:
        import fcntl
    except ImportError:
        f.close()
        return False
    try:
        fcntl.flock(f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        f.close()
        return True
    try:
        fcntl.flock(f.fileno(), fcntl.LOCK_UN)
    finally:
        f.close()
    return False


class _CheckLock:
    """watchdog 检查防重叠（cron 可能重入；systemd oneshot 自身不重叠）。"""

    def __init__(self):
        self.f = None

    def acquire(self):
        path = os.path.join(st.relay_dir(), "watchdog.lock")
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            self.f = open(path, "a+", encoding="utf-8")
        except OSError:
            return True  # 锁文件都建不了时不阻断判定
        try:
            import fcntl
        except ImportError:
            return True
        try:
            fcntl.flock(self.f.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.f.close()
            self.f = None
            return False
        return True

    def release(self):
        if self.f is None:
            return
        try:
            import fcntl
            fcntl.flock(self.f.fileno(), fcntl.LOCK_UN)
        except (ImportError, OSError):
            pass
        try:
            self.f.close()
        except OSError:
            pass
        self.f = None


# --------------------------------------------------------------------------- #
# 动作：拉起链条 / ALERT                                                       #
# --------------------------------------------------------------------------- #

def _spawn_chain(args):
    """nohup 等价：脱离 watchdog 进程组拉起一条独立 runner 链，日志进 watchdog.log。

    注意：调用前必须已释放 chain.lock 的探测句柄——runner 会自己 flock 同一文件，
    父进程还持锁会导致子进程判「已有链在跑」直接退出。
    """
    relay_py = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                            "relay.py")
    log_path = os.path.join(st.relay_dir(), WATCHDOG_LOG)
    os.makedirs(os.path.dirname(log_path), exist_ok=True)
    with open(log_path, "a", encoding="utf-8") as logf:
        logf.write(f"\n--- {st.now_iso()} 拉起链条：{sys.executable} {relay_py} "
                   f"{' '.join(args)}（cwd={st.project_root()}）\n")
        logf.flush()
        proc = subprocess.Popen(
            [sys.executable, relay_py] + list(args),
            cwd=st.project_root(), stdin=subprocess.DEVNULL,
            stdout=logf, stderr=subprocess.STDOUT, start_new_session=True)
    return proc.pid


def _write_alert(doc, used, cap, age):
    """无人介入信号：文件存在即告警；看板/板子会高亮显示。"""
    tasks = doc.get("tasks") or []
    done = sum(1 for t in tasks if t.get("status") == "done")
    age_txt = "缺失" if age is None else f"{age}s 前"
    text = f"""# ALERT：无人值守链连续重启仍无进展

- 时间：{st.now_iso()}
- 项目：{st.project_root()}
- 心跳：{age_txt}（阈值见 `.relay/config.json` 的 `watchdog.heartbeat_stale_secs`）
- 重启：已连续重启 {used} 次，已达 `budget.max_restarts={cap}` 上限
- 进度：{done}/{len(tasks)} done · 阶段 {doc.get('stage') or '-'}
- 日志：`.relay/{WATCHDOG_LOG}`、`.relay/runs.jsonl`、最新交接 `.relay/journal/`

处置步骤：
1. 看 `.relay/{WATCHDOG_LOG}` 尾部与 `.relay/runs.jsonl`，定位链条死因
   （模型/网络/权限/预算耗尽/任务全 blocked 等）。
2. 修复后清账并重置计数：
   `python3 core/relay.py watchdog reset`（会删本文件与 `budget.used_restarts`）。
3. 手动或有闲时重新拉起：`python3 core/relay.py run --max 8`
   （watchdog 下一次检查也会拉起，重置后额度恢复）。

权限提示：ZCode 无项目级权限配置文件，无人值守会话默认 yolo；
若宿主要求逐工具确认，链会停在授权上——用 CLI `--mode` 或会话内 `/mode` 调整。
"""
    try:
        st.atomic_write(_alert_path(), text)
    except OSError:
        pass


# --------------------------------------------------------------------------- #
# check：单次判定                                                              #
# --------------------------------------------------------------------------- #

def _result(action, message):
    return {"action": action, "message": message}


def check_once(dry_run=False, spawn=None, now_wall=None, now_uptime=None):
    """单次判定（纯确定性信号）。返回 {"action", "message"}。

    action ∈ overlap|noplan|notasks|done|slept|busy|idle|restart|alert|dry-run。
    ``spawn``/``now_wall``/``now_uptime`` 供测试注入，生产走缺省。
    """
    now_wall = time.time() if now_wall is None else now_wall
    doc, kind = plan_status()
    if kind == "noplan":
        return _result("noplan", "无任务账本（plan.json），watchdog 不动作")
    if kind == "notasks":
        return _result("notasks", "任务账本为空，watchdog 不动作")
    if kind == "done":
        return _result("done", "计划已完成（全 done 或已写 RELAY:EXIT），watchdog 不动作")

    lock = _CheckLock()
    if not lock.acquire():
        return _result("overlap", "上一次 watchdog 检查尚未结束，本次跳过")
    try:
        cfg = _cfg()
        tolerance = _sleep_skip_secs(cfg)
        wd_state = _load_wd_state()
        uptime = _read_uptime() if now_uptime is None else now_uptime

        prev_uptime, prev_wall = wd_state.get("last_uptime"), wd_state.get("last_wall")
        slept = _slept(prev_uptime, prev_wall, uptime, now_wall, tolerance)
        slept_delta = 0.0
        if slept:
            slept_delta = (now_wall - prev_wall) - (uptime - prev_uptime)
        if not dry_run:
            wd_state["last_uptime"] = uptime
            wd_state["last_wall"] = now_wall
            wd_state["last_check"] = st.now_iso()
            wd_state["checks"] = int(wd_state.get("checks", 0) or 0) + 1
            wd_state.setdefault("progress_fp", _fingerprint(doc))
        if slept:
            wd_state["last_action"] = "slept"
            if not dry_run:
                _save_wd_state(wd_state)
                _log(f"休眠免疫：墙钟增量比 uptime 多 {slept_delta:.0f}s"
                     "——本轮跳过判定")
            return _result("slept", "系统休眠过（uptime 增量 < 墙钟增量），本轮跳过判定")

        busy = chain_busy()
        age = heartbeat_age(now_wall)
        stale = _heartbeat_stale_secs(cfg)
        age_txt = "缺失" if age is None else f"{age}s"
        if busy:
            wd_state["last_action"] = "busy"
            if not dry_run:
                _save_wd_state(wd_state)
            return _result("busy", f"链条在运行（chain.lock 被占，心跳 {age_txt}），不动作")
        if age is not None and age < stale:
            wd_state["last_action"] = "idle"
            if not dry_run:
                _save_wd_state(wd_state)
            return _result("idle", f"心跳新鲜（{age_txt} < {stale:g}s），不动作")

        # —— 链条不在跑且心跳超龄：进入重启决策 —— #
        fp = _fingerprint(doc)
        used, cap = _limits(doc)
        prev_fp = wd_state.get("progress_fp")
        progressed = prev_fp is not None and fp != prev_fp
        if progressed and used:
            old_used = used
            used = _reset_restarts()
            _log(f"检测到计划有进展（任务状态变化），重启计数清零"
                 f"（{old_used} → {used}）")
        if not dry_run:
            wd_state["progress_fp"] = fp

        if used >= cap:
            wd_state["last_action"] = "alert"
            if not dry_run:
                _save_wd_state(wd_state)
                if os.path.exists(_alert_path()):
                    _log(f"心跳仍超龄（{age_txt}）且重启额度已用尽（{used}/{cap}），"
                         "ALERT.md 已存在，等待人工处置")
                else:
                    _write_alert(doc, used, cap, age)
                    _log(f"心跳超龄（{age_txt}）且连续重启 {used} 次 > max_restarts={cap}"
                         "——已写 ALERT.md 并停手")
                board.refresh()
            return _result("alert",
                           f"心跳超龄（{age_txt}）且重启额度用尽（{used}/{cap}）"
                           "——已写 ALERT.md，停手等人工处置")

        args = _launch_args(cfg)
        if dry_run:
            return _result("dry-run",
                           f"心跳超龄（{age_txt}）→ 将拉起链条（{used + 1}/{cap}）："
                           f"relay.py {' '.join(args)}")

        def _do_spawn(cmd):
            got = _bump_restarts()
            used2, cap2 = got if got else (used + 1, cap)
            wd_state["last_action"] = "restart"
            _save_wd_state(wd_state)
            try:
                pid = (spawn or _spawn_chain)(cmd)
            except OSError as e:
                _log(f"拉起链条失败：{e}（已计第 {used2}/{cap2} 次重启）")
                return _result("error", f"拉起链条失败：{e}"
                                        f"（已计第 {used2}/{cap2} 次重启，下次检查重试）")
            _log(f"心跳超龄（{age_txt}）且链未运行 → 已拉起链条"
                 f"（第 {used2}/{cap2} 次重启，pid={pid}）：relay.py {' '.join(cmd)}")
            return _result("restart",
                           f"心跳超龄（{age_txt}）→ 已拉起链条"
                           f"（第 {used2}/{cap2} 次重启，pid={pid}）")

        res = _do_spawn(args)
        board.refresh()
        return res
    finally:
        lock.release()


def cmd_check(argv, ctx=None):
    dry = "--dry-run" in argv
    res = check_once(dry_run=dry)
    prefix = "[watchdog]（dry-run）" if dry else "[watchdog]"
    print(f"{prefix} {res['message']}")
    return 0


# --------------------------------------------------------------------------- #
# 安装：systemd user timer / crontab 退化                                      #
# --------------------------------------------------------------------------- #

def _systemd_dir():
    override = os.environ.get("SESSION_RELAY_SYSTEMD_DIR")
    if override:
        return override
    base = os.environ.get("XDG_CONFIG_HOME") or os.path.join(
        os.path.expanduser("~"), ".config")
    return os.path.join(base, "systemd", "user")


def _unit_base():
    root = os.path.abspath(st.project_root())
    slug = re.sub(r"[^A-Za-z0-9_.-]+", "-",
                  os.path.basename(root)).strip("-")[:24] or "project"
    digest = hashlib.sha1(root.encode("utf-8")).hexdigest()[:8]
    return f"session-relay-watchdog-{slug}-{digest}"


def _relay_py():
    return os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                        "relay.py")


def _sd_quote(value):
    """systemd 单元里的路径/参数引用：% 转义，含空白/引号时加双引号。"""
    v = str(value).replace("%", "%%")
    if any(c in v for c in " \t\"'\\"):
        v = '"' + v.replace("\\", "\\\\").replace('"', '\\"') + '"'
    return v


def _duration(secs):
    secs = int(secs)
    if secs >= 60 and secs % 60 == 0:
        return f"{secs // 60}min"
    return f"{secs}s"


def _service_path(cfg):
    """unit 的 PATH：显式覆写 > 自动探测 node 目录 + 标准路径。

    systemd user manager 的 PATH 通常不含 nvm/volta 等用户态 node 目录；而
    runner 的 zcode 预设要调 ``node zcode.cjs``。install 时在能解析 node 的
    shell 里跑即可自动带进去；解析不到时用 ``watchdog.service_path`` 显式指定。
    """
    override = cfg.get("service_path")
    if isinstance(override, str) and override.strip():
        return override.strip()
    parts = []
    node = shutil.which("node")
    if node:
        parts.append(os.path.dirname(node))
    for d in ("/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"):
        if d not in parts:
            parts.append(d)
    return os.pathsep.join(parts)


def _unit_files():
    """(service_path, service_text, timer_path, timer_text)。"""
    cfg = _cfg()
    interval = _number(cfg.get("check_interval_secs"), CHECK_INTERVAL_DEFAULT, 1)
    root = os.path.abspath(st.project_root())
    py, relay = _sd_quote(sys.executable), _sd_quote(_relay_py())
    base = _unit_base()
    service = f"""# 由 relay.py watchdog install 生成（项目：{root}）
[Unit]
Description=session-relay watchdog（{root}）
After=default.target

[Service]
Type=oneshot
WorkingDirectory={_sd_quote(root)}
Environment={_sd_quote('ZCODE_PROJECT_DIR=' + root)}
Environment={_sd_quote('PATH=' + _service_path(cfg))}
ExecStart={py} {relay} watchdog check
"""
    timer = f"""# 由 relay.py watchdog install 生成（项目：{root}）
[Unit]
Description=session-relay watchdog timer（{root}）

[Timer]
OnBootSec=2min
OnUnitActiveSec={_duration(interval)}
AccuracySec=30s

[Install]
WantedBy=timers.target
"""
    d = _systemd_dir()
    return (os.path.join(d, base + ".service"), service,
            os.path.join(d, base + ".timer"), timer)


def _systemd_available():
    return bool(shutil.which("systemctl"))


def _cron_minutes():
    """crontab 分钟步长：缺省 5；配置周期换算后夹在 1..59。"""
    secs = _number(_cfg().get("check_interval_secs"), CHECK_INTERVAL_DEFAULT, 1)
    return max(1, min(59, int(secs // 60) or 1))


def _cron_line():
    root = os.path.abspath(st.project_root())
    return (f"*/{_cron_minutes()} * * * * cd {shlex.quote(root)} && "
            f"{shlex.quote(sys.executable)} {shlex.quote(_relay_py())} "
            f"watchdog check >> .relay/{WATCHDOG_LOG} 2>&1")


def _linger_hint():
    user = os.environ.get("USER") or getpass.getuser()
    try:
        r = subprocess.run(["loginctl", "show-user", user, "-p", "Linger"],
                           capture_output=True, text=True, timeout=5)
        if r.returncode == 0 and "Linger=yes" in r.stdout:
            return f"linger 已启用（{user}）：关机后定时器仍可运行。"
    except (OSError, subprocess.SubprocessError):
        pass
    return (f"提示：要让定时器在无人登录时也运行，执行一次："
            f"loginctl enable-linger {user}")


def _systemctl(*args):
    return subprocess.run(["systemctl", "--user", *args],
                          capture_output=True, text=True)


def cmd_install(argv, ctx=None):
    dry = "--dry-run" in argv
    service_path, service_text, timer_path, timer_text = _unit_files()
    if dry:
        print(f"""watchdog 安装（dry-run，不写盘不启服务）：
--- {service_path}
{service_text}
--- {timer_path}
{timer_text}
启用：systemctl --user daemon-reload && systemctl --user enable --now {os.path.basename(timer_path)}
{_linger_hint()}""")
        return 0

    if not _systemd_available():
        print(f"""未找到 systemctl：本机无法安装 systemd user timer。
退化为 crontab（手动添加一行，或容器/WSL1 用宿主调度）：
  {_cron_line()}
提示：crontab 周期固定为 5 分钟时无需 systemd；日志走 .relay/{WATCHDOG_LOG}。""")
        return 1

    os.makedirs(os.path.dirname(timer_path), exist_ok=True)
    st.atomic_write(service_path, service_text)
    st.atomic_write(timer_path, timer_text)
    reload_r = _systemctl("daemon-reload")
    enable_r = _systemctl("enable", "--now", os.path.basename(timer_path))
    if reload_r.returncode != 0 or enable_r.returncode != 0:
        err = (enable_r.stderr or reload_r.stderr or "").strip()
        print(f"""systemd user timer 安装失败：{err or '未知错误'}
已写入单元文件：
  {service_path}
  {timer_path}
可手动启用：systemctl --user daemon-reload && systemctl --user enable --now {os.path.basename(timer_path)}
无 systemd 时退化为 crontab：
  {_cron_line()}""")
        return 1
    print(f"""watchdog 已安装并启用：
  单元：{os.path.basename(service_path)} / {os.path.basename(timer_path)}
  周期：{_duration(_number(_cfg().get('check_interval_secs'), CHECK_INTERVAL_DEFAULT, 1))}
  日志：.relay/{WATCHDOG_LOG}
{_linger_hint()}""")
    return 0


def cmd_uninstall(argv, ctx=None):
    service_path, _, timer_path, _ = _unit_files()
    stopped = False
    if _systemd_available():
        r = _systemctl("disable", "--now", os.path.basename(timer_path))
        stopped = r.returncode == 0
        if stopped:
            _systemctl("daemon-reload")
    removed = []
    for path in (timer_path, service_path):
        try:
            os.unlink(path)
            removed.append(path)
        except OSError:
            pass
    print(f"""watchdog 已卸载{f'（timer 已停用）' if stopped else ''}。
移除文件：{', '.join(removed) if removed else '（无，可能本就未安装）'}
若曾退化用 crontab，请手动删除对应行（crontab -e）：
  {_cron_line()}""")
    return 0


def cmd_status(argv, ctx=None):
    doc, kind = plan_status()
    used, cap = _limits(doc) if doc else (0, 0)
    age = heartbeat_age()
    age_txt = "缺失" if age is None else f"{age}s 前"
    wd_state = _load_wd_state()
    service_path, _, timer_path, _ = _unit_files()
    timer_state = "已安装" if os.path.exists(timer_path) else "未安装"
    alert = "存在（需人工处置）" if os.path.exists(_alert_path()) else "无"
    kind_txt = {"noplan": "无任务账本", "notasks": "账本为空",
                "done": "已完成", "active": "进行中"}.get(kind, kind)
    print(f"""watchdog 状态：
- 计划：{kind_txt}（重启计数 {used}/{cap}）
- 链锁：{'被占用（链条在跑）' if chain_busy() else '空闲'}
- 心跳：{age_txt}（阈值 {_heartbeat_stale_secs(_cfg()):g}s）
- 上次检查：{wd_state.get('last_check') or '-'}（动作 {wd_state.get('last_action') or '-'}，共 {wd_state.get('checks', 0)} 次）
- ALERT：{alert}
- 定时器：{timer_state}  {timer_path}
- 日志：.relay/{WATCHDOG_LOG}""")
    return 0


def cmd_reset(argv, ctx=None):
    """人工修复后清 ALERT 与重启计数（并丢弃 watchdog 采样，重新开始判活）。"""
    removed = []
    for name in ("ALERT.md", WATCHDOG_STATE):
        path = os.path.join(st.relay_dir(), name)
        try:
            os.unlink(path)
            removed.append(name)
        except OSError:
            pass
    used = _reset_restarts()
    _log("人工 reset：已清 ALERT/重启计数/watchdog 采样")
    print(f"watchdog 已重置：删除 {', '.join(removed) or '（无文件）'}，"
          f"budget.used_restarts={used}。下一次检查将重新判活。")
    board.refresh()
    return 0


CMD_DISPATCH = {
    "check": cmd_check,
    "install": cmd_install,
    "uninstall": cmd_uninstall,
    "status": cmd_status,
    "reset": cmd_reset,
}


def cmd_watchdog(argv, ctx=None):
    if not argv or argv[0] in ("-h", "--help", "help"):
        print(USAGE)
        return 0
    sub = argv[0]
    if sub not in CMD_DISPATCH:
        sys.exit(USAGE)
    return CMD_DISPATCH[sub](argv[1:], ctx)
