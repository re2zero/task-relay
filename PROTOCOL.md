# 会话接力协议（Session Relay Protocol）

随 session-relay 0.12.0（node 单运行时，内核 `ts/src/relay.ts` + `ts/src/relay_core/`）。

宿主中立的长任务「规划 → 自动完成 → 接力」规范。任何「能读项目内 Markdown、能执行命令」的编码智能体都可以实现本协议；宿主专属的自动化（钩子注入、斜杠命令、MCP 工具面、代码级拉链）只是增强，缺省时协议靠模型自律照常运转。

## 0. 要解决的问题

调查/需求之后的多步长任务，常超出单个会话的上下文。被动压缩会稀释细节、丢决策；靠聊天记忆续作必然失真。本协议把「该记住的」落成项目内文件，让任何新会话无损接手；把「该做完的」落成任务账本，让无人值守的执行闭环有据可依。

## 1. 需求分级与门禁（开工前先定路线）

- **快速路径**：一句话小修（≤3 个任务、改动路径清晰、无架构取舍）——直接 `relay.js task add` 建账开干（直接建账视为已过双门，账本 `origin:"fast-path"` 留痕）。
- **完整路径**：成体系需求（多任务/多里程碑/架构取舍/新功能面/目标含糊）必须走变更包流程——对齐 openspec 的 proposal→review→execute：
  `relay.js new "<目标>"` 建立变更包（`.relay/spec/<name>/` proposal/design/tasks 三件套 + `CONSTITUTION.md`，阶段 clarify、双门 pending）→ 澄清问题逐条与用户对齐、答案写进 proposal.md → **门 1**：`relay.js approve proposal`（clarify→design）→ 写 design.md + `task add` 建计划、`task lint` 核对 → **门 2**：`relay.js approve plan`（design/plan→execute，要求 lint 零 error、账本非空）→ 才可领取/执行/无人值守。
- **门禁是代码约束不是建议**：账本停在 clarify/design/plan（门 2 未过）时，`task claim` / `next-task` / `run` / `watchdog` 一律拒绝（run 退出码 6）。approve 必须用户在场明确同意；无人值守会话内（`RELAY_HEADLESS=1`/`RELAY_NO_AUTO=1`）脚本直接拒绝放行。
- 阶段机：`clarify --approve proposal--> design --首次 task add--> plan --approve plan--> execute --任务全 done--> wrap --complete--> done`。

## 2. 文件契约（项目根下 `.relay/`）

| 文件 | 层 | 职责 |
|---|---|---|
| `PLAN.md` | 计划（人读） | 散文真相源：目标与范围、决策与死路（追加式）、当前焦点/下一步精确动作；「里程碑/阶段拆解」两段在有任务账本时由命令渲染 |
| `plan.json` | 计划（机读） | 任务真相：任务 id/标题/状态（todo|doing|done|blocked|failed）、依赖、验收命令（shell 或 manual）、交付/清理、认领租约、崩溃/审计/重试计数、`budget`（轮次与重启预算）、`stage`/`gates`（门禁）、`constitution`。由 `task/verify/run/watchdog` 命令维护 |
| `findings.md` | 证据 | append-only 的发现/结论/错误与解法/命令输出摘要，带日期+里程碑+会话号 |
| `state.json` | 账本 | 机读会话账本：会话编号/session_id/交接文档路径/状态；`strict_stop`、`current_milestone`、自动接力开关、注入节流记忆、`last_wakeup`（哪条通道响应了自动接力，可审计） |
| `journal/HANDOFF-NNN.md` | 协议 | 每会话一篇的链式交接文档，编号递增，最新为准 |
| `runs.jsonl` | 执行 | 无人值守执行器逐轮日志（轮次/任务/退出码/耗时；审计轮带 `kind:"audit"` 与结论） |
| `config.json` | 配置 | 项目级可调项（人维护，缺失/损坏按空配置）：`runner.round_timeout_secs/round_idle_timeout_secs/backoff_secs/agent_cmd/health_patterns`、`watchdog.heartbeat_stale_secs/sleep_skip_secs/check_interval_secs/launch_args/service_path`、`audit.enabled/max_rounds`、`relay.next_task_mode`、`guard.extra_rules/exempt/tools`、`board.scan_roots/scan_depth` |
| `heartbeat` | 执行 | L2 判据：runner 每轮与交互钩子 touch mtime；超龄且链锁空闲即视为链死 |
| `chain.lock` | 执行 | 链锁：同一项目同时只允许一条 runner 链 |
| `ALERT.md` | 告警 | 连续重启仍无进展时由 watchdog 写入；人工修复后 `watchdog reset` 清除 |
| `board.md` / `board.html` / `board.json` | 投影 | 只读看板（任务/门禁/轮次/审计/告警），脚本侧自动刷新，模型永不手改。Hub HTTP 白名单（127.0.0.1）：`/board.html`、`/hub.json`、`/board.json?p=`、`GET /api/models`、`POST /api/model/select`（无头模型切换，写全局 defaultModelSelection，自动备份）、`GET /api/task/<id>`（任务详情：提示词/日志尾/轮次线）、`GET /api/journal`、`POST /api/task/<id>/reset`（一键重开）、`POST /api/chain/reset`（清障重启，锁新鲜拒绝）、`POST /api/stop`、`POST /api/unregister` |
| `audit/<T#>-N.md` | 审计 | 审计轮结论，首行 `PASS`/`FAIL`（手动 `relay.js audit T#` 可重审） |
| `spec/<name>/` | 变更包 | proposal/design/tasks 三件套（`new` 创建）；`archive/` 归档已完成计划 |

`.relay/` 建议纳入版本库（团队可见的接力资产）；个人项目可 gitignore，运行时产物（state.json/runs.jsonl/board.*）可单独忽略。

三层各有不可替代的粒度：**计划**定方向（会变但慢）、**证据**记事实（只增不改）、**交接**给下一个会话（每次会话一篇、可摘要）。任何一层缺失都会让信息在压缩时失真。任务账本（plan.json）是计划的机读投影：没有它协议照常运转（PLAN.md 刮取路径），有了它才有可能无人值守闭环（验收可执行、下一个任务可机选）。

## 3. 会话节拍

**节拍 0（需求分级）**：新需求先分级——小修走快速路径直接建账；成体系需求走完整路径（§1 门禁流程）。判断拿不准就问用户一句，不要默默选快速路径。

1. **开场**：有账本则读 `PLAN.md` + 最新 HANDOFF；有钩子注入的宿主会自动送达简报。
2. **工作中**：完成阶段/里程碑、做出关键决策、走入死路、解决错误 → **立即**落盘，不攒到会话末尾。落盘三件：`findings.md` 追加一条（`note "…"`）、任务勾账本（`task done/verify`）、PLAN.md 勾里程碑。
3. **收尾（交接三步，必做）**：
   1. 更新 PLAN.md：勾里程碑、刷新「当前焦点/下一步精确动作」；
   2. 写 `journal/HANDOFF-NNN.md`（编号 = 上一会话 +1；**写入前先用 git status/diff 或重跑关键命令验证，禁止凭记忆写结论**）；
   3. 登记：`relay.js handoff`——auto_relay 开启时**脚本直接拉起无人值守接力链**（代码级拉链；`RELAY_NO_SPAWN=1` 可关闭），输出「链已拉起」即收尾。
4. **接力**：新会话读上一份 HANDOFF → （有能力时）调宿主的跨会话上下文工具拉取上一会话尾部 → 三行内汇报「上次到哪、本次做什么、第一个动作」→ 直接续作，不重新调查已定事项。

## 3.5 磁盘工作记忆与注入节流

上下文窗口是易失内存，文件是持久磁盘。三条纪律：

1. **两步落盘**：每 2 次探索/检索（读文件、跑命令、查文档）就把关键发现追加进 `findings.md`，多模态与长输出尤其如此。
2. **错误必记**：失败的尝试、放弃的理由、踩过的坑进 findings 或 PLAN 的「决策与死路」，防止下个会话重蹈覆辙。
3. **决策前先读**：重要取舍前重读 PLAN 的当前焦点与阶段，把目标拉回注意力窗口。

注入节流（适用于有 `UserPromptSubmit` 能力的宿主）：

- 只在锚点内容变化时注入（里程碑、未完成任务、最近 3 条发现）；
- 内容未变则静默，连续 5 轮后强制重锚一次，避免"每轮复述计划"烧 context；
- 压缩后（`PreCompact` 或 `SessionStart(compact)`）清空节流记忆，强制重锚。

## 3.6 无人值守执行（`relay.js run`）

- **一轮**：锁内回收过期租约 → 门禁校验（未过门 2 拒跑，rc=6）→ 依赖解析认领（`--lanes N` 可并行派 N 个）→ 起宿主无头会话（提示词走 env，不进命令行）→ 轮后执行 shell 验收 → 锁内结算 → 刷新看板 → 记 `budget.used_rounds` → 判熔断。
- **结算**：验收通过 → `done`；失败 → `failed`（自动重试 ≤2 次）；手动验收未确认 → 释放回 `todo`。`audit.enabled` 时通过验收的任务再起独立审计会话，`PASS` → `done`，`FAIL` → `todo` 并注入意见，超过 `audit.max_rounds`（缺省 2）→ `blocked` + ALERT。
- **退出码**：`0` 完成 · `2` 最大轮数 · `3` 连续无进展 · `4` 链锁被占 · `5` 预算熔断 · `6` 门禁未过（阶段 clarify/design/plan）。
- **L1 自愈（轮超时双判据）**：主判据为无进展超时（`runner.round_idle_timeout_secs`，缺省 900s）——进程组 CPU 零增长判僵尸（权限卡死/挂死），轮长本应由上下文容量决定；总时长安全网 `runner.round_timeout_secs`（缺省 7200s）只防「一直在动但绕圈」。超时杀进程组，超时/负返回码计崩溃（单任务 >2 次 → blocked），连续崩溃退避（`runner.backoff_secs`，缺省 30/120/300 秒）；崩溃轮不推进 stall 熔断。
- **预算**：`budget.max_rounds`（缺省 40）与 `budget.used_rounds` 在账本内跨链持久；`budget.max_restarts`（缺省 3）与 `used_restarts` 由 watchdog 维护。
- **隔离**：子会话注入 `RELAY_NO_AUTO=1`（排程权归 runner）与 `RELAY_HEADLESS=1`（简报按无头能力降级）；写操作仍经宿主权限闸。

## 3.7 L2 监护人（`relay.js watchdog`）

- **确定性判据**（同时成立才拉链）：计划未完（有任务且非全 done、无退出标记、state 非 done）&& 门禁已过 && `chain.lock` 空闲 && `heartbeat` mtime 超龄（`watchdog.heartbeat_stale_secs`，缺省 600s；缺失视为无限超龄）。
- **动作**：`check` 拉起 `watchdog.launch_args`（缺省 `run --max 8`，nohup 语义、日志进 `.relay/watchdog.log`）；每次拉链 `budget.used_restarts+1`，任务状态有进展则清零；无进展达 `budget.max_restarts` → 写 `ALERT.md` 停手（幂等）。`watchdog reset` 供人工修复后清账。
- **休眠免疫**：`/proc/uptime` 增量显著小于墙钟增量 → 本轮跳过判定（避免睡眠唤醒误判链死）。
- **安装**：systemd user timer（`check_interval_secs` 缺省 300s）+ linger 提示；unit 带 `Environment=PATH=`（自动探测 node 目录）保证无头预设可执行。无 systemd 时只打印 crontab 行，**需人工添加**。
- **观测**：交互会话的钩子也 touch 心跳——有人用项目时 watchdog 不抢拉链；`status` 汇总心跳/链锁/重启计数/ALERT/定时器。

## 4. 上下文阈值规则

- 出现压缩预警，或判断剩余上下文不足以再完成一个完整里程碑：**立即交接三步**；auto_relay 开启的宿主由脚本自动续链（代码级拉链），否则请用户开新会话接力。
- 被自动压缩后：核对压缩前进展是否已落盘，漏的补进 HANDOFF。
- 无人值守：`relay.js run --max 8` 逐轮开无头会话；`PLAN.md` 顶部出现 `<!-- RELAY:EXIT -->`（精确 HTML 注释形式）或 `state.json` `status=done` 即停。

## 5. HANDOFF 模板

```markdown
# HANDOFF-00N（会话 #N → 会话 #N+1）
会话：<session_id>  日期：<date>  基线：<git commit 或工作区状态>

## 一句话状态
## 已完成（含证据：文件、commit、测试输出——写前先验证）
## 关键决策与死路（定了什么/为什么；试过什么/为何放弃）
## 下一步精确动作（文件/命令/行号级别，新会话可直接执行）
## 风险与阻塞
## 上下文指针（关键文件、外部链接、相关会话 id）
```

## 6. 通道铁律（自动接力）

- **无人值守续链一律走无头链 `relay.js run`**（`--mode yolo --surface terminal` 全权免授权）；0.12.0 起由 CLI 代码级拉链（handoff 时脚本直接 spawn），不依赖会话内模型照文案执行。
- **不要用宿主调度器（CronCreate 等）自续链**：实证（2026-10-27，ZCode 0.17.0）自动化开出的会话无权再排程（"already belongs to a scheduled task"），且 prompt 会以 `delivery=queue` 塞回属主会话——这正是旧版「有时定时触发、有时同会话接着跑」抖动的根源。
- **session-tool 界面会话（CreateSession）仅看管辅助**：必向用户弹权限确认，自动接力不选它。
- `state.json` 的 `last_wakeup` 记录哪条通道响应了唤醒（handoff-chain / already-running / session-start / stop-chain-active），事后可审计。

## 7. 宿主集成点（适配器实现的四件事）

| 集成点 | 作用 | 缺省降级 |
|---|---|---|
| 开场注入 | 新会话（含压缩后）自动注入接力简报 | 模型按节拍自查 |
| 提示锚点 | 每轮用户提交时按节流注入轻量锚点（任务/阶段+最近发现） | `relay.js digest` 手动前置 |
| 收尾拦截 | 会话结束未交接时分级提示：上下文充裕先继续推进，将满才交接；交接后链没起来才拦回（文案只给无头链指令；链活着不拦） | 靠模型自律 + 用户说「交接」 |
| 接力命令 | `/relay next` 等一键操作 | 直接说「接力」 |
| 代码级拉链 | handoff 登记时直接 spawn `run --max 8`（`RELAY_NO_SPAWN=1` 关闭） | 指引文案回退 |
| 无头链 | 无人值守执行闭环：认领→执行→验收→熔断 | 仅手动逐会话 |
| 权限策略闸 | `PreToolUse`/`PermissionRequest` → `hook pre-tool|permission`，命中不可逆操作确定性 deny | 靠宿主权限模式 |
| L2 监护人 | 宿主无关：systemd user timer / cron 周期跑 `watchdog check`，链死自动拉起 | 人工重跑 `run` |
| MCP 工具面（仅 ZCode 插件） | 13 个 relay_* 结构化工具（status/next_task[+mode]/new/approve/task_add/task_claim/task_verify/task_set/task_reset/chain_reset/note/handoff/digest），壳出 relay.js；工具被调即自报注册到看板并幂等拉起看板守护 | Bash 直调 relay.js |

**开新会话贴接力提示词的能力（`schedule_mode`）是适配器能力表的一等字段**：

| 取值 | 含义 | 现有宿主 |
|---|---|---|
| `headless` | 无头 CLI 可带提示词开新会话（`headless_cmd` 模板）；0.12.0 起代码级拉链是主通道 | ZCode、Claude Code、BitFun |
| `manual` | 无可编程通道，只能请用户开新会话说「接力」 | pi / omp（`pi -p` 未确认）、universal |

（cron-tool 档已删：ZCode CronCreate 自续链实证封死，见 §6。）

集成点的实现方式因宿主能力而异，事件名统一映射到 `relay.js hook <session-start|user-prompt|compact|stop|pre-tool|post-tool|permission>`；一个事件只允许一个 owner，避免多套钩子在同一事件上互相消耗 block 配额。

**分层规则（0.6 起）**：宿主知识（事件名、stdin 字段、输出形状、能力）只存在于适配层的 `profile_<host>.mjs`（normalize 入站归一 / render 出站渲染 / 能力表）；内核零宿主知识，行为由能力表驱动降级。规范响应四种：`inject`（注入上下文）/ `block`（请求续跑）/ `deny`（权限闸拒绝）/ `none`（静默）。

详见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 8. 变更规则

- `state.json` 由 relay.js 维护；手改仅限 `strict_stop` 开关。
- `plan.json` 由 task/verify/run/watchdog 命令维护；认领租约过期自动回收，failed 任务自动重试上限 2 次；`budget`/`stage`/`gates`/`audit` 由命令结算，勿手改（人工调预算除外）。
- `config.json` 是人维护的项目配置；缺失/损坏按空配置处理，内置安全禁区（权限闸）与缺省参数照常生效。
- `heartbeat`/`chain.lock`/`watchdog.json` 是运行期信号，不纳入手工维护；`ALERT.md` 由 `watchdog reset` 清除。
- HANDOFF 编号只增不减；PLAN.md 的「决策与死路」只追加不删改；「里程碑/阶段拆解」两段在有任务账本时由命令渲染，勿手改。
- 协议本身的修改改本文件并同步各适配器 SKILL/片段。
