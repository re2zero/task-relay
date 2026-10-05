# Changelog

## 0.2.0 — 2026-10-05

- 重构为多宿主 monorepo：`core/`（规范源）+ `adapters/{zcode-plugin, claude-code-plugin, universal}`。
- 新增宿主中立协议规范 `PROTOCOL.md`、适配指南 `docs/ADAPTERS.md`、universal `SNIPPET-AGENTS.md`（pi / omp / BitFun 等任意宿主经 AGENTS.md 接入）。
- `relay-chain.sh` 宿主可插拔：`RELAY_AGENT=zcode|claude|custom`（`RELAY_AGENT_CMD` 模板占位 `{prompt}/{cwd}`）；每轮提示词加 `[relay 第N轮]` 前缀，宿主会话列表可直接辨认接力会话。
- `tools/sync-core.sh` 保证 core 与各适配器脚本副本一致（`--check` 供 CI 防漂移）。
- 实测结论（ZCode 0.16.9）：无头 `-p` 会话写入与桌面端相同的 `session` 账本（task_type=interactive），界面可见、可 `--resume`。

## 0.1.0 — 2026-10-05

- ZCode 插件首发：计划（`.relay/PLAN.md`）+ 交接协议（`journal/HANDOFF-NNN.md` + 会话节拍）+ 接力自动化（SessionStart/Stop 钩子、`/relay` 命令、无头链脚本）。
- 通过 `zcode plugins validate` 与 12 项沙盒生命周期测试。
