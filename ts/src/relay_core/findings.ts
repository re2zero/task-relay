// findings —— 证据层 findings.md（append-only 磁盘工作记忆）。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as st from "./state.js";

export const FINDINGS_HEADER = `# 发现与证据（append-only）

<!-- 磁盘工作记忆：每 2 次探索/检索、每解决一个错误，就追加一条，不要攒到会话末尾。
     一条一行，带证据：文件:行号 / 命令输出摘要 / 结论。本文件只追加不删改。
     写 HANDOFF 时从这里摘录关键项进「关键决策与死路」。
     命令：relay.js note "内容" -->

`;

export function findingsPath(): string {
  return path.join(st.relayDir(), "findings.md");
}

export function appendFinding(
  state: st.State,
  text: string,
  sessionNo?: number | null,
): string {
  const pathname = findingsPath();
  fs.mkdirSync(path.dirname(pathname), { recursive: true });
  if (!fs.existsSync(pathname)) {
    fs.writeFileSync(pathname, FINDINGS_HEADER, "utf-8");
  }
  const tag = state.current_milestone || "M?";
  const suffix = sessionNo ? `#${sessionNo}` : `#${(state.sessions || []).length}`;
  const line = `- ${st.nowIso().slice(0, 16).replace("T", " ")} [${tag}·${suffix}] ${text}\n`;
  fs.appendFileSync(pathname, line, "utf-8");
  return line;
}

export function findingsLines(): string[] {
  try {
    return fs
      .readFileSync(findingsPath(), "utf-8")
      .split("\n")
      .filter((line) => line.startsWith("- ") && !line.includes("<!--"))
      .map((line) => line.replace(/\n$/, ""));
  } catch {
    return [];
  }
}

export function countSessionFindings(state: st.State, sessionNo: number): number {
  const marker = `·#${sessionNo}]`;
  return findingsLines().filter((line) => line.includes(marker)).length;
}

export function findingBody(line: string): string {
  // 把 `- 时间 [M1·#3] 内容` 收敛成内容本身
  return line.includes("] ") ? line.split("] ").slice(1).join("] ") : line;
}

// os 未直接使用，保留给后续平台探测（与 python 版依赖形状一致）
export const _os = os;
