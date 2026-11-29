# session-relay · ZCode 适配器

多宿主项目 [session-relay](../../README.md) 的 ZCode 插件：计划 + 交接协议 + 多会话接力。

## 安装（本地测试市场）

1. 插件市场 → 添加 → 添加插件市场，粘贴**仓库根目录**（内含 `marketplace.json`，指向 `./adapters/zcode-plugin`）。
2. 个人 → dev-zero-relay → 「会话接力」→ 安装。

## 使用

```bash
/relay init          # 初始化 .relay/：填实目标与里程碑
# ……正常工作，里程碑完成随手更新 PLAN.md……
# 上下文将满：交接登记时脚本直接拉起无人值守接力链（代码级拉链），本会话可关
# 新会话开场自动注入简报并续作，直到计划完成
/relay next          # 手动接力求备：新会话里一键续作（或开场直接说「接力」）
/relay auto off      # 关闭自动拉链（RELAY_NO_SPAWN=1 亦可全局关闭）
```

## 本适配器的机制

- **MCP 控制面（0.9.0 建、0.12.0 扩至 11 工具）**：`scripts/relay-mcp.mjs` 零依赖 Node 单文件，MCP stdio 暴露 11 个结构化工具（status / next_task / **new** / **approve** / task_add / claim / verify / set / note / handoff / digest），壳出 `relay.js` 不做业务逻辑；new/approve 是门禁入口（approve 须用户明确同意后模型才可代调）。会话内模型优先用 `relay_*` MCP 工具，免 `find` 定位脚本。ZCode 安装时以自家内置 runtime 拉起（清单写 `command:"node"`，安装时被改写），无 nvm PATH 之虞；无头链 / CLI 场景行为不变。MCP 随宿主启动时幂等拉起看板 Hub 守护（多项目总览常驻）。
- **自动接力（默认开，代码级拉链）**：交接登记后**脚本直接 spawn 无人值守接力链**（`relay.js run --max 8`，逐轮开 `--mode yolo --surface terminal` 无头会话，免授权），不依赖模型照文案执行；拉链成功/已在跑都会清防重位，`state.json` 的 `last_wakeup` 记录响应通道；拉链失败才回退指引文案。不要用 CronCreate 自续链（实证：自动化会话无权再排程、prompt 会塞回属主会话）；`/relay auto off` 关闭。
- **SessionStart 钩子**：每次新会话（含 resume、自动压缩后的 `compact`）注入接力简报；顺手把超 24h 仍 active 无交接的僵尸会话置 skipped。无 `.relay/` 的项目零打扰。
- **Stop 钩子（分级提示）**：接力计划未完成就停下时，Stop 提示里带 PLAN.md 的「当前里程碑/下一步精确动作」二选一——上下文充裕就继续推进（多数情况），上下文将满才交接；交接后**链活着（chain.lock 被占）不拦直接放行**，链没起来才拦回且文案只给无头链指令。strict_stop（默认开）用 block 请求续跑（宿主上限 3 次），`state.json` 里可关，单次免打扰用 `relay.js skip`。
- **门禁（0.12.0）**：`relay_new`/`relay_approve` 上 MCP 面；账本停在 clarify/design/plan（门 2 未过）时 claim/next-task/run/watchdog 一律拒绝（run rc=6）。
- ~~`scripts/relay-chain.sh`~~ 已于 0.12.0 退役（纯 shell 循环绕开链锁/预算熔断/门禁，无人值守一律 `relay.js run`）。
- ZCode 仅 7 种钩子事件、无 PreCompact——压缩后重锚定靠 SessionStart 的 `compact` 触发。
