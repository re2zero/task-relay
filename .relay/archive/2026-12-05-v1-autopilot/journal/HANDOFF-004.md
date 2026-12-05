# HANDOFF-004（会话 #5 / lane1 第3轮 → 下一会话）
会话：sess_c59cd2b6-e154-445d-8a0d-7ce43f340993（lane1 第3轮）  日期：2026-11-28  基线：9b95276 + 工作区改动（全部 M1 改动仍未 commit）

## 一句话状态
T5 审计质量门已实现并 verify done（22 项新测试、全量 119 绿）；T6 watchdog 正由 lane2（会话 #4）执行中；T9/T10 待 T6 落地后由 runner 下一轮推进。**若下一会话是 lane2 的接续：直接读本文件末「T6 相关」+ `.relay/plan.json` 即可，T5 部分可跳过。**

## 已完成（含证据）

### T5 审计轮（本会话，新 `core/relay_core/audit.py` + `runner.py` 接线）
- **新模块 `core/relay_core/audit.py`**：
  - `build_prompt(task, constitution, git_dirty, round_no)`：审计提示词 = 验收标准（verify 命令可复跑）+ 宪法编号清单 + deliver 清单 + git 裸文件 + 上轮意见 + 结论格式（只审不改）。
  - 结论判定：`parse_conclusion` 只认首个非空行 `PASS`/`FAIL`（可带 `**`/`#`/小写/`PASS：…`），其余一律无有效结论；`read_conclusion` 读 `.relay/audit/<id>-N.md`。
  - `start_round`：锁内 `audit.rounds+1`、`status=pending`（轮次在起会话前落账，文件名以此为准）。
  - `apply(task, verdict, notes)`：PASS→`audit.status=pass`+任务 `done`；FAIL→`audit.status=fail`+`notes`（注入下轮简报）+任务回 `todo`；`rounds > audit.max_rounds`（缺省 2）→`blocked` + 追加 `.relay/ALERT.md`（含处置命令）。
  - `done_tail(task)`：设计 §4 第 3 步落地——cleanup 命令确定性执行（失败只告警），`git status --porcelain` 对比 deliver 报裸文件（`.relay/` 内部产物剔除）。
  - `cmd_audit`：`relay.py audit <T#>` 手动重审（忽略 `audit.enabled`，人工显式要求即跑），PASS 返回 0、FAIL 返回 1。
- **配置**：`.relay/config.json` 的 `audit.enabled`（缺省 **false**，保持既有行为，T10 写文档）与 `audit.max_rounds`（缺省 2）；坏值回退缺省。
- **runner 接线**（`_settle_task(task_id, tpl, agent, timeout, round_no)`）：verify 通过 && 审计启用 && `audit.status != pass` → 锁外起独立无头审计会话（`audit.run_session`，复用轮超时；`runs.jsonl` 记 `kind:"audit"`/`audit_round`/`verdict`），回锁内结算。**无结论/会话崩溃 = FAIL**（确定性）。审计轮随所在 runner 轮计入预算，不额外 `used_rounds`。
- **打回闭环**：`runner._launch` 在任务开场简报追加「上轮审计打回意见（必须逐条整改并自检）」，长度 `plan.clip 400`。
- **命令注册**：`audit` 直接在 `core/relay.py` 命令表注册（`audit.cmd_audit`），**未动 `cli.py`**（与 lane2 的 T6 文件域降冲突）。
- **测试**：新增 `tests/test_audit.py` 22 项（纯逻辑/配置回退/账本三分支/轮次上限+ALERT/git 裸文件/runner 集成：默认关闭、PASS、FAIL、3 轮 blocked、手动 CLI、提示词注入）。
- 验收：`python3 core/relay.py task verify T5` → done；`python3 -m unittest tests.test_audit` → 22 OK；全量 `python3 -m unittest discover tests` → **119 OK**；`bash tools/sync-core.sh --check` → 一致（注意：同步时含 lane2 正在写的 watchdog，见风险）。
- 账本：4 条 `note` 已落 `.relay/findings.md`；PLAN.md「当前焦点/决策与死路」已更新。

## 关键决策与死路
1. **审计默认关闭**：`audit.enabled` 缺省 false（HANDOFF-003 建议），T10 文档说明；本项目 `.relay/` 未建 config.json，故 T9/T10 默认不触发审计会话。要 dogfood 审计门：写 `{"audit": {"enabled": true}}` 到 `.relay/config.json`（模型/耗时风险见下）。
2. **上限语义**：`rounds` 在起会话前 +1；只在 FAIL 结算时判 `rounds > 2` → blocked。即第 1、2 次 FAIL 回 todo，第 3 次 FAIL 才 blocked；若第 3 轮 PASS 仍 `done`（PASS 优先）。
3. **审计会话无结论 = FAIL**，不重试同一轮（下一 worker 轮会重新起审计并继续累积 rounds）——避免基础设施抖动把任务无限吊住，超限后 ALERT 交人工。
4. **审计提示词 shell 安全**：提示词经 `RELAY_AGENT_CMD` 双引号模板拼进 shell，反引号/`$` 会命令替换（宪法条目本身带反引号）。`audit.run_session` 先 `_shell_safe`（去 `\`、`` ` ``→`'`、去 `$`、`"`→`'`）。**worker `runner._launch` 仍有同类风险**（任务标题/审计意见含元字符时），建议 T9/T10 统一改为安全注入（如 env 变量 + `"${VAR}"`）。
5. **done_tail 位置**：cleanup 只在任务最终 done 后执行；审计材料里的裸文件在审计前采样（不含 `.relay/` 内部产物），cleanup 失败不翻状态只告警。
6. **文件域并发**：T5/T6 同改 `core/relay.py` 命令表，行不重叠、串精确匹配 Edit 可共存（audit 146 行、watchdog 148 行）；**sync-core 会把对方半成品同步进适配器**，T9 必须终检 `--check`（本会话已同步过一次，含 lane2 在写的 watchdog/cli/engine/state）。

## 下一步精确动作
1. 若 T6 已 done：runner 下一轮会领 **T9**（依赖 T2–T8 全绿）。T9 要点：
   - `python3 -m unittest discover tests` 全绿（当前 119，T6 测试加入后应为 130+）；
   - golden 重生成 `python3 tools/make-golden.py`（T6 心跳钩子/文案若有响应变化必须重生成，`tests/test_replay.py` 回放守护）；
   - `bash tools/sync-core.sh --check` 终检（跨 lane 半成品）；
   - 顺手收口：`plan.run_verify` 的 `shell=True` + `| tail` 吞退出码（加 `set -o pipefail` 或直接跑命令）、`runner._launch` 提示词 shell 注入（见决策 4）、`tests/test_audit.py` 的 `_shell_safe` 单测已覆盖审计侧。
2. T9 后 **T10**：`tests/e2e_pipeline.sh`（relay-lab 全链）+ 杀链演练 + 权限闸演练 + README/PROTOCOL/ADAPTERS 更新；文档必须写清 `audit.enabled`/`audit.max_rounds`/`watchdog install` 与「审计模型跟随 CLI 默认」。
3. 若 T6 未 done：等 lane2（`runner-lane2-round3`）结算；T6 卡住看 `.relay/runs.jsonl` 与 `.relay/findings.md`，必要时 `task todo T6` 重开。

## 风险与阻塞
- **工作区未提交**：T1–T8（含 T5）全部改动 + `.relay/` 未 commit；HEAD 仍 `9b95276`。commit 本地可做，push 须公子明示。
- **本机插件未升级**：`~/.zcode/cli/plugins/cache/dev-zero-relay/session-relay/0.7.0` 不含 T3+ 能力；真机生效要 T10 后发布/安装。
- **审计模型**：跟随 CLI 默认（deepseek-v4.1-flash）；0.18.0 `-p` 无 `--model`，`audit_model` 留待 CLI 支持。若启审计门，单任务可能多花 1–3 个模型会话。
- **并发同步风险**：本会话 `sync-core` 时 lane2 仍在写 `watchdog.py`/`cli.py`/`engine.py`/`state.py`；T9 终检前不要以适配器现状为准。
- **verify 管道吞退出码**：T5 的 verify 含 `| tail -3`，实测通过，但历史风险仍在（T9 收口）。

## 上下文指针
- 设计：`.relay/spec/v1-autopilot/design.md` §3（audit/watchdog）、§4（runner 结算状态机）
- 宪法：`.relay/CONSTITUTION.md`；实现：`core/relay_core/audit.py`、`core/relay_core/runner.py`（`_run_audit_round`/`_settle_task`）
- 测试：`tests/test_audit.py`；发现：`.relay/findings.md`（本会话 4 条 T5 发现）
- 会话：本会话 `sess_c59cd2b6-e154-445d-8a0d-7ce43f340993`（lane1 第3轮）；前序 `HANDOFF-003.md`
- lane2（会话 #4，`sess_fa1dbc1c-…`）正在做 T6；其交接应为 HANDOFF-005（若本文件已被占用请顺延，`relay.py handoff` 以显式路径登记）
