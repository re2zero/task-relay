// 测试公共工具：镜像 ZCode 环境的临时被接力项目。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function setupProject(stateExtra: Record<string, unknown> = {}): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "relay-ts2-"));
  process.env.ZCODE_PROJECT_DIR = tmp;
  process.env.CLAUDE_PROJECT_DIR = tmp;
  delete process.env.RELAY_HEADLESS;
  delete process.env.RELAY_NO_AUTO;
  delete process.env.RELAY_WRITE_GUARD;
  process.env.RELAY_NO_HUB = "1"; // 0.13：测试不拉起真看板守护（checkOnce 自愈逃生门）
  const relayDir = path.join(tmp, ".relay");
  fs.mkdirSync(relayDir, { recursive: true });
  const state: Record<string, unknown> = {
    status: "active",
    strict_stop: true,
    project: "测试计划",
    current_milestone: "M1",
    sessions: [],
    ...stateExtra,
  };
  fs.writeFileSync(
    path.join(relayDir, "state.json"),
    JSON.stringify(state, null, 2) + "\n",
    "utf-8",
  );
  return tmp;
}

export function writeRelayFile(rel: string, content: string): void {
  const p = path.join(process.env.ZCODE_PROJECT_DIR!, ".relay", rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, "utf-8");
}

export function readRelayFile(rel: string): string {
  return fs.readFileSync(path.join(process.env.ZCODE_PROJECT_DIR!, ".relay", rel), "utf-8");
}

export function cleanupEnv(): void {
  delete process.env.ZCODE_PROJECT_DIR;
  delete process.env.CLAUDE_PROJECT_DIR;
}
