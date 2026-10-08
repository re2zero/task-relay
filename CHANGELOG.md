# Changelog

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
