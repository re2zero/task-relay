// guard —— deny 白名单判定、config 追加/豁免、性能预算（对齐 python test_guard）。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { decide, DENY_PREFIX } from "../src/relay_core/guard.js";
import { setupProject, cleanupEnv } from "./helpers.js";

const DEADLY = [
  "rm -rf /",
  "rm -fr /tmp/x",
  "rm -r -f /var/tmp/cache",
  "rm -rf ~/.cache",
  "rm -rf *",
  "sudo rm -rf /var/lib/foo",
  "sudo -u root rm -rf /tmp/x",
  "mkfs.ext4 /dev/sdb1",
  "sudo mkfs /dev/sdc",
  "dd if=/dev/zero of=/dev/sda",
  "git push --force origin main",
  "git push -f origin main",
  "git push origin -fu",
  "git reset --hard HEAD~1",
  "git clean -fd",
  "git clean -fdx",
  "echo hi > /dev/sda",
  "shutdown -h now",
  "sudo reboot",
];

const SAFE = [
  "ls -la",
  "git status --porcelain",
  "rm -rf .relay/work/T1/", // 任务 scratch 清理（相对路径）
  "rm -rf build/",
  "rm -f /tmp/one-file",
  "git push --force-with-lease origin main",
  "git reset --soft HEAD~1",
  "git clean -n",
  "echo shutdown",
  "grep -n mkfs README.md",
  "dd --version",
  "echo hi > /dev/stdout",
  "npm test",
];

function payload(command: string): Record<string, unknown> {
  return { tool_name: "Bash", tool_input: { command } };
}

test("deadly 命令全部拦截", () => {
  for (const cmd of DEADLY) {
    const decision = decide("Bash", payload(cmd));
    assert.ok(decision, `未拦截：${cmd}`);
    assert.ok(decision.startsWith(DENY_PREFIX), decision);
  }
});

test("safe 命令全部放行", () => {
  for (const cmd of SAFE) {
    assert.equal(decide("Bash", payload(cmd)), null, `误伤：${cmd}`);
  }
});

test("非 shell 工具不检查内容", () => {
  assert.equal(decide("Write", { tool_input: { command: "rm -rf /" } }), null);
  assert.equal(decide("Edit", { tool_input: { content: "git push --force" } }), null);
});

test("空与怪 payload", () => {
  assert.equal(decide("Bash", {}), null);
  assert.equal(decide("Bash", { tool_input: {} }), null);
  assert.equal(decide("", payload("rm -rf /")), null);
  assert.ok(decide("bash", "rm -rf /")!.startsWith("deny:"));
  assert.ok(
    decide("BASH", { raw: { tool_input: { command: "rm -rf /" } } })!.startsWith("deny:"),
  );
});

test("config：extra_rules 追加 + exempt 豁免", () => {
  setupProject();
  try {
    writeCfg({ guard: { extra_rules: [
      { id: "no-global-pip", pattern: "pip\\s+install\\s+--break-system-packages",
        reason: "禁止污染系统 Python" },
    ] } });
    assert.equal(
      decide("Bash", payload("pip install --break-system-packages requests")),
      "deny:禁止污染系统 Python",
    );
    assert.equal(decide("Bash", payload("pip install requests")), null);
    writeCfg({ guard: { extra_rules: [
      { id: "no-global-pip", pattern: "pip\\s+install\\s+--break-system-packages",
        reason: "禁止污染系统 Python" },
    ], exempt: ["pip install --break-system-packages"] } });
    assert.equal(decide("Bash", payload("pip install --break-system-packages requests")), null);
    // 内置禁区不受豁免影响
    writeCfg({ guard: { exempt: [] } });
    assert.ok(decide("Bash", payload("rm -rf /"))!.startsWith("deny:"));
  } finally {
    cleanupEnv();
  }
});

test("单次判定 < 50ms", () => {
  const command =
    ("echo hello && ls -la && git status --porcelain && cat README.md " +
     "&& npm test && git log --oneline -5").repeat(20);
  const pl = payload(command);
  const start = performance.now();
  for (let i = 0; i < 100; i++) {
    assert.equal(decide("Bash", pl), null);
  }
  const perCall = (performance.now() - start) / 100;
  assert.ok(perCall < 50, `单次判定 ${perCall.toFixed(2)}ms ≥ 50ms`);
});

beforeEach(() => {
  // guard 判定不依赖项目目录；config 用例在体内各自 setupProject
  delete process.env.ZCODE_PROJECT_DIR;
  delete process.env.CLAUDE_PROJECT_DIR;
});

function writeCfg(cfg: unknown): void {
  const p = path.join(process.env.ZCODE_PROJECT_DIR!, ".relay", "config.json");
  fs.writeFileSync(p, JSON.stringify(cfg, null, 1));
  const now = new Date();
  fs.utimesSync(p, now, now); // 确保 mtime 键变化
}
