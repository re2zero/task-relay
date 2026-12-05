---
name: session-relay
description: Agent 自动任务管理：需求分级与规划引导（小修直建 / 成体系需求走 new 变更包：澄清五问→提案→双门放行）→ 自动完成（task/verify 认领验收闭环、无人值守 run）→ 会话接力（.relay/PLAN.md + journal/HANDOFF-NNN.md、SessionStart/Stop 钩子注入、代码级拉链自动续链、/relay 命令）。当用户提到「接力、交接、handoff、relay、多会话、新会话继续、自动接力、上下文快满、被压缩、继续上次的工作、任务管理、下一个任务」，或表达新需求/要规划/建计划做某事，或任务含多个里程碑预计超出单会话上下文，或项目里存在 .relay/ 目录时使用。
---

# 会话接力（Session Relay）——任务规划 → 自动完成 → 会话接力

长项目跨多个会话时，靠聊天记忆续作必然失真。本协议把「该记住的」落成项目内文件，把「该做完的」落成任务账本，让任何一个新会话都能无损接手、无人值守也能闭环跑完。

## 文件契约（项目根下 `.relay/`）

```
.relay/
  PLAN.md                 计划层人读视图：目标、决策与死路为散文；里程碑/任务看板由命令渲染
  plan.json               任务真相：任务/依赖/验收命令/认领租约（task 命令维护）
  findings.md             证据层：append-only 的发现/错误/命令输出摘要（磁盘工作记忆）
  state.json              机读会话账本（由 relay.js 维护，勿手改除非关 strict_stop）
  journal/HANDOFF-NNN.md  每会话一篇的交接文档，编号递增，最新为准
  runs.jsonl              无人值守执行器逐轮日志
```

## 节拍 0 · 需求分级（开工前先定路线，防「一句话直接开干」）

接到新需求（不是「继续上次工作」）时，**先分级再动手**：

- **快速路径**：一句话小修——≤3 个任务、改动路径清晰、无架构取舍。直接 `task add`（无账本时会自动建账，默认已过双门）→ `task claim` 开干。账本 `origin:"fast-path"` 留痕。
- **完整路径（成体系需求必须走）**：多任务/多里程碑、架构取舍、新功能面、用户目标含糊——对齐 openspec 的 proposal→review→execute：`relay_new`（或 `/relay new`）建变更包 → 把输出的**澄清问题逐条与用户澄清**、答案写进 proposal.md → 用户批准后 `relay_approve(proposal)` 过门 1 → 写 design.md + `task add` 建计划（lint 核对）→ 用户批准后 `relay_approve(plan)` 过门 2 → 才能领取/执行/无人值守。**门 2 未过，claim/next-task/run 一律被脚本拒绝**——这不是建议，是代码约束。
- 判断拿不准时问用户一句「这个需求我建议先澄清+出方案（约两轮确认），还是直接开干？」，不要默默选快速路径。

## 会话节拍（协议核心，四拍）

1. **开场**：SessionStart 钩子已自动注入接力简报（计划名、当前里程碑、上一会话交接、未完成任务/阶段）。若未见注入且项目有 `.relay/`，主动读 `state.json` 与最新 HANDOFF。
2. **工作中**：有任务账本时以 `next-task --mode local` 给出的当前任务为准（不带 --mode 缺省转无头链——无头链执行的任务当前会话不要实施）——`task claim T#` 认领，完成即 `task verify T#`（shell 验收）或附证据 `task done T#`；没有账本就按 PLAN.md「当前焦点」。每完成一个阶段/里程碑、做出关键决策、走入死路或解决一个错误，**立即**落盘——发现追加 `note "…"`、任务勾账本；不要攒到会话末尾。完成一个任务后**不要停下等待指示**——`next-task` 领下一个继续；只有上下文将满或整个计划完成才收尾。
3. **收尾（交接三步，必做）**：
   1. 更新 `.relay/PLAN.md`：勾里程碑、刷新「当前焦点/下一步精确动作」；
   2. 写 `.relay/journal/HANDOFF-NNN.md`（编号 = 上一会话 +1；模板见下；**写入前先用 git status/diff 或重跑关键命令验证，禁止凭记忆写结论**）；
   3. 登记：`node <relay.js> handoff`（脚本领路径见「脚本速查」）。
   - strict_stop 开启时，不登记就结束会话会被 Stop 钩子拦回执行这三步。
4. **接力**：新会话开场注入简报后，读最新 HANDOFF → 调 `ReadSessionContext(strategy="handoff", sessionId="<上一会话id>")` 拉取上一会话上下文 → 用不超过三行向用户汇报「上次到哪、本次做什么、第一个动作」→ 直接开干，**不重新调查已定事项**。

## 任务账本（有 plan.json 时的工作方式）

```bash
node <relay.js> next-task              # 依赖解析出的下一个可做任务 + 领取指引
node <relay.js> task claim T1          # 认领（租约防并发会话重复做）
node <relay.js> task verify T1         # shell 验收：过→done，败→failed（自动重试≤2）
node <relay.js> task add "标题" --verify "命令"   # 建任务；手动验收则不加 --verify
node <relay.js> task done|blocked|todo T1
```

- 验收命令是「完成」的硬定义：**优先给可执行的验收**（测试/编译/lint），给不出就手动验收——必须先给证据再 `task done`。
- `task blocked T1 "原因"` 把受阻说清楚，执行器不会误选它。
- 里程碑下所有任务 done 时里程碑自动勾掉，PLAN.md 看板同步渲染。

## 磁盘工作记忆（防上下文丢失，与节拍 2 配套）

上下文窗口 = 内存（易失、有限），文件系统 = 磁盘（持久、无限）。**任何值得复用的东西立刻写盘**，不指望它活到会话结束。

三条纪律：

1. **两步落盘**：每完成 2 次探索/检索（读文件、跑命令、查文档），就把关键发现追加一条 `note`。多模态/长输出尤其如此——它们是丢失最快的信息。
2. **错误必记**：踩过的坑、失败的尝试、为什么放弃，全部进 findings 或 PLAN 的「决策与死路」，防止下一个会话重蹈覆辙。
3. **决策前先读**：做重要取舍前先读 `PLAN.md` 的当前焦点与任务账本，让目标回到注意力窗口里，再决定。

注入节流：`UserPromptSubmit` 钩子只在**计划内容变化**时注入锚点（里程碑/未完成任务/最近发现），未变化时静默，每 5 轮强制重锚一次——不要靠"每轮复述计划"维持记忆。

## 上下文阈值规则（何时主动切会话）

- 出现压缩预警、或判断剩余上下文不足以再完成一个完整里程碑时：**立即执行交接三步**；auto_relay 开启（默认）时按下一节「自动接力编排」续链，关闭时才请用户开新会话说「接力」或 /relay next。
- 若仍被自动压缩：SessionStart 会以 `compact` 原因再次注入，提醒核对压缩前的进展是否已落盘——照做，把漏掉的补进 HANDOFF。
- **收到 Stop 钩子的【会话接力】提示时**（任务做完停下来了但计划未完成）：按提示二选一——上下文仍充裕就直接继续提示里给出的「下一步精确动作」，不要停下等待指示；上下文将满才走交接三步。
- 无人值守场景用 `run` 执行闭环（见下）。

## 自动接力编排（通道已钉死：脚本代码级拉链，不靠模型照文案执行）

`handoff` 登记时（auto_relay 开启且计划未完成），**relay.js 会直接 spawn 无人值守接力链**（0.12.0 代码级拉链——通道不再依赖会话内模型照文案执行，杜绝 cron/desktop/同会话抖动）：

- 输出「**接力链已拉起（pid=N）**」或「**接力链已在运行**」：确认收尾即可——告知用户本会话可以关闭。**不要重复拉链、不要调 CronCreate/排程工具、不要调 CreateSession 开桌面会话**（实证 2026-10-27，ZCode 0.17.0：自动化会话无权再排程且 prompt 以 delivery=queue 塞回当前会话；CreateSession 必向用户弹授权）。链逐轮开**无头会话**（`--mode yolo --surface terminal`，真实新进程、钩子照常注入）认领任务推进，直到完成或熔断；日志 `.relay/chain.log`。
- 输出**含【自动接力】指引**（代码拉链失败回退，罕见）：按指引手动拉链——`nohup node <relay.js> run --max 8 >> .relay/chain.log 2>&1 &`，仍失败才请用户开新会话说「接力」。
- **防重与记账**：防重位由脚本维护（拉链成功即清 `pending_auto_relay`；`last_wakeup` 字段记录哪条通道响应了唤醒）；runner 链有 `.relay/chain.lock` 链锁，重复拉起立即退出（rc=4）。跑在无人值守 `run` 循环里时（环境有 RELAY_NO_AUTO=1）不要自行排程，链条归 runner。
- 计划完成（status=done）后不再续链；用户可用 `/relay auto off` 关闭、`/relay auto delay N` 调整间隔。
- Stop 钩子断链提示（链没起来被拦回时）只给无头链指令——照做即可，同样**不要**走 cron/CreateSession。

## 无人值守执行闭环

```bash
node <relay.js> run --max 8        # 认领→开无头会话执行→轮后验收→下一轮
node <relay.js> run --max 8 --lanes 3   # 并行：每轮最多 3 个无头会话各认领一个任务
```

退出条件：任务账本全部 done / PLAN.md 顶部 `<!-- RELAY:EXIT -->` / state.json done / 最大轮数 / 连续 3 轮任务账本无变化（熔断）/ 账本未过门 2（阶段 clarify/design/plan，rc=6）。逐轮日志 `.relay/runs.jsonl`，链日志 `.relay/chain.log`。（旧壳脚本 `relay-chain.sh` 已于 0.12.0 退役——纯 shell 循环绕开链锁/预算熔断/门禁，无人值守一律 `relay.js run`。）

## 并行执行纪律（--lanes N）

- 任务互斥由账本租约 CAS 保证：并发认领同一任务只有一个成功，被拒方收到持有人提示；`task claim T1 --force` 可强制抢占（仅确认对方已死时用）。
- **文件域冲突要在规划期用 depends 表达**——会改同一批文件的任务必须串成依赖链；lanes 适合多模块/互不相交的任务。
- 无头会话没有 ToolSearch/跨会话读取工具（RELAY_HEADLESS=1 已注入），接力只走交接文件（HANDOFF/PLAN/findings），简报已按此降级。
- 重资源任务（如 cargo 全量编译）注意并行 lane 的磁盘/CPU 叠加，必要时收窄 lanes。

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

**有 `relay_*` MCP 工具的会话优先用工具**（ZCode 插件 0.9.0+ 装有 relay MCP 控制面）：`relay_status` / `relay_next_task` / `relay_new`（变更包+澄清）/ `relay_approve`（门禁放行，用户同意后） / `relay_task_add` / `relay_task_claim` / `relay_task_verify` / `relay_task_set`（done|blocked|todo） / `relay_note` / `relay_handoff` / `relay_digest` 与下面的 Bash 子命令一一对应，直接调用即可，无需 find 定位脚本；`run` / `board` / `audit` / `migrate` / `watchdog` 及无 MCP 场景（无头 / CLI / 其他宿主）仍走 Bash。

钩子注入的简报里带有 `relay.js` 绝对路径；找不到时在插件安装缓存中定位（`sort -V` 按版本号取最新——字典序会翻车，如 0.9.x > 0.10.x）：

```bash
SR=$(find ~/.zcode/cli/plugins/cache -path "*session-relay*/scripts/relay.js" 2>/dev/null | sort -V | tail -1)
node "$SR" init|status|next|handoff|skip|milestone M2|complete
node "$SR" new "<目标>" --name x        # 变更包+澄清（成体系需求必走）
node "$SR" approve proposal|plan        # 门禁放行（须用户明确同意）
node "$SR" note "发现（带证据）"        # 追加 findings
node "$SR" task add|list|done|blocked|todo|claim|verify   # 任务账本
node "$SR" next-task                    # 下一个可执行任务
node "$SR" phase add|done|list          # 阶段（有账本时等价 task）
node "$SR" migrate                      # 旧 PLAN.md → plan.json（一次性）
node "$SR" run --max 8                  # 无人值守执行闭环
node "$SR" digest                       # 打印轻量锚点（无钩子宿主可用）
```

- `init` 初始化计划（`/relay init` 同效）；`skip` 声明本会话与计划无关；
- 关闭结束拦截：`state.json` 中 `strict_stop: false`。

## 边界

- `.relay/` 建议纳入版本库（团队可见的接力资产）；个人不想入库就 gitignore。
- 交接文档是给「新会话的自己」看的：宁可具体到命令，不要写形容词。
- 任务账本是给执行器看的：状态以 plan.json 为准，别只改 PLAN.md 的复选框。
