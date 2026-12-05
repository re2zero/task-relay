---
description: 会话接力控制台：init 初始化 / new 变更包与门禁 / approve 放行门1|门2 / archive 归档 / board 看板 / next 接力续作 / status 状态 / task 任务账本 / next-task 下一任务 / handoff 登记交接 / skip 跳过本会话 / auto 自动接力开关 / migrate 生成任务账本 / run 无人值守 / watchdog 监护人 / milestone 设里程碑 / complete 完成
argument-hint: "[init|new \"目标\" [--name x]|approve proposal|plan|archive|board|next|status|task|next-task|handoff|skip|auto [on|off|delay N]|migrate|run|milestone M2|complete]"
---

# 会话接力 /relay

本会话若有 `relay_*` MCP 工具（见会话工具列表，如 `relay_status` / `relay_next_task` / `relay_new` / `relay_approve` / `relay_task_add` / `relay_task_claim` / `relay_task_verify` / `relay_task_set` / `relay_note` / `relay_handoff` / `relay_digest`），对应子命令**优先调工具**（免下面的 find 定位）；`run` / `board` / `audit` / `migrate` / `watchdog` 等其余子命令仍走 Bash。无 MCP 工具（无头 / CLI / 其他宿主）照旧全程 Bash。

先定位脚本（取**版本号**最大，即最新版本——`sort -V` 防字典序翻车，如 0.9.x > 0.10.x）：

```bash
SR=$(find ~/.zcode/cli/plugins/cache -path "*session-relay*/scripts/relay.js" 2>/dev/null | sort -V | tail -1)
echo "$SR"
```

【本次子命令与参数】`$ARGUMENTS`

若上一行的值为空、或仍是字面 `$ARGUMENTS`（宿主未替换），视作 `status`。

分发规则（两级）：
1. **语法分发**：第一个词恰为上列子命令时，取其余作参数，严格按下列分发执行；
2. **语义兜底**：整句是自然语言意图（如「开始实施任务」「打开看板」「交接收尾」「建个计划做XX」「规划一下」「做个新需求」）时，不硬拆子命令，按语义映射到最贴近的子命令执行——开工/领任务→`next-task`+`task claim`；看板→`board`；交接→`handoff`；**规划/建计划/新需求/做个方案→`new`（先澄清再实施，不要直接开干）**；初始化→`init`；查状态→`status`；无人值守→`run`。映射存在歧义时先向用户确认一句再执行，不要静默猜测。

- **init**：运行 `node "$SR" init <项目名>`；随后把生成的 `.relay/PLAN.md` 模板与用户确认：填实目标、里程碑（M1..Mn，每项带可检验验收标准）、当前焦点；再把里程碑落成任务：`node "$SR" task add "…" --verify "可执行验收命令"`（给不出验收命令就手动验收）。若用户描述了需求，直接代填再请其确认。
- **new**：运行 `node "$SR" new "<目标>" [--name 变更包名]`（有 MCP 工具则调 `relay_new`），建立 `.relay/spec/<plan>/` 三件套（proposal/design/tasks）与 `CONSTITUTION.md`，阶段 clarify、双门 pending；把输出的澄清问题清单转给用户/逐条作答——**逐条澄清完才允许进设计，未过门 2 禁止领取/执行/无人值守（脚本会拒）**。已有进行中账本时必须 `--force`（先提示弃用风险）。
- **approve**：运行 `node "$SR" approve proposal|plan`（有 MCP 工具则调 `relay_approve`）；proposal=门1（clarify→design），plan=门2（design/plan→execute，先跑 `task lint` 且零 error、账本非空）。**门禁放行必须用户在场明确同意——用户说「批准/同意/可以」后才能代调，用户未表态就调用是违规**；无人值守会话内脚本会拒绝。
- **archive**：全任务 done 后运行 `node "$SR" archive`，把 PLAN/账本/宪法/变更包/交接归档到 `.relay/archive/<date>-<plan>/`。
- **board**：运行 `node "$SR" board start`——守护化启动 Hub 看板（自动发现本机所有带 .relay 的项目：总览墙 + `?p=项目名` 切换 + 泳道 kanban + 任务详情抽屉 + 轮次预算/心跳/watchdog 健康块），把返回的【总览 URL】和【本项目 URL】以 markdown 链接贴进会话供公子点击；`board stop` 停止守护（complete 收尾后提醒公子收看板）；`board status` 查存活。看板是账本的只读投影，结算/门禁/阶段变化自动反映，模型永不直接编辑。
- **next**（接力入口）：运行 `node "$SR" next` 获取简报 → 读简报指到的最新 `HANDOFF-*.md` 全文 → 调 `ReadSessionContext` 工具（`strategy="handoff"`，`sessionId` 取交接文档/账本里上一会话的 id）拉取上一会话上下文 → 向用户用不超过三行汇报「上次到哪、本次做什么、第一个动作」→ 有任务账本先 `node "$SR" next-task --mode local` 领任务并 `task claim`，直接按「下一步精确动作」开干（不带 --mode 时缺省转无头链——交互会话就地实施一律显式 `--mode local`），不重新调查已定事项。
- **task**：`node "$SR" task <add|list|lint|done|blocked|todo|claim|verify> …`；`add` 支持 `--verify/--depends/--deliver/--cleanup`，`lint` 是门2 前的规划期静态检查（依赖环/未知依赖/交付路径交集/粒度）。用法见技能「任务账本」节，把结果简报给用户。
- **next-task**：运行 `node "$SR" next-task [--mode headless|local]`。缺省（headless）把任务转无人值守链执行并返回确认——**当前会话不要实施**；`--mode local` 才返回领取指引，按输出领取（`task claim`）并直接开工。
- **status**：运行 `node "$SR" status`，把账本、任务进度与当前焦点简报给用户。
- **handoff**：确认 `.relay/journal/HANDOFF-*.md` 已按 session-relay 技能的模板写好（未写则先按交接三步补齐），再运行 `node "$SR" handoff` 登记。auto_relay 开启时**脚本会直接拉起无人值守接力链**：输出「接力链已拉起（pid=N）」或「接力链已在运行」即确认收尾——告知用户本会话可以关闭，**不要重复拉链、不要调 CronCreate/排程工具**（旧版 cron 自续链已废弃：自动化会话无权再排程，prompt 会塞回当前会话）；仅当输出含【自动接力】指引（代码拉链失败回退）时才按指引手动拉链。
- **skip**：运行 `node "$SR" skip`，告知本会话已与计划解绑。
- **auto**：运行 `node "$SR" auto [on|off|delay N]`（无参数查看状态），向用户确认；off 表示交接后需手动开新会话接力。
- **migrate**：运行 `node "$SR" migrate`，把旧版 PLAN.md 的里程碑/阶段转成 plan.json 任务账本，并向用户展示 `task list`。
- **run**：运行 `node "$SR" run --max 8`（无人值守执行闭环），告知用户退出条件与日志位置（`.relay/runs.jsonl`）。
- **watchdog**：`node "$SR" watchdog install|uninstall|status|check|reset`。install 装 systemd user timer（5min，无 systemd 打印 crontab 行）；check 是单次判据（计划未完 && 链锁空闲 && 心跳超龄 → 拉链，连续重启无进展超 `budget.max_restarts` → 写 `.relay/ALERT.md` 停手）；reset 在人工修复后清 ALERT 与重启计数。把安装结果与 ALERT 状态告知用户。
- **milestone**：运行 `node "$SR" milestone <M#>`，并同步刷新 PLAN.md 的「当前焦点」。
- **complete**：运行 `node "$SR" complete`，并在 `.relay/PLAN.md` 顶部写入 `<!-- RELAY:EXIT -->`（无人值守链据此停止）。

找不到脚本时：按 session-relay 技能的文件契约直接用文件工具手写 `.relay/` 各文件，功能等价。
