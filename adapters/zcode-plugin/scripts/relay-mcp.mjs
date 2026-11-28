#!/usr/bin/env node
// -*- coding: utf-8 -*-
// relay-mcp —— session-relay 的 Node MCP 控制面（零依赖单文件，无构建步骤）。
//
// 定位（与 trellis 对齐后的取舍）：本服务器只是「结构化工具壳」——每个工具
// spawn 同目录下已验证的 relay.js（TS 内核），自己不做任何业务逻辑；
// 无头会话 / CLI 场景继续走 Bash 直调 relay.js，不受本文件影响。
//
// 为什么值得存在：
// - 会话内模型不再需要 `find ~/.zcode/... 定位 relay.js` 的脆弱 fallback；
// - ZCode 安装插件时会把 command "node" 改写为自家内置 runtime（实证
//   android-emulator：/opt/ZCode/zcode __zcode-plugin-host），无 nvm PATH 之虞；
// - 工具带 JSON Schema，模型调用不再拼 shell 字符串。
//
// 协议：MCP stdio（newline-delimited JSON-RPC 2.0），只实现 initialize /
// tools/list / tools/call / ping，够用即止。

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RELAY_JS = path.join(HERE, "relay.js");
const SERVER_INFO = { name: "relay", version: "0.11.0" };
const PROTOCOL_VERSION = "2024-11-05";

// --------------------------------------------------------------------------- #
// node 解析：本 MCP 由宿主的 node runtime 拉起（ZCode 会把插件 mcpServers 的
// command:"node" 改写为内置 runtime），process.execPath 即可用 node——
// 不走 PATH，GUI 启动的 nvm 风险随之消除。
// --------------------------------------------------------------------------- #
function resolveNode() {
  return process.execPath;
}

// --------------------------------------------------------------------------- #
// 工具表：name → { description, inputSchema, run(args, ctx) }                  #
// run 返回 { text, timeoutMs?, isError? }；实现一律 shell 出 relay.js。        #
// --------------------------------------------------------------------------- #

const str = { type: "string" };

const TOOLS = {
  relay_status: {
    description:
      "会话接力：查看当前项目任务账本状态（计划名、里程碑、任务进度、无人值守链状态）。项目根须有 .relay/。",
    inputSchema: { type: "object", properties: { project_root: { ...str, description: "项目根（缺省为当前工作目录）" } } },
    tool: () => ["status"],
    timeoutMs: 15_000,
  },
  relay_next_task: {
    description:
      "会话接力：解析依赖，给出下一个可执行任务与领取指引（含认领命令）。开始新工作前先调它。",
    inputSchema: { type: "object", properties: { project_root: { ...str } } },
    tool: () => ["next-task"],
    timeoutMs: 15_000,
  },
  relay_task_add: {
    description:
      "会话接力：向任务账本添加任务。优先给可执行验收（测试/编译/lint）；会改同一批文件的任务用 depends 串成依赖链。",
    inputSchema: {
      type: "object",
      properties: {
        title: { ...str, description: "任务标题（祈使句，动词开头）" },
        verify: { ...str, description: "shell 验收命令，退出 0 = 完成" },
        depends: { type: "array", items: str, description: "前置任务 id 列表，如 [\"T1\",\"T3\"]" },
        deliver: { ...str, description: "交付路径（文件/目录）" },
        project_root: { ...str },
      },
      required: ["title"],
    },
    tool: (a) => {
      const argv = ["task", "add", a.title];
      if (a.verify) argv.push("--verify", a.verify);
      for (const d of a.depends ?? []) argv.push("--depends", d);
      if (a.deliver) argv.push("--deliver", a.deliver);
      return argv;
    },
    timeoutMs: 15_000,
  },
  relay_task_claim: {
    description:
      "会话接力：CAS 认领任务（租约防并发会话重复做）。被他人持有时会拒绝并报持有人；仅确认对方已死才传 force。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { ...str, description: "任务 id，如 T1" },
        force: { type: "boolean", description: "强制抢占（慎用）" },
        project_root: { ...str },
      },
      required: ["task_id"],
    },
    tool: (a) => ["task", "claim", a.task_id, ...(a.force ? ["--force"] : [])],
    timeoutMs: 15_000,
  },
  relay_task_verify: {
    description:
      "会话接力：执行任务的 shell 验收命令并回写状态（过→done，败→failed，自动重试≤2）。可能耗时（跑测试），请耐心等待。",
    inputSchema: {
      type: "object",
      properties: { task_id: { ...str, description: "任务 id，如 T1" }, project_root: { ...str } },
      required: ["task_id"],
    },
    tool: (a) => ["task", "verify", a.task_id],
    timeoutMs: 600_000,
  },
  relay_task_set: {
    description:
      "会话接力：改任务状态。state=done 需先有验收证据（手动验收）；blocked 必须给原因；todo 退回待办。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { ...str, description: "任务 id，如 T1" },
        state: { type: "string", enum: ["done", "blocked", "todo"], description: "目标状态" },
        reason: { ...str, description: "blocked 时的原因（必填）" },
        project_root: { ...str },
      },
      required: ["task_id", "state"],
    },
    tool: (a) => {
      if (a.state === "blocked" && !a.reason) {
        return { error: "task blocked 必须给 reason——把受阻说清楚，执行器才不会误选它。" };
      }
      return ["task", a.state, a.task_id, ...(a.reason ? [a.reason] : [])];
    },
    timeoutMs: 15_000,
  },
  relay_note: {
    description:
      "会话接力：向 findings.md 追加一条发现/错误/结论（append-only 证据层）。每完成 2 次探索就落一条，别攒到会话末尾。",
    inputSchema: {
      type: "object",
      properties: { text: { ...str, description: "发现内容（带证据：命令输出摘要/文件路径/commit 号）" }, project_root: { ...str } },
      required: ["text"],
    },
    tool: (a) => ["note", a.text],
    timeoutMs: 15_000,
  },
  relay_handoff: {
    description:
      "会话接力：登记本会话交接文档（缺省取 journal/ 最新一篇 HANDOFF）。登记前必须先写好 HANDOFF-NNN.md 并用 git status/diff 验证过内容。输出含【自动接力】时按其指引续链。",
    inputSchema: {
      type: "object",
      properties: { path: { ...str, description: "交接文档路径（缺省最新一篇）" }, project_root: { ...str } },
    },
    tool: (a) => ["handoff", ...(a.path ? [a.path] : [])],
    timeoutMs: 30_000,
  },
  relay_digest: {
    description: "会话接力：打印轻量计划锚点（里程碑/未完成任务/最近发现）。",
    inputSchema: { type: "object", properties: { project_root: { ...str } } },
    tool: () => ["digest"],
    timeoutMs: 15_000,
  },
};

// --------------------------------------------------------------------------- #
// relay.js 执行                                                                #
// --------------------------------------------------------------------------- #

const MAX_TEXT = 50_000;

function runRelay(argv, cwd, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(resolveNode(), [RELAY_JS, "--profile", "zcode", ...argv], {
        cwd,
        // 钉死项目根：relay.js 的 project_root() 环境变量优先于 cwd，
        // 继承到的 ZCODE_PROJECT_DIR 可能指向别的项目（宿主多开场景）。
        env: { ...process.env, ZCODE_PROJECT_DIR: cwd },
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ isError: true, text: `spawn 失败：${err.message}` });
      return;
    }
    let out = "";
    let err = "";
    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ isError: true, text: `无法启动 relay.js（${e.message}）——插件缓存损坏？重装插件可修复。` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (killed) {
        resolve({ isError: true, text: `relay.js ${argv.join(" ")} 超时被杀（>${timeoutMs / 1000}s）。验收命令若真需这么久，请在 Bash 里前台跑并手动 task done 附证据。` });
        return;
      }
      let text = (out || err || "").trim();
      if (text.length > MAX_TEXT) text = text.slice(0, MAX_TEXT) + "\n…（输出过长已截断）";
      resolve({
        isError: code !== 0 && !out,
        text: text || `（relay.js 退出码 ${code}，无输出）`,
      });
    });
  });
}

async function callTool(name, args) {
  const tool = TOOLS[name];
  if (!tool) return { isError: true, text: `未知工具：${name}` };
  const payload = tool.tool(args ?? {});
  if (payload && payload.error) return { isError: true, text: payload.error };
  const cwd = (args && args.project_root) || process.cwd();
  if (!existsSync(path.join(cwd, ".relay"))) {
    return {
      isError: true,
      text: `${cwd} 下没有 .relay/——先让模型在项目根运行 relay.js init（或 /relay init）建立接力，再用本工具。`,
    };
  }
  // 项目自报：工具被调即注册到看板（尽力而为，不影响工具结果）
  try {
    const board = await import("./relay_core/board.js");
    board.regUpsertProject(cwd, "auto");
  } catch { /* 注册失败看板少一项而已 */ }
  return runRelay(payload, cwd, tool.timeoutMs);
}

// --------------------------------------------------------------------------- #
// JSON-RPC stdio 主循环                                                        #
// --------------------------------------------------------------------------- #

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
}
function replyError(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n");
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return; // 非 JSON 行忽略（stdbuf 混入的日志等）
  }
  const { id, method, params } = msg;
  if (method === "initialize") {
    reply(id, {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    });
    return;
  }
  if (method === "ping") {
    reply(id, {});
    return;
  }
  if (method === "tools/list") {
    reply(id, {
      tools: Object.entries(TOOLS).map(([name, t]) => ({
        name,
        description: t.description,
        inputSchema: t.inputSchema,
      })),
    });
    return;
  }
  if (method === "tools/call") {
    callTool(params?.name, params?.arguments).then((r) =>
      reply(id, {
        content: [{ type: "text", text: r.text }],
        ...(r.isError ? { isError: true } : {}),
      }),
    );
    return;
  }
  if (id !== undefined && typeof id === "number") {
    replyError(id, -32601, `method 未实现：${method}`);
  }
  // 无 id 的 notification（initialized 等）静默
});

// Hub 常驻化：MCP 随宿主启动时确保看板守护在场（幂等，已存活则跳过）。
// 失败不影响 MCP 工具——看板是旁路服务。
try {
  const board = await import("./relay_core/board.js");
  await board.hubStart();
} catch (err) {
  process.stderr.write(`[relay-mcp] 看板守护未拉起（不影响工具）：${err?.message || err}\n`);
}

process.stderr.write(`[relay-mcp] 就绪：${Object.keys(TOOLS).length} 工具，内核 ${RELAY_JS}\n`);
