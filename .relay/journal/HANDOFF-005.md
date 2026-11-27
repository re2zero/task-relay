# HANDOFF-005（会话 #4 / lane2 第3轮 → 下一会话）
会话：sess_fa1dbc1c-ba4e-4a0a-929d-712b329a8636（lane2 第3轮）  日期：2026-11-28  基线：9b95276 + 工作区改动（M1 全部改动仍未 commit）

## 一句话状态
T6 watchdog 已实现并 verify done；并行的 lane1 同轮完成了 T5（见 HANDOFF-004）。M1 只剩 **T9**（测试横切+golden+sync 终检）→ **T10**（E2E+文档+权限闸/杀链演练）。runner 下一轮应直接领 T9。

## 已完成（含证据）

### T6 watchdog（本会话，新 `core/relay_core/watchdog.py`）
- **判据**（确定性信号，design 铁律）：计划未完成（plan.json 有任务且非全 done、无 `<!-- RELAY:EXIT -->`、state 非 done）&& `chain.lock` 可 flock && 心跳 mtime 超龄。三者同时成立才拉链。
- **心跳**：`state.touch_heartbeat()`（1 次 `os.utime`，文件缺失补建，失败静默）；runner 每轮、以及钩子 SessionStart/UserPromptSubmit/Stop/compact 都会 touch（`engine.py` 四个 hook 入口各一行）。缺心跳文件视为无限超龄；阈值 `watchdog.heartbeat_stale_secs`，缺省 600s。
- **休眠免疫**：读 `/proc/uptime`，与 watchdog.json 的上次采样比较；`墙钟增量 - uptime 增量 > watchdog.sleep_skip_secs`（缺省 60s）→ 本轮跳过判定、只更新采样并记 `watchdog.log`。无 `/proc/uptime` 的平台不做休眠判定。
- **重启预算**：拉起次数写入账本 `budget.used_restarts`（跨检查/跨链持久）；每次检查用任务状态指纹比对 `watchdog.json.progress_fp`，计划有进展则计数清零。无进展且 `used_restarts >= budget.max_restarts` → 写 `.relay/ALERT.md` 并停手；ALERT 幂等（已存在只追加日志，不重复写盘）。`watchdog reset` 清 ALERT/计数/采样供人工修复后恢复。
- **拉链**：`python3 relay.py run --max 8`（`watchdog.launch_args` 可覆盖），`start_new_session=True` + stdout/stderr 追加 `.relay/watchdog.log`（nohup 等价）。**先释放 chain.lock 探测句柄再 spawn**——runner 自己会 flock 同一文件，父进程持锁会让子链判「已有链在跑」退出。
- **安装**：`watchdog install` 生成 systemd user service+timer（`OnBootSec=2min`、`OnUnitActiveSec=5min`、`AccuracySec=30s`，`WorkingDirectory` 与 `ZCODE_PROJECT_DIR` 都指向项目根）；`daemon-reload` + `enable --now`；提示 `loginctl enable-linger <user>`（已启用则输出「已启用」）。无 `systemctl` → 打印 `*/5 * * * *` crontab 行并返回 1（不自动改用户 crontab）。`install --dry-run` 只打印单元/命令。`uninstall` 停用并删单元，`status` 汇总计划/链锁/心跳/上次检查/ALERT/定时器。
- **CLI**：`relay.py watchdog <check|install|uninstall|status|reset> [--dry-run]`（`cli.cmd_watchdog` 包装，`relay.py` 命令表注册；未与 lane1 的 `audit` 行冲突）。
- **测试**：新增 `tests/test_watchdog.py` **27 项**——判据组合（超龄/新鲜/缺心跳/链锁忙/检查重入/全 done/EXIT/无账本）、config 阈值与 launch_args 覆盖、休眠免疫（含纯函数与真实 now 两种）、重启计数进展清零、超限 ALERT 与幂等、`install --dry-run` 文案/无 systemd cron 退化/systemd 写单元（mock systemctl）/uninstall、status/reset、钩子心跳三事件与「非接力项目不落心跳」。
- **验收**：`python3 core/relay.py task verify T6` → done（`Ran 27 tests … OK`）；全量 `python3 -m unittest discover tests` → **146 测试绿**；`bash tools/sync-core.sh` → core 与三适配器一致（含 lane1 的 T5 文件）。

## 关键决策与死路
1. **交互会话心跳也算活**：钩子按下发要求在所有会话 touch 心跳。有人开着项目（交互会话）时 watchdog 不抢拉链；心跳超龄只在「无人使用且链死」时出现。无人值守机器建议不长期挂交互会话。
2. **重启计数语义**：`used_restarts` 是「连续无进展重启」计数，不是永久终身配额；任务状态有任何变化即清零（长计划不会因正常重启累积而误 ALERT）。`budget.used_rounds`（轮预算）仍由 runner 独立累计，watchdog 的 check 不写 used_rounds。
3. **ALERT 只写一次**：看板/日志不刷屏；后续超限检查只在 `watchdog.log` 记「ALERT.md 已存在」。人工修复后必须 `watchdog reset`（或手动删 ALERT + 清 budget.used_restarts），否则 watchdog 持续停手。
4. **install 返回码**：无 systemd 时返回 1（未安装），文案给出 crontab 行；systemd 写单元成功但 `enable` 失败也返回 1 并留单元文件。cron 退化路径**不自动改 crontab**（避免越权/不可逆），T10 文档需写明人工添加。
5. **systemd 实测缺口（重要）**：本会话只验证了 `--dry-run` 文案与 mock systemd 的写盘路径；**未在真实 user 会话里 enable 过 timer**。T10 必须实机跑 `watchdog install` → `systemctl --user list-timers` → 杀链演练（kill runner 进程后 ≤5min 自动拉起；连续 3 次无进展 → ALERT）。另注意 systemd 用户单元的 PATH 可能缺 `node`/zcode 路径，runner 的 zcode PRESET 依赖 `node` 与 `/opt/ZCode/...`；若拉起的链起不来，在 service 里补 `Environment=PATH=...`（T10 验证）。
6. **check 自身防重入**：`.relay/watchdog.lock` 非阻塞 flock，cron 重入时本次跳过（`action=overlap`）；`chain.lock` 探测只打开/释放，不删除文件。
7. **钩子成本**：每次钩子只多 1 次 `os.utime`，无锁无读账本；`tests/test_replay.py` golden 不含心跳副作用，回放全绿。

## 下一步精确动作
1. 下一轮 runner 领 **T9**（依赖 T2–T8，全部已 done）：
   - 全量 `python3 -m unittest discover tests`（当前 145，T5+T6 已入列）；`python3 tools/make-golden.py` 重生成并跑 `tests/test_replay.py`；
   - `bash tools/sync-core.sh --check` 终检（波3 两 lane 交错同步，务必重跑）；
   - 顺手收口（HANDOFF-003/004 已列）：`plan.run_verify` 的 `shell=True | tail` 吞退出码（`set -o pipefail` 或去管道）、`runner._launch` 提示词 shell 注入（T5 的 `_shell_safe` 思路）、`test_watchdog` 是新增模块单测的一部分。
2. **T10**：`tests/e2e_pipeline.sh`（relay-lab 全链）+ 杀链演练 + 权限闸演练 + README/PROTOCOL/ADAPTERS 更新。文档必须写清：`watchdog install|uninstall|status|check|reset`、`watchdog.heartbeat_stale_secs/sleep_skip_secs/check_interval_secs/launch_args`、`audit.enabled/audit.max_rounds`、`budget.max_restarts/used_restarts` 语义，以及「审计模型跟随 CLI 默认」。
3. 收尾后按协议：全任务 done → 看板终态 → `complete` + PLAN.md 写 `<!-- RELAY:EXIT -->`。

## 风险与阻塞
- **工作区未提交**：HEAD 仍 `9b95276`，T1–T8 全部改动与 `.relay/` 未 commit；push 须公子明示。
- **本机插件未升级**：`~/.zcode/cli/plugins/cache/dev-zero-relay/session-relay/0.7.0` 不含 T1+ 能力（含 watchdog/audit）；真机生效要 T10 后发布/安装。
- **T6 真机安装未演练**：见决策 5；T10 前不要把「timer 已装」当已验证事实。
- **多 lane 共享工作区**：本轮 T5/T6 并行改 `core/relay.py` 命令表、`runner.py`/`cli.py` 不同区段，精确 Edit 未冲突；`sync-core` 已把两 lane 结果合并同步。后续并行仍应遵守「同文件 depends 串行」。
- **预算**：本轮 `budget.used_rounds` 仍在 40 轮内；watchdog 重启会计入 runner 轮预算，若计划变长需评估提高 `max_rounds`。

## 上下文指针
- 设计：`.relay/spec/v1-autopilot/design.md` §0（L2 外环）/§3（watchdog）/§5（钩子）
- 实现：`core/relay_core/watchdog.py`、`core/relay_core/state.py::touch_heartbeat`、`core/relay_core/engine.py`（四个 hook 入口）、`core/relay_core/cli.py::cmd_watchdog`、`core/relay.py` 命令表
- 测试：`tests/test_watchdog.py`（26 项）
- 并行交接：`.relay/journal/HANDOFF-004.md`（lane1/T5，含 T9 收口清单）
- 发现：`.relay/findings.md`（本轮 T6 发现已 note）
