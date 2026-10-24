---
name: session-relay
description: 多会话接力协议：为跨多个会话的长任务提供计划层（.relay/PLAN.md）、交接协议（journal/HANDOFF-NNN.md）与接力自动化（SessionStart/Stop 钩子注入、/relay 命令、无头链式会话）。当用户提到「接力、交接、handoff、relay、多会话、新会话继续、上下文快满、被压缩、继续上次的工作」，或任务含多个里程碑预计超出单会话上下文，或项目里存在 .relay/ 目录时使用。
---

# 会话接力（Session Relay）

长项目跨多个会话时，靠聊天记忆续作必然失真。本协议把「该记住的」落成项目内文件，让任何一个新会话都能无损接手：**计划**定方向，**协议**定交接格式与节拍，**接力**靠钩子与命令自动化。

## 文件契约（项目根下 `.relay/`）

```
.relay/
  PLAN.md                 计划层真相源：目标、里程碑+验收、当前焦点、阶段拆解、决策与死路
  findings.md             证据层：append-only 的发现/错误/命令输出摘要（磁盘工作记忆）
  state.json              机读会话账本（由 relay.py 维护，勿手改除非关 strict_stop）
  journal/HANDOFF-NNN.md  每会话一篇的交接文档，编号递增，最新为准
```

## 会话节拍（协议核心，四拍）

1. **开场**：SessionStart 钩子已自动注入接力简报（计划名、当前里程碑、上一会话交接、未完成阶段）。若未见注入且项目有 `.relay/`，主动读 `state.json` 与最新 HANDOFF。
2. **工作中**：每完成一个阶段/里程碑、做出关键决策、走入死路或解决一个错误，**立即**落盘——阶段勾 `phase done`、发现追加 `note "…"`、里程碑勾 PLAN.md；不要攒到会话末尾。
3. **收尾（交接三步，必做）**：
   1. 更新 `.relay/PLAN.md`：勾里程碑、刷新「当前焦点/下一步精确动作」；
   2. 写 `.relay/journal/HANDOFF-NNN.md`（编号 = 上一会话 +1；模板见下；**写入前先用 git status/diff 或重跑关键命令验证，禁止凭记忆写结论**）；
   3. 登记：`python3 <relay.py> handoff`（脚本领路径见「脚本速查」）。
   - strict_stop 开启时，不登记就结束会话会被 Stop 钩子拦回执行这三步。
4. **接力**：新会话开场注入简报后，读最新 HANDOFF → 调 `ReadSessionContext(strategy="handoff", sessionId="<上一会话id>")` 拉取上一会话上下文 → 用不超过三行向用户汇报「上次到哪、本次做什么、第一个动作」→ 直接开干，**不重新调查已定事项**。

## 磁盘工作记忆（防上下文丢失，与节拍 2 配套）

上下文窗口 = 内存（易失、有限），文件系统 = 磁盘（持久、无限）。**任何值得复用的东西立刻写盘**。

| 内容 | 落到哪 | 命令 |
|---|---|---|
| 发现、结论、错误与解法、命令输出摘要 | `.relay/findings.md`（append-only） | `python3 <relay.py> note "内容（带证据）"` |
| 里程碑内部的细粒度步骤 | `PLAN.md` 的「阶段拆解」 | `phase add "P2 名字"` / `phase done P2` / `phase list` |
| 会话流水与测试结果 | `journal/HANDOFF-NNN.md` | `handoff` 登记时提示本会话 findings 条数 |

三条纪律：**两步落盘**（每 2 次探索/检索追加一条 note）、**错误必记**（坑与放弃理由进 findings 或「决策与死路」）、**决策前先读**（重要取舍前读 PLAN 的当前焦点与阶段）。

注入节流：`UserPromptSubmit` 钩子只在计划内容变化时注入锚点，未变化时静默，每 5 轮强制重锚一次。

## 上下文阈值规则（何时主动切会话）

- 出现压缩预警、或判断剩余上下文不足以再完成一个完整里程碑时：**立即执行交接三步**，然后明确告知用户「上下文将满，已写好交接；请新开会话说『接力』或运行 /relay next」。
- 若仍被自动压缩：SessionStart 会以 `compact` 原因再次注入，提醒核对压缩前的进展是否已落盘——照做，把漏掉的补进 HANDOFF。
- 无人值守场景用 `scripts/relay-chain.sh` 链式开新会话（见插件 README）。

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
SR=$(find ~/.claude/plugins ~/.zcode/cli/plugins/cache -path "*session-relay*/scripts/relay.py" 2>/dev/null | sort | tail -1)
python3 "$SR" init|status|next|handoff|skip|milestone M2|complete
```

- `init` 初始化计划（`/relay init` 同效）；`skip` 声明本会话与计划无关；
- 关闭结束拦截：`state.json` 中 `strict_stop: false`。

## 边界

- `.relay/` 建议纳入版本库（团队可见的接力资产）；个人不想入库就 gitignore。
- 交接文档是给「新会话的自己」看的：宁可具体到命令，不要写形容词。
