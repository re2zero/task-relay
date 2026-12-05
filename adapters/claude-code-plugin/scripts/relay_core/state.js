// state —— .relay/state.json 会话账本：路径、原子写、跨进程锁、会话登记。
//
// 锁语义对齐 Python 版的 fcntl.flock：
// - 阻塞等待直到拿到（无超时）；
// - 持锁者进程死亡 = 锁自动可夺（O_EXCL + pid 存活检测 + boot_id 防跨重启
//   pid 复用误判，等价 flock 的 fd 随进程消亡）；
// - Node 无 flock syscall，跨进程用 O_EXCL 锁文件实现；进程内按锁路径
//   串行（单线程无并行持锁，只防异步交错）。
import fs from "node:fs";
import path from "node:path";
import { pyJsonIndented } from "./pyjson.js";
export const RELAY_DIRNAME = ".relay";
export function nowIso() {
    // 对齐 python datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")
    const d = new Date();
    const off = -d.getTimezoneOffset();
    const sign = off >= 0 ? "+" : "-";
    const p = (n) => String(n).padStart(2, "0");
    const oh = p(Math.floor(Math.abs(off) / 60));
    const om = p(Math.abs(off) % 60);
    return (`${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` +
        `T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` +
        `${sign}${oh}:${om}`);
}
export function projectRoot() {
    return (process.env.ZCODE_PROJECT_DIR ||
        process.env.CLAUDE_PROJECT_DIR ||
        process.env.RELAY_PROJECT_DIR ||
        process.env.PROJECT_DIR ||
        process.cwd());
}
export function relayDir() {
    return path.join(projectRoot(), RELAY_DIRNAME);
}
export function statePath() {
    return path.join(relayDir(), "state.json");
}
export function tailOfFile(pathname, maxChars) {
    // 尾部读：只增不减的日志/runs 全文读会随时长线性变贵（0.13 看板降载的共用件）。
    // 多读 maxChars 的字节量再取尾，容忍 UTF-8 多字节字符在首端被截半个。
    try {
        const size = fs.statSync(pathname).size;
        const want = Math.max(maxChars * 2 + 4, 1024);
        const start = Math.max(0, size - want);
        const text = fs.readFileSync(pathname).subarray(start).toString("utf-8");
        return text.length > maxChars ? text.slice(-maxChars) : text;
    }
    catch {
        return "";
    }
}
export function loadState() {
    return JSON.parse(fs.readFileSync(statePath(), "utf-8"));
}
export function atomicWrite(pathname, text) {
    // 唯一临时文件 + rename：并发写者不再共用 .tmp 互相搬走对方的文件
    fs.mkdirSync(path.dirname(pathname), { recursive: true });
    const tmp = `${pathname}.${process.pid}.tmp`;
    try {
        fs.writeFileSync(tmp, text, "utf-8");
        fs.renameSync(tmp, pathname);
    }
    catch (err) {
        try {
            fs.unlinkSync(tmp);
        }
        catch {
            /* 原 tmp 不存在 */
        }
        throw err;
    }
}
export function saveState(state) {
    // 原子写，配合 withStateLock 的互斥，并发钩子下不会留下半截 JSON
    state.updated = nowIso();
    atomicWrite(statePath(), pyJsonIndented(state) + "\n");
}
// --------------------------------------------------------------------------- #
// 跨进程锁                                                                     #
// --------------------------------------------------------------------------- #
let cachedBootId;
function bootId() {
    if (cachedBootId !== undefined)
        return cachedBootId;
    try {
        cachedBootId = fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim() || null;
    }
    catch {
        cachedBootId = null;
    }
    return cachedBootId;
}
function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
function ownerAlive(lockPath) {
    let owner;
    try {
        owner = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
    }
    catch {
        // 空锁/坏锁 = 持有者没来得及写内容（写前被杀，如超时杀进程组）或文件损坏
        // ——无 pid 可验即判死可夺。O_EXCL 下夺锁无双持：真持有者若活着，内容必非空。
        // （判活会在残锁上永久死锁——dtk-gpui 空锁实弹踩中）
        return false;
    }
    const pid = owner.pid;
    if (typeof pid !== "number")
        return false; // 无 pid 同理判死
    if (pid === process.pid)
        return true;
    const boot = bootId();
    if (boot && owner.boot && owner.boot !== boot)
        return false; // 上次开机的残锁
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (err) {
        return err?.code !== "ESRCH"; // ESRCH=进程不存在 → 判死可夺；EPERM 等保守视为活着
    }
}
const LOCK_WAIT_MS = 60_000; // 锁等待上限：账本操作毫秒级，超时必是残锁/异常，抛错优于永久卡死
async function acquireLock(lockPath) {
    const me = JSON.stringify({ pid: process.pid, boot: bootId(), acquired: nowIso() });
    const deadline = Date.now() + LOCK_WAIT_MS;
    for (;;) {
        let fd;
        try {
            fd = fs.openSync(lockPath, "wx"); // O_EXCL：拿到即持锁
            fs.writeSync(fd, me);
            fs.closeSync(fd);
            return;
        }
        catch (err) {
            if (err?.code !== "EEXIST")
                throw err;
            if (!ownerAlive(lockPath)) {
                try {
                    fs.unlinkSync(lockPath);
                }
                catch {
                    /* 被别人抢走了 */
                }
                continue;
            }
            if (Date.now() > deadline) {
                throw new Error(`锁等待超时（${lockPath}，${LOCK_WAIT_MS / 1000}s）：持锁进程 ${fs.readFileSync(lockPath, "utf-8").slice(0, 120)} 迟迟不释放——确认其已死可手动删除该锁文件`);
            }
            await sleep(20);
        }
    }
}
function releaseLock(lockPath) {
    // 只删自己写的锁：读内容核对 pid，防止误删他人的新锁
    try {
        const owner = JSON.parse(fs.readFileSync(lockPath, "utf-8"));
        if (owner.pid === process.pid)
            fs.unlinkSync(lockPath);
    }
    catch {
        /* 已被夺走/不存在 */
    }
}
const lockQueues = new Map();
export async function withFileLock(name, fn) {
    const lockPath = path.join(relayDir(), name);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const prev = lockQueues.get(lockPath) ?? Promise.resolve();
    let releaseGate = () => { };
    const gate = new Promise((r) => (releaseGate = r));
    lockQueues.set(lockPath, prev.then(() => gate));
    await prev;
    try {
        await acquireLock(lockPath);
        return await fn();
    }
    finally {
        releaseLock(lockPath);
        releaseGate();
    }
}
export function stateLock(fn) {
    return withFileLock("state.json.lock", fn);
}
export function planLock(fn) {
    return withFileLock("plan.json.lock", fn);
}
// 链锁（chain.lock）：非阻塞 try-acquire，持锁贯穿整条 runner 链。
// 等价 python fcntl.flock(LOCK_EX|LOCK_NB)：被占 → false（EXIT_CHAIN_BUSY）；
// 持锁者死亡 → 可夺（flock 崩溃自释语义）。
export function tryFileLock(name) {
    const lockPath = path.join(relayDir(), name);
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    try {
        const fd = fs.openSync(lockPath, "wx");
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, boot: bootId(), acquired: nowIso() }));
        fs.closeSync(fd);
        return true;
    }
    catch (err) {
        if (err?.code !== "EEXIST")
            throw err;
        if (!ownerAlive(lockPath)) {
            try {
                fs.unlinkSync(lockPath);
            }
            catch {
                /* 被别人抢了 */
            }
            return tryFileLockOnce(lockPath);
        }
        return false;
    }
}
function tryFileLockOnce(lockPath) {
    try {
        const fd = fs.openSync(lockPath, "wx");
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, boot: bootId(), acquired: nowIso() }));
        fs.closeSync(fd);
        return true;
    }
    catch {
        return false;
    }
}
export function releaseFileLock(name) {
    releaseLock(path.join(relayDir(), name));
}
export function lockAlive(name) {
    // watchdog 判据用：链锁是否被存活进程持有。
    // 锁文件不存在 = 无人持有（对齐 python flock：文件可建、锁立即可拿）。
    const lockPath = path.join(relayDir(), name);
    if (!fs.existsSync(lockPath))
        return false;
    return ownerAlive(lockPath);
}
export async function updateState(fn) {
    // 加锁执行 load → fn(state) → save，返回 fn 结果
    return stateLock(async () => {
        const state = loadState();
        const result = await fn(state);
        saveState(state);
        return result;
    });
}
// --------------------------------------------------------------------------- #
// 会话账本                                                                     #
// --------------------------------------------------------------------------- #
export function findSession(state, sid) {
    for (const s of state.sessions || []) {
        if (s.session_id === sid)
            return s;
    }
    return null;
}
export function registerSession(state, sid) {
    // 按 session_id 幂等登记会话；返回该会话条目
    if (!sid) {
        const active = (state.sessions || []).filter((s) => s.status === "active");
        if (active.length)
            return active[active.length - 1];
        sid = "adhoc";
    }
    const existing = findSession(state, sid);
    if (existing)
        return existing;
    const entry = {
        n: (state.sessions || []).length + 1,
        session_id: sid,
        started: nowIso(),
        ended: null,
        handoff: null,
        status: "active",
    };
    if (!state.sessions)
        state.sessions = [];
    state.sessions.push(entry);
    return entry;
}
export function lastDoneSession(state) {
    // 最近完成交接的会话：按 ended 取最新（多 lane 时列表顺序 ≠ 完成顺序）
    const done = (state.sessions || []).filter((s) => s.handoff);
    if (!done.length)
        return null;
    return done.reduce((a, b) => ((b.ended || "") > (a.ended || "") ? b : a));
}
export function sessionNo(state, sid) {
    const entry = sid ? findSession(state, sid) : null;
    if (entry)
        return entry.n;
    const active = (state.sessions || []).filter((s) => s.status === "active");
    if (active.length)
        return active[active.length - 1].n;
    return (state.sessions || []).length + 1;
}
export function currentSessionIdEnv() {
    return process.env.CLAUDE_SESSION_ID || process.env.ZCODE_SESSION_ID || null;
}
export function touchHeartbeat() {
    // L2 watchdog 的确定性信号：只 touch mtime，失败静默。
    // 钩子侧每事件都调（SessionStart/UserPromptSubmit/Stop），必须保持极轻：
    // 1 次 utime，不取锁、不读账本。文件不存在时补建一次。
    const pathname = path.join(relayDir(), "heartbeat");
    try {
        const now = new Date();
        fs.utimesSync(pathname, now, now);
        return true;
    }
    catch {
        /* fallthrough 补建 */
    }
    try {
        fs.closeSync(fs.openSync(pathname, "a"));
        const now = new Date();
        fs.utimesSync(pathname, now, now);
        return true;
    }
    catch {
        return false;
    }
}
