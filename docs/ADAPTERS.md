# 适配指南：把 session-relay 移植到新宿主

协议核心（`.relay/` 契约 + `core/relay.py` + 节拍规则）宿主无关。适配一个宿主 = 薄薄一层胶水，实现下面四个集成点的子集即可（详见 [PROTOCOL.md §5](../PROTOCOL.md)）：

| 集成点 | 要做的事 | 缺省降级 |
|---|---|---|
| 1. 开场注入 | 宿主的会话开始事件 → 输出接力简报（读 `.relay/state.json` 生成） | 模型按节拍自查 |
| 2. 收尾拦截 | 会话结束事件 → 未交接则提醒/拦回 | 靠自律 |
| 3. 接力命令 | 斜杠命令/自定义指令 `/relay <init|next|status|handoff|skip|auto|...>` | 用户直接说「接力」 |
| 3.5 自动排程 | 交接后自动开新会话（ZCode：宿主调度器 CronCreate 一次性延时任务，防重位在 state.json） | `relay-chain.sh` 无头链 / 手动 |
| 4. 无头链 | 确认宿主无头调用方式 → 填 `RELAY_AGENT_CMD` 模板或新增预设 | 手动逐会话 |

## 目录约定

```
adapters/<host>-plugin/
  .zcode-plugin/ | .claude-plugin/ | <该宿主的清单目录>
  skills/session-relay/SKILL.md     # 协议正文（宿主化路径提示）
  commands/relay.md                 # 集成点 3
  hooks/hooks.json                  # 集成点 1/2
  scripts/relay.py relay-chain.sh   # 由 tools/sync-core.sh 从 core/ 同步，勿手改
```

改完运行 `bash tools/sync-core.sh`（CI 用 `--check` 防漂移），并跑该宿主的校验器（ZCode：`zcode plugins validate adapters/zcode-plugin`）。

## 已知宿主笔记

### ZCode（参考实现，已验证）
- 钩子仅 7 事件：`SessionStart`（matcher: startup/resume/clear/**compact**）、`UserPromptSubmit`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PostToolUseFailure`、`Stop`。无 PreCompact——压缩后重锚定靠 SessionStart(compact)。
- 钩子 stdin 有 `session_id`；输出严格 JSON：`{"hookSpecificOutput":{"hookEventName":...,"additionalContext":...}}`；Stop 严格模式用 `{"decision":"block","reason":...}` 请求续跑（上限 3 次）。
- 无头 CLI：`node /opt/ZCode/resources/glm/zcode.cjs -p <prompt> --cwd <dir>`；会话落 `~/.zcode/cli/db/db.sqlite` 的 `session` 表（task_type=interactive，桌面端界面可见可恢复）。
- 自动排程：宿主原生调度器（CronCreate 一次性延时任务）——交接登记后由模型自动排下一轮接力会话，ZCode 专属增强；deep-link 无「带提示词开新会话」路由（仅 oauth/callback 与 workspace/open），钩子脚本无法直接拉起新会话。
- 清单：`.zcode-plugin/plugin.json`；本地市场：根级 `marketplace.json`。

### Claude Code（未实测）
- 钩子事件与 ZCode 同形且另有 `PreCompact` 可做压缩前强交接（增强点）；钩子用 `type:"command"` 的 shell 字符串形式 + `${CLAUDE_PLUGIN_ROOT}`；清单 `.claude-plugin/plugin.json`。
- 无头：`claude -p <prompt>`。

### BitFun / OpenBitFun（GCWing/BitFun）
- Rust 运行时 + Tauri 桌面，可执行名 `openbitfun`；hooks 与 **Codex 同名同形**（"A Codex hook script runs in OpenBitFun unchanged"）。
- 事件含 `SessionStart`（stdin 带 `source`）、`Stop`、`PreCompact/PostCompact`、`SessionEnd`、`SubagentStart/Stop` 等 11 种。
- hooks.json 与 ZCode 插件同构：`{"hooks":{"<Event>":[{"matcher","hooks":[{"type":"command","command"}]}]}}`；stdout 支持 `hookSpecificOutput.additionalContext` 与 `decision/reason`；退出码 0/2 语义相同。
- 配置位置：用户级 `~/.config/openbitfun/config/hooks.json`（默认启用）；项目级 `<workspace>/.openbitfun/config/hooks.json`（需 `app.hooks.project_hooks_enabled:true`，默认关）。
- 无头：`openbitfun exec "<prompt>" --auto`（`--auto` 批准工具授权）；会话作用域=cwd；`openbitfun sessions list` 可列会话。
- 适配：`adapters/bitfun/install.sh` 把 SessionStart/Stop 装到用户级（合并式、幂等、可 `--uninstall`）。stdin 会话 id 字段待实机确认（缺失时账本退化为 adhoc，注入不受影响）。

### pi（badlogic）
- TypeScript 扩展系统（可加工具/自定义 UI），项目指令读 AGENTS.md → universal 片段直接可用；完整适配可写扩展实现集成点 1/2/3。无头调用方式待确认后可加 `RELAY_AGENT=pi` 预设。

### omp（Oh My Pi，can1357/oh-my-pi）
- pi 的增强分支（终端原生，60+ provider），扩展机制大概率同源 pi；同上。

## 新增宿主 PR 清单

1. 新建 `adapters/<host>-plugin/`（能实现几个集成点算几个，其余靠降级）；
2. `bash tools/sync-core.sh` 同入脚本副本；
3. 在本文件追加宿主笔记（事件名、注入机制、命令机制、无头调用、已验证程度）；
4. 更新根 README 的宿主支持矩阵与 CHANGELOG。
