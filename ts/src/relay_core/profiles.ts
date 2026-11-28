// profiles —— 适配层的宿主画像：normalize（入站归一）+ render（出站渲染）+ 能力表。
//
// Profile 是适配器与内核之间的唯一接口；每个宿主一份（adapters/<host>/ 下的
// profile_<host>.ts，适配器私有，不参与同步）。缺省 generic = claude/zcode
// 同形钩子，与 0.x 行为逐字节一致（黄金样本 tests/golden/ 锁定）。

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import * as capabilities from "./capabilities.js";
import { pyJson } from "./pyjson.js";
import type { CanonicalEvent, Payload, Response } from "./contract.js";

export const FALLBACK_HINT = "relay.js（见 session-relay 插件 scripts/）";

// 规范事件 → claude/zcode 形输出的 hookEventName
export const EVENT_DISPLAY: Record<string, string> = {
  "session-start": "SessionStart",
  "user-prompt": "UserPromptSubmit",
  compact: "PreCompact",
  stop: "Stop",
  "pre-tool": "PreToolUse",
  "post-tool": "PostToolUse",
  permission: "PermissionRequest",
};

type EnvLike = Record<string, string | undefined>;

export class Profile {
  static name = "generic";
  name = "generic";
  capabilities: capabilities.Caps;

  constructor(overrides?: capabilities.Caps | null) {
    this.capabilities = capabilities.merge(overrides);
  }

  // ---- 入站：宿主 stdin → 规范 payload -------------------------------- #
  normalize(event: CanonicalEvent, raw: Record<string, unknown>): Payload {
    return normalizeClaude(event, raw || {});
  }

  // ---- 出站：规范响应 → 宿主输出文本（null = 什么都不打印） ------------ #
  render(event: CanonicalEvent, response: Response | null): string | null {
    return renderClaude(event, response);
  }

  exitCode(_event: CanonicalEvent, _response: Response | null): number {
    return 0;
  }

  // ---- 宿主安装事实：脚本指路文案 ------------------------------------- #
  scriptHint(env: EnvLike = process.env): string {
    const direct = env.RELAY_CLI;
    if (direct) return `node ${direct}`;
    const root = env.ZCODE_PLUGIN_ROOT || env.CLAUDE_PLUGIN_ROOT;
    if (root) return `node ${path.join(root, "scripts", "relay.js")}`;
    return FALLBACK_HINT;
  }
}

function first(raw: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (raw[k]) return raw[k];
  }
  return null;
}

const S = (v: unknown, dflt = ""): string => (typeof v === "string" ? v : dflt);
const O = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};

export function normalizeClaude(event: CanonicalEvent, raw: Record<string, unknown>): Payload {
  // claude/zcode 系 stdin 字段形状（含 0.x 的多字段兼容）
  const env = process.env;
  return {
    event,
    raw,
    session_id:
      S(first(raw, ["session_id", "sessionId", "thread_id", "conversation_id", "id"])) ||
      env.CLAUDE_SESSION_ID ||
      env.ZCODE_SESSION_ID ||
      null,
    reason: S(raw.reason) || S(raw.source) || "startup",
    prompt: S(raw.prompt),
    tool_name: S(raw.tool_name) || S(raw.toolName),
    tool_input: O(raw.tool_input ?? raw.toolInput),
    permission_mode: S(raw.permission_mode) || S(raw.permissionMode),
    cwd: S(raw.cwd),
  };
}

export function renderClaude(event: CanonicalEvent, response: Response | null): string | null {
  // claude/zcode 形：注入走 hookSpecificOutput；拦截走 decision:block。
  // deny 走各事件官方的权限决定 schema（ZCode 4.0 严格 JSON，多键即校验失败）：
  // PreToolUse → permissionDecision:deny；PermissionRequest → decision.behavior:deny。
  // 键序与 0.x 的 out_json 一致；Stop 的静默是「零输出」，其余事件静默打 `{}`。
  if (response === null || response === undefined) return null;
  const action = response.action;
  if (action === "block") {
    return pyJson({ decision: "block", reason: response.reason ?? "" });
  }
  if (action === "deny") {
    const reason = response.reason ?? "";
    if (event === "permission") {
      return pyJson({
        hookSpecificOutput: {
          hookEventName: "PermissionRequest",
          decision: { behavior: "deny", message: reason },
        },
      });
    }
    return pyJson({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    });
  }
  if (action === "inject") {
    return pyJson({
      hookSpecificOutput: {
        hookEventName: EVENT_DISPLAY[event] || "Stop",
        additionalContext: response.text ?? "",
      },
    });
  }
  if (event === "stop" || event === "pre-tool" || event === "permission") return null;
  return "{}";
}

// --------------------------------------------------------------------------- #
// Profile 加载：--profile-file > --profile > RELAY_PROFILE 环境变量 > generic    #
// --------------------------------------------------------------------------- #

const REGISTRY = new Map<string, new (overrides?: capabilities.Caps | null) => Profile>();

export function registerProfile(name: string, ctor: new (o?: capabilities.Caps | null) => Profile): void {
  REGISTRY.set(name, ctor);
}

export async function loadProfile(
  name?: string | null,
  profileFile?: string | null,
): Promise<Profile> {
  const env = process.env;
  const chosen = name || env.RELAY_PROFILE || null;
  if (!profileFile && !chosen) return new Profile();

  let filePath: string;
  let label: string;
  if (profileFile) {
    filePath = path.resolve(profileFile);
    label = path.basename(filePath);
  } else {
    // python dirname(dirname(f))：relay_core/profiles.js 上跳一级 = 安装布局的 scripts/
    //（dist/src/relay_core → dist/；scripts/relay_core → scripts/，profile_*.mjs 就在旁边）
    const here = path.resolve(path.dirname(fileURLToPathSafe()), "..");
    const search = [here, ...(env.RELAY_PROFILE_PATH || "").split(path.delimiter).filter(Boolean)];
    let found: string | null = null;
    for (const dir of search) {
      for (const ext of [".js", ".mjs", ".ts"]) {
        const cand = path.join(dir, `profile_${chosen}${ext}`);
        if (fs.existsSync(cand)) {
          found = cand;
          break;
        }
      }
      if (found) break;
    }
    if (!found) {
      throw new Error(`找不到 profile_${chosen}.{js,mjs}（搜索过：${search.join(", ")}）`);
    }
    filePath = found;
    label = chosen!;
  }
  const mod = (await import(pathToFileURL(filePath).href)) as Record<string, unknown>;
  const profile = (mod.PROFILE as Profile) || null;
  if (profile) return profile;
  const Ctor = mod.Profile as new () => Profile;
  if (Ctor) return new Ctor();
  throw new Error(`profile 模块 ${label} 未暴露 PROFILE 实例或 Profile 类`);
}

// 等价 python 的 os.path.dirname(os.path.dirname(os.path.abspath(__file__)))：
// dist/src/relay_core/profiles.js → dist/
import { fileURLToPath } from "node:url";
function fileURLToPathSafe(): string {
  return fileURLToPath(import.meta.url);
}
