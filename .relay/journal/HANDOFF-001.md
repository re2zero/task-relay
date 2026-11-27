# HANDOFF-001（会话 #1 → 会话 #3）
会话：sess_df656b1b-6749-4718-a733-c584c929e6e2  日期：2026-11-27  基线：HEAD 9b95276 + 未提交工作区（波1/波2 全部改动）

> 说明：本计划用双 lane 跑波1/波2。本文件属会话 #1（lane1，T1/T2/T7/T8）；lane2 的会话 #2 已写 `HANDOFF-002.md`（T4 权限闸与 golden 修复）。两篇都要读，下一篇按账本会话号命名。

## 一句话状态
M1 波1+波2 收口：T1/T2/T4/T7/T8 全部 done，全量 88 测试绿、sync 一致、plan lint 0 错；下一步唯一可执行任务是 T3（runner L1 加固），T5/T6 依赖它。

## 已完成（含证据）

- **T1 账本 v2**（`core/relay_core/plan.py`、`core/relay_core/cli.py`、`tests/test_plan_v2.py`）
  - `migrate_doc`：v1→v2 幂等补字段，旧账本视为 execute+双 approved；显式 pending 不被覆盖。
  - 任务新字段：`deliver/cleanup/audit{status,notes,rounds}/crash_count`；`task add --deliver/--cleanup`。
  - `task lint`：ID 重复/未知依赖/自依赖/依赖环为 error（退出非零）；无验收/交付路径交集/粒度/重复项为 warn。
  - 修复 0.7.0 重复 `--depends` 覆盖 bug（累积+保序去重）。
  - 验收：`python3 -m unittest tests.test_plan_v2 -v` → 11 OK；`python3 core/relay.py task lint` → 0 错 0 警。仓库账本已迁移 v2，`spec` 置 `.relay/spec/v1-autopilot/`。
- **死锁修复（T1 首跑实测）**：`task verify` 原先持 `plan.json.lock` 执行验收命令，T1 验收内嵌 `relay.py task lint` 触发 flock 自锁死。已改为命令锁外执行、结果回锁内落账；`runner._settle_task` 同改；回归测试 `test_verify_command_may_call_relay_itself`。
- **T2 变更包+门禁**（新增 `core/relay_core/spec.py`、`core/relay_core/constitution.py`，`tests/test_spec.py`）
  - `new "<目标>" [--name x]`：建 `.relay/spec/<name>/{proposal,design,tasks}.md`、宪法、账本（stage=clarify、双门 pending）；不覆盖已有文件；无 state 时自动 init。
  - `approve proposal|plan`：严格状态机 `clarify→design→plan→execute→wrap→done`；首次 `task add` 自动 design→plan；门2 要求账本非空且 lint 零 error；**无人值守会话（RELAY_HEADLESS/RELAY_NO_AUTO）拒绝 approve**。
  - `archive`：任务全 done 后归档到 `.relay/archive/<date>-<plan>/`；`complete` 同步 stage=done。
  - `/relay new|approve|archive` 已写入 zcode/claude 适配器 command 文档。
  - 验收：`python3 -m unittest tests.test_spec -v` → 10 OK。
- **T7 看板**（新增 `core/relay_core/board.py`，`tests/test_board.py`）
  - `board.render()` 双输出 `.relay/board.md` + 单文件内联 CSS 的 `board.html`；投影任务/阶段/门禁/轮次/审计/ALERT/心跳；HTML 全量转义；`refresh()` 吞异常不阻断主流程。
  - 接线：`cmd_new/approve/archive`、`task verify`、`task done/todo/blocked`、runner 每轮结算后。
  - 验收：`python3 -m unittest tests.test_board -v` → 4 OK。
- **T8 session-tool 通道**（新增 `core/relay_core/sessiontool.py`，`tests/test_sessiontool.py`）
  - `capabilities.DEFAULTS.session_tool=False`；zcode profile 置 True；运行期 `available()` 在 RELAY_HEADLESS/RELAY_NO_AUTO 下为 False。
  - `handoff_guide/stop_guide` 文案含三元组铁律：kind+projectId+sourceServerId **逐字重放**、CreateSession、WaitSessions、结论落盘、失败降级无头链/人工。
  - `brief.auto_relay_notice` 交互会话追加驾驶舱指引；`broken_chain_text` 交互会话优先 session-tool 指引，无头保持原文案（generic golden 不变）。
  - 验收：`python3 -m unittest tests.test_sessiontool -v` → 9 OK；`bash tools/sync-core.sh --check` 绿。
- **多 lane 交接修正**：`state.last_done_session` 改按 `ended` 取最新（原按列表顺序会选到旧 lane 的交接）；`tests/test_state.py` 2 项。
- **全量回归**：`python3 -m unittest discover tests` → **88 tests OK**；`bash tools/sync-core.sh --check` → 一致；`relay.py task lint` → 0 错 0 警。

## 关键决策与死路

- **verify 不得在账本锁内跑**：验收命令可能回调 `relay.py`（`task lint`/`task list`），flock 同进程再取锁必死。任何新增的“结算后动作”都遵守：先读快照 → 锁外执行 → 回锁内落账。
- **T7/T8 串行**：两者都改 `cli.py`/`relay.py` 命令表；按规划期文件域纪律由 lane1 串行持有完成，冲突已解除。后续波次按同样纪律：同文件任务串 depends 或同会话串行。
- **门禁必须人工**：`approve` 在无头/runner 会话直接拒绝；门2 先 lint 后放行。审计轮（T5）不要绕过这两道。
- **P0-7 结论**：ZCode 0.18.0 没有项目级权限策略配置文件；权限入口只有 CLI `--mode`（headless `--prompt` 缺省 yolo）或会话内 `/mode`，项目偏好持久化在本机 sqlite，不可版本化。权限安全靠 T4 的 PreToolUse/PermissionRequest 钩子兜底；文档/ALERT 文案不要再写“项目权限配置文件”。
- **看板/审计是投影**：模型只读取，不手改 `board.*` / `audit/*`；刷新只经脚本触发。
- **失败路径**：曾尝试在锁内直接跑 verify（死锁）；曾按会话列表顺序取最新交接（多 lane 选错）。两处都已修，勿回退。

## 下一步精确动作

1. 先读本文件与 `HANDOFF-002.md`，再 `python3 core/relay.py next-task`；当前应返回 **T3**。
2. 领取：`python3 core/relay.py task claim T3`（CAS 防抢）。
3. 实施 T3（设计 `design.md` §4）：改 `core/relay_core/runner.py` —— 轮级超时（`proc.wait(timeout=…)`，默认 30m、`config.json` 可覆盖；超时 kill 进程组并记 `exit:"timeout"`）、崩溃计数 `crash_count` 与 stall 熔断分离（退避 30s→2m→5m，>2 次置 blocked+绕行）、每轮心跳 `touch .relay/heartbeat`、预算熔断 `budget.max_rounds` 优先于 stall 判定。新增 `tests/test_runner_guard.py`（验收命令已挂在账本：`python3 -m unittest tests.test_runner_guard -v 2>&1 | tail -3`）。
4. 保留本波新增的 `board.refresh()` 与锁外 `_settle_task` 结构；改完 `task verify T3`。
5. T3 过后按波3：T5 审计轮 ‖ T6 watchdog（都依赖 T3），再 T9（测试横切+golden 重生成）→ T10（relay-lab E2E+README/PROTOCOL）。

## 风险与阻塞

- **工作区未提交**：HEAD 仍是 9b95276，波1/波2 改动全部在工作区（含 lane2 的 guard/hooks/golden 修复）。不要 `git reset/checkout`；提交由公子决定（push 须明示）。
- **runner.py 是 T3 主战场**：本波只加了 `board.refresh()` 与 `_settle_task` 锁外结构，T3 重写时务必保留。
- **黄金回放**：lane2 已修日期归一（`<DATE>`）与 `RELAY_NO_AUTO` 污染，当前 `test_replay` 绿；T3/T5/T6 若改文案须重生成 golden 并说明。
- **`task verify` 语义**：手动验收任务 verify 会拒绝并提示 `task done`；runner 结算会把未确认手动验收释放回 todo（不无限重试靠 attempts/lease）。
- **T9 前不要扩大 lanes**：T3 未合入前 runner 无轮超时，长任务可能挂住整链。
- **`.relay/` 未纳入 git**（当前 untracked）；是否入库由公子定，交接文件先按仓库内文件用。

## 上下文指针

- 方案/设计/任务：`.relay/spec/v1-autopilot/{proposal,design,tasks}.md`（design §4 runner、§6 session-tool、§8 测试矩阵、§9 波次）。
- 任务真相：`.relay/plan.json`（v2，stage=execute，双门 approved）；人读视图：`.relay/PLAN.md`。
- 宪法：`.relay/CONSTITUTION.md`（12 条；T5 审计清单来源）。
- 发现层：`.relay/findings.md`（P0-7、golden 漂移、死锁、文件域冲突均有落盘）。
- 隔壁交接：`.relay/journal/HANDOFF-002.md`（会话 #2 / lane2：T4 权限闸实证与 golden 修复）。
- 新模块：`core/relay_core/{spec,constitution,board,sessiontool}.py`；测试：`tests/test_{plan_v2,spec,board,sessiontool,state}.py`。
- 固定事实：ZCode 0.18.0 无头 `-p` 缺省 yolo；`--mode build|edit|plan|yolo|guarded`；session-tool 三元组须逐字重放，缺 `sourceServerId` 报 “Target is outside the trusted scope”。
