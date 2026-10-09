# session-relay · ZCode 适配器

多宿主项目 [session-relay](../../README.md) 的 ZCode 插件：计划 + 交接协议 + 多会话接力。

## 安装（本地测试市场）

1. 插件市场 → 添加 → 添加插件市场，粘贴**仓库根目录**（内含 `marketplace.json`，指向 `./adapters/zcode-plugin`）。
2. 个人 → dev-zero-relay → 「会话接力」→ 安装。

## 使用

```bash
/relay init          # 初始化 .relay/：填实目标与里程碑
# ……正常工作，里程碑完成随手更新 PLAN.md……
# 上下文将满：交接后自动排程新会话接力（无需人工触发），本会话可关
# 新会话开场自动注入简报并续作，直到计划完成
/relay next          # 手动接力求备：新会话里一键续作（或开场直接说「接力」）
/relay auto off      # 关闭自动排程（或 auto delay N 调整间隔，默认 2 分钟）
```

## 本适配器的机制

- **自动接力（默认开）**：交接登记后，模型自动用宿主调度器（CronCreate 一次性延时任务，默认 2 分钟）开新会话续作，链到计划完成；防重位由脚本维护（handoff 置位、新会话开场清除）。要求桌面端在线、自动化任务走全自动权限模式；`/relay auto off` 关闭。
- **SessionStart 钩子**：每次新会话（含 resume、自动压缩后的 `compact`）注入接力简报；无 `.relay/` 的项目零打扰。
- **Stop 钩子（分级提示）**：接力计划未完成就停下时，Stop 提示里带 PLAN.md 的「当前里程碑/下一步精确动作」二选一——上下文充裕就继续推进（多数情况），上下文将满才交接；交接后若自动排程没做成，还会拦回补排。strict_stop（默认开）用 block 请求续跑（宿主上限 3 次），`state.json` 里可关，单次免打扰用 `relay.py skip`。
- **无头链**：`scripts/relay-chain.sh`（同步自 `core/`）调 `zcode.cjs -p` 循环开全新会话；无头会话与桌面端写同一 `session` 账本，界面可见、可恢复（已实测）。
- ZCode 仅 7 种钩子事件、无 PreCompact——压缩后重锚定靠 SessionStart 的 `compact` 触发。
