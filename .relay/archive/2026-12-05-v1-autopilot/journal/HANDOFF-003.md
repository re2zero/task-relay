# HANDOFF-003（会话 #3 → 会话 #4）
会话：sess_cb59ad4b-696d-4724-ad4c-2cea33470d53（lane1 第2轮）  日期：2026-11-27  基线：9b95276 + 工作区改动（T1/T2/T3/T4/T7/T8 均未提交）

## 一句话状态
波3 解锁：T3（runner L1 加固）已实现并 verify done；下一步串行推进 T5（审计轮）→ T6（watchdog），两者都要动 `cli.py`/`relay.py`，不要开双 lane 并行改同一文件域。

## 已完成（含证据）

### T3 runner L1 加固（本会话，`core/relay_core/runner.py`）
- **轮级超时**：每轮每个子会话 `_wait_proc(proc, timeout)`；超时 `_kill_tree` 杀整个进程组（`start_new_session=True` + `killpg`，带「不误杀 runner 自身进程组」兜底），`runs.jsonl` 记 `"exit": "timeout"`。默认 1800s，`.relay/config.json` 的 `runner.round_timeout_secs` 覆盖；坏值回退缺省。
- **崩溃分离计数**：崩溃 = 超时或负返回码（被信号杀死）；非零退出仍走 `_settle_task` 验收路径。崩溃走 `_crash_task`：`crash_count += 1`、释放认领；累计 >2 → `blocked`（后续轮由 `next_actionable` 自然绕行）。崩溃轮**跳过 stall 判断**（崩溃与无进展各算各的）。
- **退避**：连续崩溃轮按 `runner.backoff_secs`（缺省 30s→2m→5m）在轮间 sleep；正常轮清零连续计数。
- **心跳**：启动时与每轮结算结束 touch `.relay/heartbeat`（只 utime，失败不阻断），供 T6 watchdog 判活。
- **预算熔断**：每轮在 `plan.json` 的 `budget.used_rounds` 记一次消耗（跨链持久，watchdog 重启不清零）；`used_rounds >= budget.max_rounds` → `EXIT_BUDGET=5`；轮尾检查**优先于** stall 熔断，链启动前也先查一次。无账本时不设上限。
- **blocked 重开语义**：人工 `task todo <id>` 后，runner 在 `_claim_round` 认领处清零 `crash_count`（否则一崩即再 block）——`cli.py` 的 `task todo` 本身不用改。
- **测试**：新增 `tests/test_runner_guard.py` 9 项（超时杀进程组与 runs 记录 / 负返回码崩溃 / crash 不计 stall / 阈值 blocked+退避 / 绕行 / 预算优先+跨链持久 / 心跳 / config 坏值回退）。
- 验收：`python3 core/relay.py task verify T3` → done；`Ran 9 tests … OK`。
- 全量：`python3 -m unittest discover tests` → **Ran 97 tests, OK**；`bash tools/sync-core.sh --check` → 一致（core 已同步三适配器）。
- 账本：`note` 2 条已落 `.relay/findings.md`；PLAN.md「当前焦点」与「决策与死路」已更新。

## 关键决策与死路
1. **崩溃判定口径**：只有「超时」与「被信号杀死（负返回码）」算 crash；普通非零退出仍交给 verify 结算（避免 CLI 偶发非零退出把好任务连续 block）。若要更严，可在 T9 后评估。
2. **`update_plan` 返回约定**：返回 `fn` 的原始返回值，不是统一 `(result, msg)`。`_settle_task` 的 fn 返回二元组，`_crash_task` 返回字符串——实现时误用 `_, msg = ...` 曾报 `ValueError: too many values to unpack`，已修；新代码按 fn 自己的返回形状接。
3. **预算语义**：`used_rounds` 是**计划级累计**（不是单链），watchdog 重拉不会重置；审计轮（T5）是否也计入预算需要 T5 明确（建议：审计会话不单独计轮，随所在 runner 轮计入）。预算耗尽后人工调 `plan.json` 的 `budget.max_rounds`。
4. **Ctrl-C 语义变化**：子会话在独立进程组（为超时杀组），runner 前台 Ctrl-C 不再连带杀子会话；残留认领由租约（默认 60min）回收，无人值守场景 recommended 用 nohup/systemd。
5. **golden 无耦合**：runner 启动文案/用法变更不影响现有 golden（已 grep 确认），T9 重生成时仍建议全跑一遍。
6. **verify 管道吞退出码风险仍在**（`plan.run_verify` 用 `shell=True` 跑 `… | tail -3`，退出码取 tail）：T3 验收命令同样受影响，靠人工直跑确认；建议 T9 统一包 `set -o pipefail` 收口。

## 下一步精确动作
1. 读本文件后跑 `cd /home/zero/projects/session-relay && python3 core/relay.py task list && python3 core/relay.py task lint` 确认账本（T5/T6 应仍是 todo）。
2. 领 **T5**（`task claim T5`），按 design.md §3/§4 实现：
   - 新 `core/relay_core/audit.py`：`build_prompt(task, constitution, git_dirty)`（验收标准 + CONSTITUTION 清单 + deliver 清单 + `git status --porcelain` 裸文件）、`settle(task, doc)`（读 `.relay/audit/<id>-N.md` 首行 PASS/FAIL，回写 `audit.status/rounds`；FAIL → 任务回 todo 并把意见注入 `audit.notes`；`audit.rounds > 2` → blocked + ALERT）。
   - `runner.py::_settle_task` 接线：verify 通过 && 审计启用 && `audit.status != "pass"` → 起审计无头会话（提示词走 audit.build_prompt，结论落 `.relay/audit/<id>-N.md`）。“审计启用”的开关建议放 `.relay/config.json` 的 `audit.enabled`（缺省 false 以保持现行为，T10 文档说明）——需在实现里定死并在单测覆盖。
   - `cli.py`/`relay.py` 注册 `audit <task>`（手动重审）入口；`tests/test_audit.py`（提示词含三清单 / PASS、FAIL、超轮次 blocked / 首行解析）。
   - 完成后 `python3 core/relay.py task verify T5`。
3. 再领 **T6**（串行，同会话即可）：新 `core/relay_core/watchdog.py`（`cmd_check` 判据：plan 未完 && chain.lock 可锁 && heartbeat 超龄 → 拉链；`budget.max_restarts` 超限写 `ALERT.md`；`/proc/uptime` 增量 < 墙钟增量 → 休眠免疫跳过本轮；`cmd_install/uninstall/status`：systemd user timer 5min + `loginctl enable-linger` 提示，无 systemd 退化 crontab）；`cli.py`/`relay.py` 注册 `watchdog install|uninstall|status`；钩子侧 touch 心跳（engine/hooks，SessionStart/UserPromptSubmit/Stop 只做 utime）；`tests/test_watchdog.py`（判据组合 / mock uptime 休眠免疫 / ALERT / install 文案）；完成后 `task verify T6`。
4. T5、T6 全绿后进入 **T9**（全量测试 + golden 重生成 + `sync-core --check`；顺手收口 verify pipefail），再 **T10**（E2E + 权限闸演练 + README/PROTOCOL）。

## 风险与阻塞
- **工作区未提交**：T1/T2/T3/T4/T7/T8 全部改动与 `.relay/` 均未 commit；HEAD 仍 `9b95276`。commit 本地可做，push 须公子明示。
- **本机插件未升级**：`~/.zcode/cli/plugins/cache/dev-zero-relay/session-relay/0.7.0` 不含 T3+ 能力；真机生效要 T10 后发布/安装。
- **并行 lane 共享工作区**：T5/T6 都会改 `core/relay_core/cli.py` 与 `core/relay.py`，必须串行（或先预注册入口再并行）；租约只防重复认领，不隔离文件。
- **预算累计**：本计划 `budget.used_rounds` 从 0 起算（历史 runs 未回填），M1 剩余任务在 40 轮预算内；若后续 M2/M3 继续用同一账本，需评估提高 `budget.max_rounds`。
- **审计模型**：跟随 CLI 默认（deepseek-v4.1-flash），0.18.0 `-p` 无 `--model` 旗标（design §10 已知限制）。

## 上下文指针
- 设计：`.relay/spec/v1-autopilot/design.md` §3（audit/watchdog）、§4（runner 结算状态机）、§5（钩子）
- 宪法：`.relay/CONSTITUTION.md`
- 实现：`core/relay_core/runner.py`（L1 加固段在 124–280 行附近）、`tests/test_runner_guard.py`
- 发现：`.relay/findings.md`（本会话 2 条 T3 发现）
- 会话：本会话 `sess_cb59ad4b-696d-4724-ad4c-2cea33470d53`（lane1 第2轮）；前序交接 `HANDOFF-002.md`
