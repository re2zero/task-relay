---
name: session-relay
description: 多会话接力协议：为跨多个会话的长任务提供计划层（.relay/PLAN.md）、交接协议（journal/HANDOFF-NNN.md）与接力自动化（SessionStart/Stop 钩子注入、自动排程新会话接力、/relay 命令、无头链式会话）。当用户提到「接力、交接、handoff、relay、多会话、新会话继续、自动接力、上下文快满、被压缩、继续上次的工作」，或任务含多个里程碑预计超出单会话上下文，或项目里存在 .relay/ 目录时使用。
---

# 会话接力（Session Relay）

长项目跨多个会话时，靠聊天记忆续作必然失真。本协议把「该记住的」落成项目内文件，让任何一个新会话都能无损接手：**计划**定方向，**协议**定交接格式与节拍，**接力**靠钩子与命令自动化。

## 文件契约（项目根下 `.relay/`）

```
.relay/
  PLAN.md                 计划层真相源：目标、里程碑+验收、当前焦点、决策与死路
  state.json              机读会话账本（由 relay.py 维护，勿手改除非关 strict_stop）
  journal/HANDOFF-NNN.md  每会话一篇的交接文档，编号递增，最新为准
```

## 会话节拍（协议核心，四拍）

1. **开场**：SessionStart 钩子已自动注入接力简报（计划名、当前里程碑、上一会话交接）。若未见注入且项目有 `.relay/`，主动读 `state.json` 与最新 HANDOFF。
2. **工作中**：每完成一个里程碑、做出关键决策、或走入死路，**立即**更新 PLAN.md（勾选、追加「决策与死路」），不要攒到会话末尾。完成一个里程碑后**不要停下等待指示**——读下一里程碑继续推进；只有上下文将满或整个计划完成才收尾。
3. **收尾（交接三步，必做）**：
   1. 更新 `.relay/PLAN.md`：勾里程碑、刷新「当前焦点/下一步精确动作」；
   2. 写 `.relay/journal/HANDOFF-NNN.md`（编号 = 上一会话 +1；模板见下；**写入前先用 git status/diff 或重跑关键命令验证，禁止凭记忆写结论**）；
   3. 登记：`python3 <relay.py> handoff`（脚本领路径见「脚本速查」）。
   - strict_stop 开启时，不登记就结束会话会被 Stop 钩子拦回执行这三步。
4. **接力**：新会话开场注入简报后，读最新 HANDOFF → 调 `ReadSessionContext(strategy="handoff", sessionId="<上一会话id>")` 拉取上一会话上下文 → 用不超过三行向用户汇报「上次到哪、本次做什么、第一个动作」→ 直接开干，**不重新调查已定事项**。

## 上下文阈值规则（何时主动切会话）

- 出现压缩预警、或判断剩余上下文不足以再完成一个完整里程碑时：**立即执行交接三步**；auto_relay 开启（默认）时按下一节「自动接力编排」排下一轮，关闭时才请用户开新会话说「接力」或 /relay next。
- 若仍被自动压缩：SessionStart 会以 `compact` 原因再次注入，提醒核对压缩前的进展是否已落盘——照做，把漏掉的补进 HANDOFF。
- **收到 Stop 钩子的【会话接力】提示时**（任务做完停下来了但计划未完成）：按提示二选一——上下文仍充裕就直接继续提示里给出的「下一步精确动作」，不要停下等待指示；上下文将满才走交接三步。
- 无人值守场景用 `scripts/relay-chain.sh` 链式开新会话（见插件 README）。

## 自动接力编排（交接登记后立即执行）

`handoff` 登记的输出**含「【自动接力】」时**（auto_relay 默认开启、计划未完成），立即调用宿主调度器排一次性延时任务，不要等用户指示：

- **CronCreate**：`delayMinutes` 用输出提示值（默认 2）、`recurring: false`、`maxRuns: 1`、title「会话接力·自动续作」、prompt 一字不差用输出里给出的全文（内含上一会话 sessionId，供新会话调 ReadSessionContext 接上上下文）。
- 排程成功后告知用户：约 N 分钟后自动开新会话接力，本会话可以关闭。
- **防重**：仅当 handoff 输出含【自动接力】才排——防重位由脚本维护（handoff 置位、新会话开场自动清除），不要凭记忆重复排程。
- 排程失败或宿主不支持调度器：退回手动路径——请用户开新会话说「接力」。
- 计划完成（status=done）后不再排程；用户可用 `/relay auto off` 关闭、`/relay auto delay N` 调整间隔。

## HANDOFF 模板

```markdown
# HANDOFF-00N（会话 #N → 会话 #N+1）
会话：<session_id>  日期：<date>  基线：<git commit 或工作区状态>

## 一句话状态
<项目此刻在哪一步>

## 已完成（含证据）
<文件路径、commit 号、测试/命令输出——写前先验证>

## 关键决策与死路
<定了什么、为什么；试过什么、为何放弃——防新会话重蹈覆辙>

## 下一步精确动作
<文件/命令/行号级别，新会话可直接执行的第一步>

## 风险与阻塞
<可能翻车点、等外部依赖的事项>

## 上下文指针
<关键文件、外部链接、相关会话 id>
```

## 脚本速查

钩子注入的简报里带有 `relay.py` 绝对路径；找不到时在插件安装缓存中定位：

```bash
SR=$(find ~/.zcode/cli/plugins/cache -path "*session-relay*/scripts/relay.py" 2>/dev/null | sort | tail -1)
python3 "$SR" init|status|next|handoff|skip|milestone M2|complete
```

- `init` 初始化计划（`/relay init` 同效）；`skip` 声明本会话与计划无关；
- 关闭结束拦截：`state.json` 中 `strict_stop: false`。

## 边界

- `.relay/` 建议纳入版本库（团队可见的接力资产）；个人不想入库就 gitignore。
- 交接文档是给「新会话的自己」看的：宁可具体到命令，不要写形容词。
