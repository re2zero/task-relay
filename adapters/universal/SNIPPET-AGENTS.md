# 会话接力协议片段（session-relay universal adapter）
#
# 用法：整段并入被接力项目的 AGENTS.md（或该宿主等价的项目指令文件），
#       并把下面的 RELAY_CLI 改成你克隆的 session-relay 仓库中 core/relay.py 的绝对路径。

## 会话接力协议（session-relay）

本项目启用多会话接力：任务状态存放在 `.relay/` 目录，不依赖聊天记忆。

文件契约：

- `.relay/PLAN.md` —— 计划真相源：目标、里程碑+验收、当前焦点、阶段拆解、决策与死路
- `.relay/findings.md` —— 证据层：append-only 的发现/错误/命令输出摘要
- `.relay/journal/HANDOFF-NNN.md` —— 每会话一篇的交接文档，编号递增，最新为准

节拍：

- **开场**：若存在 `.relay/state.json` → 先读 `.relay/PLAN.md` 与最新 `HANDOFF-*.md`，按其「下一步精确动作」直接继续，**不要重新调查已定事项**。无钩子的宿主先跑 `python3 RELAY_CLI digest` 把锚点前置到本轮提示。
- **工作中**：每完成一个阶段/里程碑、做出关键决策、走入死路或解决一个错误，立即落盘：`note "内容（带证据）"` 追加发现、`phase done <名称>` 勾阶段、里程碑直接改 PLAN.md。**每 2 次探索/检索就落一条**，不攒到会话末尾。
- **收尾三步（会话结束前必做）**：
  1. 刷新 `.relay/PLAN.md` 的「当前焦点/下一步精确动作」；
  2. 写 `.relay/journal/HANDOFF-NNN.md`（编号 = 上一会话 +1）。模板六节：一句话状态 / 已完成+证据 / 关键决策与死路 / 下一步精确动作 / 风险与阻塞 / 上下文指针。**写入前先用 git status/diff 或重跑关键命令验证，禁止凭记忆写结论**；
  3. 登记：`python3 RELAY_CLI handoff`。
- **上下文将满**（出现压缩预警或剩余上下文不足以再完成一个里程碑）：立即执行收尾三步，然后提示用户新开会话说「接力」。
- **计划全部完成**：运行 `python3 RELAY_CLI complete`；若跑在无人值守链里，再在 PLAN.md 顶部另起一行写退出标记（HTML 注释内写 RELAY:EXIT）。
- 用户说「接力」= 执行开场动作后用不超过三行汇报「上次到哪、本次做什么、第一个动作」，随即开工。

命令速查：`init | status | next | digest | note "…" | phase add|done|list | milestone Mx | handoff | skip | complete`

（`RELAY_CLI` = session-relay 仓库中的 `core/relay.py` 路径。）
