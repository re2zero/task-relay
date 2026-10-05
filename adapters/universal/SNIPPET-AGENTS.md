# 会话接力协议片段（session-relay universal adapter）
#
# 用法：整段并入被接力项目的 AGENTS.md（或该宿主等价的项目指令文件），
#       并把下面的 RELAY_CLI 改成你克隆的 session-relay 仓库中 core/relay.py 的绝对路径。

## 会话接力协议（session-relay）

本项目启用多会话接力：任务状态存放在 `.relay/` 目录，不依赖聊天记忆。

- **开场**：若存在 `.relay/state.json` → 先读 `.relay/PLAN.md` 与 `.relay/journal/` 下最新一篇 `HANDOFF-*.md`，按其「下一步精确动作」直接继续，**不要重新调查已定事项**。
- **工作中**：每完成一个里程碑、做出关键决策、走入死路，立即更新 `.relay/PLAN.md`（勾选里程碑、在「决策与死路」追加一条）。
- **收尾三步（会话结束前必做）**：
  1. 刷新 `.relay/PLAN.md` 的「当前焦点/下一步精确动作」；
  2. 写 `.relay/journal/HANDOFF-NNN.md`（编号 = 上一会话 +1）。模板六节：一句话状态 / 已完成+证据 / 关键决策与死路 / 下一步精确动作 / 风险与阻塞 / 上下文指针。**写入前先用 git status/diff 或重跑关键命令验证，禁止凭记忆写结论**；
  3. 登记：`python3 RELAY_CLI handoff`。
- **上下文将满**（出现压缩预警或剩余上下文不足以再完成一个里程碑）：立即执行收尾三步，然后提示用户新开会话说「接力」。
- **计划全部完成**：把 `.relay/state.json` 的 status 置为 done（或运行 `python3 RELAY_CLI complete`）；若跑在无人值守链里，再在 PLAN.md 顶部另起一行写退出标记（HTML 注释内写 RELAY:EXIT）。
- 用户说「接力」= 执行开场动作后用不超过三行汇报「上次到哪、本次做什么、第一个动作」，随即开工。

（`RELAY_CLI` = session-relay 仓库中的 `core/relay.py` 路径；脚本子命令：init/status/handoff/skip/milestone/complete。）
