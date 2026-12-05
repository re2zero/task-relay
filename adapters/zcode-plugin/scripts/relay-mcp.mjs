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
const SERVER_INFO = { name: "relay", version: "0.9.2" };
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
      "会话接力：解析依赖取下一任务。默认（headless）把任务转给无人值守链执行并返回确认——" +
      "**返回「已转无头链」时当前会话绝不要实施该任务**，看进度看 board.html；" +
      "小修要就地干才传 mode=\"local\"（返回领取指引，当前会话 claim 后实施）。" +
      "输出「计划未过门禁」时禁止开工：先走 relay_new 流程并由用户放行。",
    inputSchema: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["headless", "local"],
          description: "headless=转无头链（默认）；local=当前会话领取实施",
        },
        project_root: { ...str },
      },
    },
    tool: (a) => ["next-task", ...(a.mode ? ["--mode", a.mode] : [])],
    timeoutMs: 30_000,
  },
  relay_new: {
    description:
      "会话接力：建立变更包（proposal/design/tasks 三件套 + CONSTITUTION），阶段 clarify、双门 pending。" +
      "成体系需求（多任务/多里程碑/架构取舍/新功能面/目标含糊）必须先走它：把返回的澄清问题逐条与用户澄清、" +
      "答案写进 proposal.md，请用户批准后调 relay_approve(proposal)，再写 design + relay_task_add 建计划，" +
      "最后 relay_approve(plan) 放行实施（对齐 openspec 的 proposal→review→execute）。" +
      "仅一句话小修（≤3 任务、路径清晰）才直接 relay_task_add 快速建账。" +
      "项目须已 init（有 .relay/state.json）；已有进行中账本需先归档或用 force 重建。",
    inputSchema: {
      type: "object",
      properties: {
        goal: { ...str, description: "目标（一句话，尽量带验收口径）" },
        name: { ...str, description: "变更包名（字母/数字/._-；中文目标建议指定英文短名）" },
        force: { type: "boolean", description: "已有进行中账本时强制重建（先向用户确认弃用风险）" },
        project_root: { ...str },
      },
      required: ["goal"],
    },
    tool: (a) => ["new", a.goal, ...(a.name ? ["--name", a.name] : []), ...(a.force ? ["--force"] : [])],
    timeoutMs: 15_000,
  },
  relay_approve: {
    description:
      "会话接力：人工放行门禁。gate=proposal（门1：澄清完成→design）或 gate=plan（门2：计划+lint 过→execute 开始实施，" +
      "之后才能无人值守 run）。**仅当用户明确表示同意/批准后才能调用**——用户未确认就调用是违规；" +
      "无人值守会话内脚本会直接拒绝（门禁放行必须人工在场）。",
    inputSchema: {
      type: "object",
      properties: {
        gate: { type: "string", enum: ["proposal", "plan"], description: "放行哪道门" },
        project_root: { ...str },
      },
      required: ["gate"],
    },
    tool: (a) => ["approve", a.gate],
    timeoutMs: 15_000,
  },
  relay_task_add: {
    description:
      "会话接力：向任务账本添加任务（快速路径：仅一句话小修用，小修=≤3 任务、路径清晰）。" +
      "成体系需求先走 relay_new（澄清+双门）再建任务。优先给可执行验收（测试/编译/lint）；" +
      "会改同一批文件的任务用 depends 串成依赖链。",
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
      "会话接力：CAS 认领任务（租约防并发会话重复做）。被他人持有时会拒绝并报持有人；仅确认对方已死才传 force。" +
      "认领人默认记 mcp: 前缀（看板可区分 MCP 认领与无人值守 runner 认领），可用 claim_by 覆盖。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { ...str, description: "任务 id，如 T1" },
        claim_by: { ...str, description: "认领人标签（缺省 mcp）" },
        force: { type: "boolean", description: "强制抢占（慎用）" },
        project_root: { ...str },
      },
      required: ["task_id"],
    },
    tool: (a) => [
      "task", "claim", a.task_id,
      "--by", a.claim_by || "mcp",
      ...(a.force ? ["--force"] : []),
    ],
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
  relay_task_reset: {
    description:
      "会话接力：一条龙重开失败/受阻任务——回 todo 并清零 attempts/审计轮次/崩溃计数/租约/验收结果。" +
      "失败耗尽（attempts≥2）的任务 next-task 不再给出时，用它重置后再战；看板任务抽屉里也有同款按钮。",
    inputSchema: {
      type: "object",
      properties: {
        task_id: { ...str, description: "任务 id，如 T1" },
        project_root: { ...str },
      },
      required: ["task_id"],
    },
    tool: (a) => ["task", "reset", a.task_id],
    timeoutMs: 15_000,
  },
  relay_chain_reset: {
    description:
      "会话接力：链清障重启——预算熔断（used_rounds 满）/无进展熔断/watchdog ALERT 后 run 启动即退时，" +
      "一条命令清零预算与重启计数、删 ALERT/残锁/心跳，恢复可 run。链在跑时会被拒绝（先等停或处置）。",
    inputSchema: {
      type: "object",
      properties: { project_root: { ...str } },
    },
    tool: () => ["chain", "reset"],
    timeoutMs: 30_000,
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
      "会话接力：登记本会话交接文档（缺省取 journal/ 最新一篇 HANDOFF）。登记前必须先写好 HANDOFF-NNN.md 并用 git status/diff 验证过内容。" +
      "输出「接力链已拉起」即确认：告知用户本会话可关闭，不要重复拉链；输出【自动接力】指引（代码拉链失败回退）时才按指引手动拉链。",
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
  // 项目自报注册已下沉到 relay.js 命令出口（0.12.0）：所有工具 spawn 的 CLI 跑完
  // 都会自报（此处前置注册因「先注册后建账」的时序缺陷已删——首调必被
  // isRelayProject 静默拒收）。
  // 0.13 自愈：每次工具调用顺带幂等拉起看板守护（模块加载时的那次只在首个会话
  // 生效；守护中途死亡后，任意工具调用都能就地复活）。
  try {
    const board = await import("./relay_core/board.js");
    await board.hubStart();
  } catch {
    /* 拉起失败不阻断工具调用（CLI 面照常工作） */
  }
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
