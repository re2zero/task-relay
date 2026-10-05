# session-relay · ZCode 适配器

多宿主项目 [session-relay](../../README.md) 的 ZCode 插件：计划 + 交接协议 + 多会话接力。

## 安装（本地测试市场）

1. 插件市场 → 添加 → 添加插件市场，粘贴**仓库根目录**（内含 `marketplace.json`，指向 `./adapters/zcode-plugin`）。
2. 个人 → dev-zero-relay → 「会话接力」→ 安装。

## 使用

```bash
/relay init          # 初始化 .relay/：填实目标与里程碑
# ……正常工作，里程碑完成随手更新 PLAN.md……
/relay next          # 新会话里一键接力（或开场直接说「接力」）
```

## 本适配器的机制

- **SessionStart 钩子**：每次新会话（含 resume、自动压缩后的 `compact`）注入接力简报；无 `.relay/` 的项目零打扰。
- **Stop 钩子**：接力计划进行中的会话若未交接就结束，strict_stop（默认开）拦回执行交接三步；`state.json` 里 `strict_stop: false` 关闭，单次免打扰用 `relay.py skip`。
- **无头链**：`scripts/relay-chain.sh`（同步自 `core/`）调 `zcode.cjs -p` 循环开全新会话；无头会话与桌面端写同一 `session` 账本，界面可见、可恢复（已实测）。
- ZCode 仅 7 种钩子事件、无 PreCompact——压缩后重锚定靠 SessionStart 的 `compact` 触发。
