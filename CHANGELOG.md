# Changelog

## 0.5.0 — 2026-10-24

- **磁盘工作记忆（吸收 planning-with-files 核心思想）**：`.relay/` 三层契约成型——`PLAN.md`（方向，新增「阶段拆解」）、`findings.md`（证据，append-only）、`journal/HANDOFF-NNN.md`（交接）。新增 `relay.py note "…"`（别名 `finding`）与 `phase add|done|list`，`handoff` 登记时提示本会话 findings 条数，防止证据只躺在上下文里。
- **钩子事件归一**：所有适配器改走单一入口 `relay.py hook <session-start|user-prompt|compact|stop|pre-tool|post-tool>`，宿主只做事件名映射；旧 `hook-session-start`/`hook-stop` 保留兼容。
- **提示锚点 + 节流**：新增 `UserPromptSubmit` 集成点。锚点（里程碑 + 未完成阶段 + 最近 3 条发现）**只在计划变化时注入**，未变化静默、每 5 轮强制重锚，压缩后清空节流记忆；单次目标 ≤300 字。新增 `relay.py digest` 供无钩子宿主手动前置。
- **ZCode/Claude 适配**：hooks.json 接入 `UserPromptSubmit`；Claude 另接 `PreCompact`（ZCode 无此事件，靠 `SessionStart(compact)`）。
- **BitFun 适配修正**：依据实查事实——handler 只支持 `type:"command"`（`process`+`args` 判非法）、不注入插件根变量、Stop 续跑上限 3 次；install.sh 增装 `UserPromptSubmit` 并加 `timeout`。
- **pi / omp 适配（新）**：`adapters/pi-extension/relay.ts`，用扩展 API 把 `session_start`/`input`/`context`/`turn_end` 映射到规范事件；`context` 事件前置锚点，`turn_end` 降级为提示（无 block 语义）。⚠️ 未实机验证。
- 文档：PROTOCOL 升 v0.3（文件契约三层 + §2.5 磁盘工作记忆与注入节流）；ADAPTERS 重写为事件归一表 + 各宿主实查事实；README 矩阵改为七列（含提示锚点）。

## 0.4.1 — 2026-10-09

- **Stop 提示分级（核心场景修正）**：接力大多发生在"里程碑做完了、agent 停了、上下文还很空"，而不是上下文将满。Stop 钩子现在从 PLAN.md 抽取「当前里程碑/下一步精确动作」注入提示，二选一：上下文充裕 → 直接继续推进（不要停）；上下文将满 → 才交接三步。strict_stop 语义从"必须交接"改为"必须表态：继续或交接"。
- **断链防护**：交接已登记但自动排程未做成时，Stop 拦回补排（按【自动接力】指引调 CronCreate），防止接力链条悄悄断掉。
- strict_stop 关闭时 Stop 提示降级为 additionalContext（尽力注入）。
- 技能节拍补强：完成里程碑不停下等待指示，读下一里程碑继续。

## 0.4.0 — 2026-10-05

- **自动接力（免人工触发）**：交接登记后模型自动用宿主调度器（CronCreate 一次性延时任务，默认 2 分钟）开新会话续作，链到计划完成。防重位 `pending_auto_relay` 由脚本维护（handoff 置位、新会话开场清除），排程 prompt 内含上一会话 sessionId 供 ReadSessionContext 接续。
- relay.py 新增 `auto [on|off|delay N]` 子命令；init 默认 `auto_relay:true / auto_relay_delay:2`；handoff 输出【自动接力】排程指引（含 prompt 全文）；SessionStart 简报标注「由自动接力排程唤起」。
- `/relay` 命令与技能新增自动接力编排节拍；排程失败自动退回手动路径。
- 文档：PROTOCOL 集成点表新增「自动排程」行；ADAPTERS 记录 deep-link 路由查证结论（无带提示词开新会话的通道）。

## 0.3.0 — 2026-10-05

- **修复**：PLAN 模板注释含 "RELAY:EXIT" 字样，导致无头链对全新计划误判"已完成"而秒退；停机条件改为精确匹配 HTML 注释形式 `<!-- RELAY:EXIT -->`，模板与提示词措辞同步收敛。
- **新增 BitFun（OpenBitFun）适配** `adapters/bitfun/`：用户级 hooks.json 安装器（SessionStart 开场注入 + Stop 收尾拦回，合并式/幂等/可卸载/可升级）、`RELAY_AGENT=bitfun` 无头链预设（`openbitfun exec --auto`）。依据其 agent-hooks 文档（与 Codex 同名同形），未实机测试。
- relay.py：新增 `-h/--help`；stdin 会话字段兼容 `session_id/sessionId/thread_id/conversation_id`；SessionStart 原因字段兼容 `reason/source`；支持 `RELAY_CLI` 环境变量指路（通用安装用）。
- 文档：ADAPTERS.md 补 BitFun 实查机制笔记；README 宿主矩阵与快速开始更新；universal 片段补「计划完成」动作。

## 0.2.0 — 2026-10-05

- 重构为多宿主 monorepo：`core/`（规范源）+ `adapters/{zcode-plugin, claude-code-plugin, universal}`。
- 新增宿主中立协议规范 `PROTOCOL.md`、适配指南 `docs/ADAPTERS.md`、universal `SNIPPET-AGENTS.md`（pi / omp / BitFun 等任意宿主经 AGENTS.md 接入）。
- `relay-chain.sh` 宿主可插拔：`RELAY_AGENT=zcode|claude|custom`（`RELAY_AGENT_CMD` 模板占位 `{prompt}/{cwd}`）；每轮提示词加 `[relay 第N轮]` 前缀，宿主会话列表可直接辨认接力会话。
- `tools/sync-core.sh` 保证 core 与各适配器脚本副本一致（`--check` 供 CI 防漂移）。
- 实测结论（ZCode 0.16.9）：无头 `-p` 会话写入与桌面端相同的 `session` 账本（task_type=interactive），界面可见、可 `--resume`。

## 0.1.0 — 2026-10-05

- ZCode 插件首发：计划（`.relay/PLAN.md`）+ 交接协议（`journal/HANDOFF-NNN.md` + 会话节拍）+ 接力自动化（SessionStart/Stop 钩子、`/relay` 命令、无头链脚本）。
- 通过 `zcode plugins validate` 与 12 项沙盒生命周期测试。
