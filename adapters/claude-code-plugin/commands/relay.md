---
description: 会话接力控制台：init 初始化 / next 接力续作 / status 状态 / handoff 登记交接 / skip 跳过本会话 / milestone 设里程碑 / complete 完成
argument-hint: "[init|next|status|handoff|skip|milestone M2|complete]"
---

# 会话接力 /relay

先定位脚本（取路径字典序最大，即最新版本）：

```bash
SR=$(find ~/.claude/plugins ~/.zcode/cli/plugins/cache -path "*session-relay*/scripts/relay.py" 2>/dev/null | sort | tail -1)
echo "$SR"
```

按 `$ARGUMENTS` 的第一个词分发（无参数等同 `status`）：

- **init**：运行 `python3 "$SR" init <项目名>`；随后把生成的 `.relay/PLAN.md` 模板与用户确认：填实目标、里程碑（M1..Mn，每项带可检验验收标准）、当前焦点。若用户描述了需求，直接代填再请其确认。
- **next**（接力入口）：运行 `python3 "$SR" next` 获取简报 → 读简报指到的最新 `HANDOFF-*.md` 全文 → 调 `ReadSessionContext` 工具（`strategy="handoff"`，`sessionId` 取交接文档/账本里上一会话的 id）拉取上一会话上下文 → 向用户用不超过三行汇报「上次到哪、本次做什么、第一个动作」→ 直接按「下一步精确动作」开干，不重新调查已定事项。
- **status**：运行 `python3 "$SR" status`，把账本与当前焦点简报给用户。
- **handoff**：确认 `.relay/journal/HANDOFF-*.md` 已按 session-relay 技能的模板写好（未写则先按交接三步补齐），再运行 `python3 "$SR" handoff` 登记。
- **skip**：运行 `python3 "$SR" skip`，告知本会话已与计划解绑。
- **milestone**：运行 `python3 "$SR" milestone <M#>`，并同步刷新 PLAN.md 的「当前焦点」。
- **complete**：运行 `python3 "$SR" complete`，并在 `.relay/PLAN.md` 顶部写入 `<!-- RELAY:EXIT -->`（无人值守链据此停止）。

找不到脚本时：按 session-relay 技能的文件契约直接用文件工具手写 `.relay/` 各文件，功能等价。
