// state —— 路径解析、原子写、进程内/跨进程锁、会话账本、心跳。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as st from "../src/relay_core/state.js";
import { appendFinding, findingsLines, findingBody, countSessionFindings } from "../src/relay_core/findings.js";

beforeEach(() => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ts-test-"));
  // 镜像 ZCode 真实形态：ZCODE_ 与 CLAUDE_ 同值并存（缺失会导致解析落到别的变量）
  process.env.ZCODE_PROJECT_DIR = tmp;
  process.env.CLAUDE_PROJECT_DIR = tmp;
  process.env.RELAY_TEST_TMP = tmp;
  // 镜像 relay.py init：账本存在是 updateState 的前置
  fs.mkdirSync(path.join(tmp, ".relay"), { recursive: true });
  fs.writeFileSync(
    path.join(tmp, ".relay", "state.json"),
    '{\n  "status": "active",\n  "sessions": []\n}\n',
    "utf-8",
  );
});

function tmpDir(): string {
  return process.env.RELAY_TEST_TMP!;
}

function cleanupEnv(): void {
  delete process.env.ZCODE_PROJECT_DIR;
  delete process.env.CLAUDE_PROJECT_DIR;
}

test("now_iso 形状与 python astimezone(isoformat, seconds) 一致", () => {
  const s = st.nowIso();
  assert.match(s, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
});

test("project_root：环境变量优先于 cwd", () => {
  assert.equal(st.projectRoot(), tmpDir());
  cleanupEnv();
  process.env.RELAY_PROJECT_DIR = "/x/y";
  assert.equal(st.projectRoot(), "/x/y");
  delete process.env.RELAY_PROJECT_DIR;
  assert.equal(st.projectRoot(), process.cwd());
  cleanupEnv(); // 不污染后续测试
});

test("save/load roundtrip：state.json 为 python json.dumps(indent=2) 形", async () => {
  const state: st.State = { status: "active", strict_stop: true, sessions: [] };
  await st.updateState((s) => {
    Object.assign(s, state);
    st.registerSession(s, "sess_x");
  });
  const raw = fs.readFileSync(st.statePath(), "utf-8");
  assert.ok(raw.startsWith('{\n  "status": "active",'));
  assert.ok(raw.includes('"strict_stop": true'));
  assert.ok(raw.endsWith("\n"));
  const loaded = JSON.parse(raw);
  assert.equal(loaded.sessions[0].session_id, "sess_x");
  assert.ok(loaded.updated);
});

test("register_session 幂等 + 无 sid 时回落 active/adhoc", async () => {
  await st.updateState((s) => {
    s.sessions = [];
    const a = st.registerSession(s, "sess_a");
    const b = st.registerSession(s, "sess_a");
    assert.equal(a.n, b.n);
    const c = st.registerSession(s, null);
    assert.equal(c.session_id, "sess_a"); // 回落到 active
    s.sessions[0].status = "done";
    const d = st.registerSession(s, null);
    assert.equal(d.session_id, "adhoc");
    assert.equal(s.sessions.length, 2);
  });
});

test("last_done_session 按 ended 取最新（列表序≠完成序）", () => {
  const state = {
    sessions: [
      { n: 1, session_id: "a", ended: "2026-01-01T10:00:00+08:00", handoff: "H1", status: "done" },
      { n: 2, session_id: "b", ended: "2026-01-02T09:00:00+08:00", handoff: "H2", status: "done" },
      { n: 3, session_id: "c", ended: null, handoff: null, status: "active" },
    ],
  };
  assert.equal(st.lastDoneSession(state)!.session_id, "b");
});

test("session_no：指定 > active > 总数+1", () => {
  const state = {
    sessions: [
      { n: 1, session_id: "a", status: "done", ended: null, handoff: null },
      { n: 2, session_id: "b", status: "active", ended: null, handoff: null },
    ],
  };
  assert.equal(st.sessionNo(state, "a"), 1);
  assert.equal(st.sessionNo(state), 2);
  assert.equal(st.sessionNo(state, "zzz"), 2);
  assert.equal(st.sessionNo({ sessions: [] }), 1);
});

test("touch_heartbeat：创建 + 二次 utime 静默成功", () => {
  assert.equal(st.touchHeartbeat(), true);
  assert.ok(fs.existsSync(path.join(st.relayDir(), "heartbeat")));
  assert.equal(st.touchHeartbeat(), true);
});

test("进程内互斥：并发 updateState 无丢更新", async () => {
  await st.updateState((s) => {
    s.sessions = [];
    s.counter = 0;
  });
  await Promise.all(
    Array.from({ length: 8 }, () =>
      st.updateState((s) => {
        s.counter += 1;
      }),
    ),
  );
  assert.equal(st.loadState().counter, 8);
});

test("跨进程锁：持锁者死亡后可夺（flock 崩溃自释语义）", async () => {
  const lockPath = path.join(st.relayDir(), "state.json.lock");
  fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, boot: st_now_boot() }));
  // 999999 进程不存在（ESRCH）→ ownerAlive=false → 应能立即拿到锁
  const done = await st.updateState((s) => {
    s.ok = true;
    return s.ok;
  });
  assert.equal(done, true);
  assert.equal(st.loadState().ok, true);
  assert.ok(!fs.existsSync(lockPath)); // 用后即删
});

function st_now_boot(): string | null {
  try {
    return fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf-8").trim();
  } catch {
    return null;
  }
}

test("atomic_write 失败时清理 tmp", () => {
  const dir = path.join(tmpDir(), "sub");
  fs.mkdirSync(dir, { recursive: true });
  // 目录场景制造失败：目标路径是目录 → rename 失败 → tmp 被清理
  const target = path.join(dir, "x");
  fs.mkdirSync(target);
  assert.throws(() => st.atomicWrite(target, "y"));
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes(".tmp")).length, 0);
});

test("findings：追加/归一/计数", async () => {
  await st.updateState((s) => {
    s.current_milestone = "M1";
    s.sessions = [{ n: 3, session_id: "a", status: "active", ended: null, handoff: null }];
  });
  appendFinding(st.loadState(), "第一条发现", 3);
  appendFinding(st.loadState(), "第二条发现", 4);
  const lines = findingsLines();
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} \[M1·#3\] 第一条发现$/);
  assert.equal(findingBody(lines[0]), "第一条发现");
  assert.equal(countSessionFindings(st.loadState(), 3), 1);
  // 头部存在
  const raw = fs.readFileSync(path.join(st.relayDir(), "findings.md"), "utf-8");
  assert.ok(raw.startsWith("# 发现与证据（append-only）"));
});

test("空/坏锁可夺（写前被杀的残锁不死锁）", async () => {
  const lockPath = path.join(st.relayDir(), "state.json.lock");
  // 残锁形态一：空文件（持有者 write 前被杀）
  fs.writeFileSync(lockPath, "", "utf-8");
  assert.equal(await st.stateLock(() => 42), 42);
  assert.ok(!fs.existsSync(lockPath), "释放后锁文件应删除");
  // 残锁形态二：坏 JSON
  fs.writeFileSync(lockPath, "{{{", "utf-8");
  await st.stateLock(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
  assert.ok(!fs.existsSync(lockPath));
});
