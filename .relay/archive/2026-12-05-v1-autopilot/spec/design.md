# 技术设计：v1.0 无人值守交付流水线（autopilot）

> 读者：实施轮的接力会话。本文件是唯一技术蓝图；账本（plan.json）是任务真相。
> 平台实证与决策记录见 proposal.md；仓库分层见 PROTOCOL.md（Port/Adapter 不变）。

## 0. 架构总览

```
门1: proposal 审核（人工，/relay approve proposal）
  └─ 阶段0 澄清 → 阶段1 方案(design.md) → 阶段2 计划(tasks/账本+lint)
门2: plan 审核（人工，/relay approve plan）
  └─ 阶段3 实施（无人值守）：
       外环 L2 watchdog（systemd timer 5min）── 心跳超龄→重拉链；3 次不动→ALERT
       中环 runner 循环 ── L1: 轮超时/崩溃退避/预算熔断；结算: verify→审计→settle→cleanup→看板
       内环 无头会话 ── 认领→实施（scratch 纪律）→verify→审计轮打回或放行
       L3 session-tool 通道（交互接力链）：CreateSession 逐字重放 project 三元组
  └─ 阶段4 收尾：全 done → 汇总报告 + 归档 archive/<date>-<plan>/ + 看板终态
```

设计铁律：**判定用确定性信号（心跳 mtime、exit code、账本字段、审计结论文件），不用模型自述**；看板是账本投影；模型永不直接编辑 board.*/audit 结论。

## 1. .relay 目录布局 v2（增量）

```
.relay/
├── PLAN.md  plan.json(v2)  state.json      # 现有
├── CONSTITUTION.md        # 新：项目宪法（验收标准/禁区/规约），一次制定多计划复用
├── config.json            # 新：本地配置（guard 白名单、阈值覆盖；缺省内置于 relay_core）
├── spec/<plan-name>/{proposal,design,tasks}.md   # 新：变更包（门禁材料）
├── work/<task-id>/        # 新：任务 scratch 中间产物（gitignore）
├── audit/<task-id>-N.md   # 新：审计轮结论（PASS|FAIL + 意见清单）
├── board.md  board.html   # 新：看板（渲染器输出）
├── heartbeat              # 新：钩子 touch 的心跳文件（mtime 即信号）
├── ALERT.md               # 新：watchdog 告警（存在即人工介入信号）
├── watchdog.log  runs.jsonl  journal/  archive/<date>-<plan>/  chain.lock
```

## 2. plan.json schema v2

顶层增量：`"version": 2`、`"stage": "clarify|design|plan|execute|wrap|done"`、
`"gates": {"proposal": "pending|approved", "plan": "pending|approved"}`、
`"constitution": ".relay/CONSTITUTION.md"`、`"spec": ".relay/spec/<plan-name>/"`、
`"budget": {"max_rounds": 40, "max_restarts": 3}`（watchdog 拉起计数也入 budget）。

任务增量字段：`"deliver": [路径...]`（交付产物，`task add --deliver`）、
`"cleanup": "shell 命令|null"`（默认 `rm -rf .relay/work/<id>/`）、
`"audit": {"status": "none|pending|pass|fail", "notes": "", "rounds": 0}`、
`"crash_count": 0`（崩溃重试计数，与 stall 熔断分离）。
迁移：`migrate` 兼容 v1（缺省字段补零值；旧账本无 stage 视为 execute+双 approved，行为不回退）。

## 3. 新模块（core/relay_core/，纯 stdlib，cp -r 同步纪律不变）

- **spec.py**：`cmd_new`（建变更包+引导澄清问题清单）、`cmd_approve gate`（门禁放行+stage 推进）、
  `cmd_archive`（全 done 后归档）。模板内置（proposal/design/tasks 三件套骨架+澄清问题模板）。
- **constitution.py**：`load/render/ensure`——无宪法时 `/relay new` 引导生成；审计提示词由它生成对照清单。
- **guard.py**：`decide(tool, payload) -> None|"deny:reason"`——默认 deny 模式表：
  `rm -rf /`、`sudo rm`、`mkfs`、`dd if=`、`git push --force(-f)`、`git reset --hard`、`git clean -fd`、
  `> /dev/sd`、`shutdown/reboot`；`.relay/config.json` 可追加/豁免。纯正则，<50ms。
- **audit.py**：`build_prompt(task, constitution, git_dirty)`（审计提示词）、
  `settle(task, doc) -> pass|fail`（读 `.relay/audit/<id>-N.md` 首行 PASS/FAIL 判定+回写账本）。
- **watchdog.py**：`cmd_check`（单次：plan 未完 && chain.lock 可锁 && heartbeat 超龄 → nohup 拉链，经 chain.lock 天然防双链；
  budget.max_restarts 内重试，超限写 ALERT.md 停手）、`cmd_install/cmd_uninstall`（systemd user timer 5min +
  loginctl enable-linger 提示；无 systemd 退化 crontab 行）、`cmd_status`。
  **休眠免疫**：`/proc/uptime` 增量 < 墙钟增量（系统睡过）→ 本轮跳过判定。
- **board.py**：`render(relay_dir) -> (md, html)`——读 plan/state/runs/audit/watchdog.log；
  md 与 html 同数据双输出；html 单文件内联 CSS。**触发点全部在脚本侧**：runner 结算后、gate/stage 变化后、watchdog 动作后。
- **sessiontool.py**：不直调宿主工具（那是会话内模型的职责），只生成指引文案：
  `handoff_guide(caps)` / `stop_guide(caps)`——ToolSearch 加载 → ListProjects 拿三元组 → **逐字重放** →
  CreateSession(prompt=接力简报, model 可选) → WaitSessions 确认入列 → 提示可关本会话；失败降级 headless/manual。

## 4. runner 结算状态机（v2）

每轮每 lane：`proc.wait(timeout=轮超时, 默认 30m，config 可覆盖)` →
超时 kill(进程组) → 记 `exit:timeout` → **crash 计数**（退避 30s→2m→5m，同任务 crash>2 → blocked+绕行；
crash 与 stall 各自独立计数，crash 不进熔断）→ 正常退出则 `_settle_task`：
1. verify 命令真实执行：失败 → failed（重试≤2，现状保留）
2. verify 过 && 审计启用 && audit.status != pass → 起审计轮（独立无头会话，提示词=验收标准+constitution 清单+deliver 清单+git 裸文件），
   结论落 `audit/<id>-N.md`；`settle`：PASS → done；FAIL → 任务回 todo + notes 注入下轮开场简报；audit.rounds>2 → blocked+ALERT
3. done 结算尾巴（确定性脚本）：执行 cleanup 命令 → `git status --porcelain` 对比 deliver 报裸文件（裸文件进审计轮材料）
→ `_append_run` → `board.render` 落盘 → 心跳 touch。
轮循环尾部：预算熔断（rounds>budget.max_rounds → EXIT_BUDGET）优先于 stall 熔断判断。

## 5. 钩子接线 v2（hooks.json 增量）

| 事件 | 处理 | 要点 |
|---|---|---|
| PreToolUse（matcher `Bash`） | guard.decide | deny 时输出 JSON `{"decision":"deny","reason":...}` 或 exit 2；**必须 <50ms、timeoutMs 5000** |
| PermissionRequest | guard.decide（兜底第二闸） | 同上 |
| PostToolUseFailure | 遥测：追加 telemetry 计数（runs.jsonl 或独立 jsonl） | 失败分类喂看板/审计材料 |
| SessionStart/UserPromptSubmit/Stop | 现有逻辑 + `heartbeat touch` | 钩子内联同步：只 touch（1 个 os.utime），禁一切重活 |

坑位备忘（官方钩子文档）：仅 7 事件、无 PreCompact（用 SessionStart[compact]）、Stop 续命≤3 次、
JSON 输出严格 schema、matcher 大小写敏感正则、`async` 无效。

## 6. session-tool 通道要点（ZCode 4.0 实证约束）

- capabilities `schedule_mode` 增 `"session-tool"`；zcode profile 缺省链仍 headless，交互会话交接文案按能力分流。
- 文案铁律：project 三元组（kind+projectId+sourceServerId）**逐字重放 ListProjects 返回**，缺 sourceServerId 即
  "Target is outside the trusted scope"；WaitSessions 在本会话存活期内收割；**结论一律落盘**（cli 会话死后不可指挥）；
  app 会话默认确认权限模式——全自动场景由 L2 watchdog 与无头主链承担，session-tool 供交互驾驶舱。
- 模型钉定：CreateSession `model` 参数（ListModels 查 id）可选下发。

## 7. 命令面增量（/relay 与 relay.py）

`/relay new "<目标>"`（init+spec+constitution 引导+澄清清单→门1）· `/relay approve proposal|plan`（人工）·
`/relay go`（双门过后起链）/relay go 即 `run --lanes N` 包装 · `/relay board`（渲染+输出路径）·
`/relay watchdog install|uninstall|status` · `/relay audit <task>`（手动重审）· 现有命令全保留。

## 8. 测试矩阵

新单测：test_plan_v2（schema 迁移/新字段/lint：依赖环·路径交集·无 verify·粒度；**重复 --depends 累积**）、
test_spec（门禁状态机非法流转拒绝）、test_runner_guard（轮超时 kill/crash 退避/预算熔断/crash 与 stall 分离）、
test_audit（审计提示词/settle 判定/rounds 上限）、test_guard（模式表命中与豁免/性能<50ms）、
test_watchdog（判据组合/休眠免疫 mock uptime/ALERT）、test_board（渲染快照）、test_sessiontool（文案含三元组铁律）。
golden：新文案全部重生成（tools/make-golden.py），test_replay 回放守护。E2E：tests/e2e_pipeline.sh（relay-lab）。

## 9. 实施波次（lanes 建议）

- 波1（并行）：T1 账本 v2 ‖ T4 权限闸（无依赖）
- 波2（并行）：T2 spec ‖ T3 runner ‖ T7 看板 ‖ T8 session-tool（均只依赖 T1）
- 波3（并行）：T5 审计 ‖ T6 watchdog（依赖 T3）
- 波4：T9 测试横切（依赖 T2–T8）→ 波5：T10 E2E+文档
- 首枪验证（T1 实施内）：ZCode 项目默认权限配置入口（P0-7）——找到则文档化，找不到则 ALERT 文案指引公子手动设。

## 10. 已知限制（如实）

- 审计轮模型跟随 CLI 默认（deepseek-v4.1-flash）；0.18.0 `-p` 无 --model 旗标，待 CLI 支持后在 config.json 接 `audit_model`。
- 审计质量门自 T5 合入后生效；波1/波2 期间靠 verify + 门2 人工审 + T10 终审兜底。
- systemd 不在（容器/WSL1）退化 crontab；Windows 不在本版。
- 双 lane 模型直改 PLAN.md 散文段的竞态沿用 0.7.0 纪律（重读重写），T7 后看板不再有人工编辑路径。
