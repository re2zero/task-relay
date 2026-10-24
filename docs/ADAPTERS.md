# 适配指南：把 session-relay 移植到新宿主

协议核心（`.relay/` 契约 + `core/relay.py` + 节拍规则）宿主无关。适配一个宿主 = 薄薄一层胶水，实现下面几个集成点的子集即可（详见 [PROTOCOL.md §5](../PROTOCOL.md)）：

| 集成点 | 要做的事 | 缺省降级 |
|---|---|---|
| 1. 开场注入 | 宿主的会话开始事件 → 输出接力简报（读 `.relay/state.json` 生成） | 模型按节拍自查 |
| 2. 提示锚点 | 用户提交事件 → 按节流输出轻量锚点 | `relay.py digest` 手动前置 |
| 3. 收尾拦截 | 会话结束事件 → 未交接则提醒/拦回 | 靠自律 |
| 4. 接力命令 | 斜杠命令/自定义指令 `/relay <init|next|status|handoff|skip|auto|...>` | 用户直接说「接力」 |
| 4.5 自动排程 | 交接后自动开新会话（ZCode：宿主调度器 CronCreate 一次性延时任务，防重位在 state.json） | `relay-chain.sh` 无头链 / 手动 |
| 5. 无头链 | 确认宿主无头调用方式 → 填 `RELAY_AGENT_CMD` 模板或新增预设 | 手动逐会话 |

## 事件归一（所有适配器共用一个入口）

宿主事件名各不相同，但语义可以收敛到六个规范事件。适配器只做「事件名映射 + 输出包装」，逻辑全在 `relay.py hook` 里：

| 规范事件 | 语义 | `relay.py hook <event>` |
|---|---|---|
| session-start | 新会话 / resume / compact 后重锚 | 输出接力简报（含上一会话、未完成阶段、最近发现） |
| user-prompt | 用户每次提交 | 节流注入锚点：内容未变静默，5 轮强制重锚 |
| compact | 压缩前（宿主支持时） | 清空注入节流 + 强提醒核验落盘 |
| stop | 会话结束 | strict_stop 下 `decision:block` 拦回；否则 `additionalContext` 提示 |
| pre-tool | 工具调用前 | 默认静默（零开销） |
| post-tool | 工具调用后 | 默认静默；`RELAY_WRITE_GUARD=1` 时每 3 次写操作催落盘 |

**一个事件只允许一个 owner**：如果同时装了别的规划类插件（如 planning-with-files），必须二选一挂 `user-prompt`/`stop`，否则两套 `block` 会互相吃掉宿主的续跑配额（ZCode/BitFun 均为 3 次）。

## 目录约定

```
adapters/<host>-plugin/
  .zcode-plugin/ | .claude-plugin/ | <该宿主的清单目录>
  skills/session-relay/SKILL.md     # 协议正文（宿主化路径提示）
  commands/relay.md                 # 集成点 4
  hooks/hooks.json                  # 集成点 1/2/3
  scripts/relay.py relay-chain.sh   # 由 tools/sync-core.sh 从 core/ 同步，勿手改

adapters/pi-extension/              # pi / omp：扩展式适配（无 hooks.json）
adapters/universal/                 # 任意宿主：AGENTS.md 片段 + 脚本副本
adapters/bitfun/install.sh          # BitFun：用户级 hooks.json 安装器
```

改完运行 `bash tools/sync-core.sh`（CI 用 `--check` 防漂移），并跑该宿主的校验器（ZCode：`zcode plugins validate adapters/zcode-plugin`）。

## 已知宿主笔记

### ZCode（参考实现，已验证）

- 钩子恰好 7 事件：`SessionStart`（matcher: startup/resume/clear/**compact**）、`UserPromptSubmit`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PostToolUseFailure`、`Stop`。**无 PreCompact**——压缩后重锚靠 `SessionStart(compact)`。
- 两种写法：`type:"process"` + `args[]`（不经 shell，`timeoutMs` 毫秒）与 `type:"command"` 字符串（`timeout` 秒）。**同一 handler 混用两套字段会被丢弃**。本适配器用 process 型。
- 钩子 stdin 有 `session_id`；输出严格 JSON（多键即校验失败）：`{"hookSpecificOutput":{"hookEventName":...,"additionalContext":...}}`；Stop 严格模式用 `{"decision":"block","reason":...}` 请求续跑，**上限 3 次**。
- 变量：插件钩子注入 `${CLAUDE_PLUGIN_ROOT}`/`${ZCODE_PLUGIN_ROOT}`、`${CLAUDE_PROJECT_DIR}`、`${CLAUDE_SESSION_ID}`。
- 配置文件钩子默认关闭（`hooks.enabled:true` 才生效）；插件钩子存在时 runner 自动启用——"钩子不触发"最常见的假因。
- 无头：`node /opt/ZCode/resources/glm/zcode.cjs -p <prompt> --cwd <dir>`；会话落 `~/.zcode/cli/db/db.sqlite`。
- 自动排程：宿主原生调度器（CronCreate 一次性延时任务），交接登记后由模型排下一轮。
- 清单：`.zcode-plugin/plugin.json`；本地市场：根级 `marketplace.json`。

### Claude Code（未实测）

- 事件同形且另有 `PreCompact`（增强点，已接入 `hook compact`）；钩子用 `type:"command"` 字符串 + `${CLAUDE_PLUGIN_ROOT}`，`timeout` 单位为秒；清单 `.claude-plugin/plugin.json`。
- 无头：`claude -p <prompt>`。

### BitFun / OpenBitFun（GCWing/BitFun，已装未实机验证）

- Rust 运行时 + Tauri 桌面，可执行名 `openbitfun`；**hook 契约 = Codex**（"A Codex hook script runs in OpenBitFun unchanged"）。
- 事件 11 个：`PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart, SessionEnd, UserPromptSubmit, SubagentStart, SubagentStop, Stop`。
- handler 字段仅 `type`/`command`/`commandWindows`/`timeout`/`statusMessage`——**只支持 `type:"command"` 字符串，写 `process`+`args` 会被判非法**（与 ZCode 相反，勿直接复用 hooks.json）。
- **不注入插件根变量**（`PLUGIN_ROOT` 明确不支持）：命令必须是可解析路径，本适配器用 `RELAY_CLI=<abs> python3 <abs> hook <event>` 形式。
- stdin：`session_id, cwd, hook_event_name, model, permission_mode`；`SessionStart` 带 `source`、`UserPromptSubmit` 带 `prompt`、`Stop` 带 `stop_hook_active`。已知 `transcript_path` 恒为 null。
- 输出：exit 0 时 stdout 按 JSON 解析，支持 `hookSpecificOutput.additionalContext` 与 `decision:"block"+reason`；exit 2 = 阻断。**Stop 续跑上限 3 次**。
- 配置位置：用户级 `~/.config/openbitfun/config/hooks.json`（默认启用）；项目级 `<workspace>/.openbitfun/config/hooks.json`（需 `app.hooks.project_hooks_enabled:true`，默认关）。
- 无头：`openbitfun exec "<prompt>" --auto`。
- 适配：`adapters/bitfun/install.sh` 装 `SessionStart` + `UserPromptSubmit` + `Stop`（合并式、幂等、可 `--uninstall`）。

### pi（badlogic 0.84.2）/ omp（Oh My Pi 18.11.0）

- **无 hooks.json**，只有扩展 API：`pi.on(event, handler)` + `pi.registerCommand`；事件观察到 `session_start / input / before_agent_start / context / turn_end / tool_call / tool_result`。
- 注入通道：`context` 事件可改写 `messages`（把锚点拼到最新一条 user 消息前）；`input` 事件返回 `{action:"handled"}` 可中止整个 agent loop（本适配器不用，避免吞掉用户输入）。
- **无 block 语义**：`turn_end` 只能 `ctx.ui.notify` 提示，不能拦回会话；也无 `PreCompact`。
- 适配器：`adapters/pi-extension/relay.ts`（把上述事件映射到 `relay.py hook …`）。⚠️ 未实机验证——本机扩展目录存在但 CLI 未在 PATH 中，事件形状取自现有扩展 `trinity_pi.ts`。
- 指令文件：`~/.pi/agent/AGENTS.md`、`~/.omp/agent/AGENTS.md` → universal 片段直接可用。
- 无头：`pi -p` / `omp -p` 未确认，`relay-chain.sh` 用 `RELAY_AGENT=custom` 接。

## 新增宿主 PR 清单

1. 新建 `adapters/<host>-plugin/`（能实现几个集成点算几个，其余靠降级）；
2. 事件名映射到 `relay.py hook <规范事件>`，不要复制协议逻辑；
3. `bash tools/sync-core.sh` 同入脚本副本；
4. 在本文件追加宿主笔记（事件名、输出 schema、变量、续跑上限、无头调用、已验证程度）；
5. 更新根 README 的宿主支持矩阵与 CHANGELOG。
