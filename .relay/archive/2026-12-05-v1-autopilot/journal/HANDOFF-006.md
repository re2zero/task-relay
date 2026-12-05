# HANDOFF-006（会话 #6 / lane1 第4轮 → 下一会话）
会话：sess_df2baad4-a9f0-488c-a78d-aea6f1844c3f（lane1 第4轮）  日期：2026-11-28  基线：9b95276 + 工作区改动（M1 全部改动仍未 commit）

## 一句话状态
T9 已实现并 verify done：165 测试绿、golden 重生成回放绿、`sync-core --check` 一致，顺带收口了验收管道吞退出码与 worker 提示词 shell 注入。**M1 只剩 T10**（E2E 演练+文档+权限闸/杀链演练），runner 下一轮直接领 T10。

## 已完成（含证据）

### T9 测试横切（本会话）
- **验收结果**：`python3 core/relay.py task verify T9` → done（验收命令 = 全量 unittest | tail -5 && `sync-core --check`）；`python3 core/relay.py task lint` → 10 任务 0 错 0 警。
- **全量测试**：`python3 -m unittest discover -s tests -v` → **165 OK**（T5/T6 后为 146，本会话 +19、-1）。
- **golden 重生成**：`python3 tools/make-golden.py` 重写 tests/golden 43 份；差异仅为 init 日期/临时目录名（归一化后逐字节一致），`tests/test_replay.py` 4 项全绿。golden 只锁 0.x 生命周期/钩子文案，不含 task/audit/watchdog 新命令。
- **同步终检**：`bash tools/sync-core.sh` 把 core 写入三适配器（含波3 两 lane 交错半成品），随后 `--check` 一致；等价 CI 三步（sync → check → discover tests）本地全过。
- **收口 1：验收管道吞退出码**（T5/T6 遗留）：`plan.run_verify` 新增 `_verify_command`，POSIX 且存在 bash 时用 `["bash","-o","pipefail","-c",cmd]`，无 bash 退回 `shell=True`。回归：`tests/test_plan_v2.py` 新增 `test_verify_pipe_failure_not_swallowed`（`false | tail -1` → failed）与 `test_verify_pipe_success_passes`。
- **收口 2：worker 提示词 shell 注入**（T5 遗留）：`runner.render_agent_cmd`/`_inject_placeholder` 把模板占位符收敛为 `"${RELAY_PROMPT}"`/`"${RELAY_CWD}"`，提示词只进子进程 env、不进命令行；`audit.run_session` 也改用同一入口，删除 `audit._shell_safe`。回归：`tests/test_audit.py::test_prompt_injected_via_env_keeps_metacharacters`（单测）+ `tests/test_runner.py::LaunchInjectionTests`（端到端：任务标题含 `$(touch PWNED)`/反引号/`$HOME`/引号/反斜杠，断言宿主收到原样单 argv 且未执行注入命令）。
- **新模块单测补齐**：新增 `tests/test_brief.py` **17 项**——relay_briefing 的 compact/headless 降级/auto_wake/无交接初始化、auto_relay_prompt 的有无跨会话工具、auto_relay_notice 的 headless/cron-tool/manual 与 session-tool 后缀、broken_chain_text 的 NO_AUTO/headless/cron-tool/manual 分支。

### T9 之前的依赖（已 done，摘要）
- T1 账本 v2、T2 spec/门禁、T3 runner L1、T4 权限闸、T5 审计轮、T6 watchdog、T7 看板、T8 session-tool 通道。细节见 HANDOFF-001～005 与 `.relay/findings.md`。

## 关键决策与死路
1. **shell quoting 死路（重要）**：`""${VAR}""` 不是「一个带引号的展开」——两个 `""` 是独立空串，中间的 `${VAR}` 仍未加引号，会被分词（首版实现让提示词拆成 44 个 argv）。正确做法：替换前先吃掉占位符两侧的引号（单/双），再统一插入 `"${VAR}"`；`_inject_placeholder` 同时覆盖 `"{prompt}"`、`'{prompt}'`、裸 `{prompt}` 三种写法。
2. **`task verify` CLI 退出码语义**：即使验收失败也退出 0（打印「失败，已置 failed」）；runner 用 `plan.run_verify` 的 passed 标志结算。T10 文档不要把 CLI 退出码当验收信号；但 run_verify 的管道失败现在会真实传播。
3. **golden 重生成策略**：只重写样本不调整归一化；`test_replay` 对 DATE/TS/TMP 归一化，故重生成不引入敏感 diff（本次 7 份文件仅为时间戳漂移）。
4. **提示词保真**：env 注入不再删改 `$`/反引号（旧 `_shell_safe` 会去掉），审计提示词里的宪法条目保持原样；宿主模板须用 `{prompt}` 占位（加不加引号均可），不要用 `eval`/二次 shell 解析。
5. **单测分工**：golden 锁旧行为，新命令（task/audit/watchdog/board）由单测守护；新增功能不应为了 golden 绿而改旧文案。

## 下一步精确动作（T10）
1. **E2E 脚本** `tests/e2e_pipeline.sh`：用临时 relay-lab（mktemp）跑全链——`init` → `task add`（带 verify/deliver）→ `run --max N`（`RELAY_AGENT=custom` + mock agent 脚本，**不要**拉起真实 zcode 无头会话）→ 验证任务 done/runs.jsonl/board.md+html → `handoff` 登记 → `watchdog check`（构造心跳超龄+chain.lock 可 flock 的场景）→ 断言退出码与关键文案。脚本须自清理、可重复跑、不污染仓库。
2. **实机 watchdog/systemd 演练**（HANDOFF-005 决策 5）：`relay.py watchdog install` → `systemctl --user list-timers` → 杀链演练（启动长睡 mock agent 的 runner，kill 后 ≤5min 自动拉起；连续 3 次无进展 → `.relay/ALERT.md` → `watchdog reset`）。重点检查 systemd user 单元 PATH 能否找到 `node` 与 `/opt/ZCode/resources/glm/zcode.cjs`（runner zcode PRESET 依赖）；必要时单元里补 `Environment=PATH=...`。无 systemd 时走 crontab 退化（只打印，不自动改用户 crontab）。演练后决定 timer 保留还是 `watchdog uninstall`（本项目 dogfooding 建议保留，但需公子确认）。
3. **权限闸演练**：用真实钩子 stdin 事件跑 PreToolUse/PermissionRequest deny 白名单（T4 已定 schema：PreToolUse→`permissionDecision:deny`，PermissionRequest→`decision:{behavior:deny,message}`），覆盖 `rm -rf /`、绝对路径/通配、相对 `.relay/work/` 放行。
4. **文档**：README/PROTOCOL/ADAPTERS 写清 `watchdog <check|install|uninstall|status|reset>` 与配置 `watchdog.heartbeat_stale_secs/sleep_skip_secs/check_interval_secs/launch_args`；`audit.enabled`（缺省 false）/`audit.max_rounds`（缺省 2，第 3 次 FAIL 才 blocked）；`budget.max_rounds/max_restarts/used_rounds/used_restarts` 语义；`runner.round_timeout_secs/backoff_secs`；`--lanes`；「审计模型跟随 CLI 默认」；systemd PATH 与 cron 退化人工添加；权限入口=`--mode`/`/mode`（无项目级权限配置文件）。
5. **收尾**：全任务 done → 看板终态 → `relay.py complete` + PLAN.md 顶部 `<!-- RELAY:EXIT -->`；再评估 0.8.0 发布与本机插件缓存升级（当前 cache 仍是 0.7.0，不含 T1+ 能力）。

## 风险与阻塞
- **工作区未提交**：HEAD 仍 `9b95276`，T1–T9 全部改动 + `.relay/` 未 commit；commit 本地可做，push 须公子明示。
- **本机插件未升级**：`~/.zcode/cli/plugins/cache/dev-zero-relay/session-relay/0.7.0` 不含 T1+ 能力；真机生效要 T10 后发布/安装。
- **T6 真机 systemd 安装仍未演练**：tests 只覆盖 `--dry-run` 与 mock systemctl；T10 前不要把「timer 已装」当已验证事实。
- **T10 的 E2E 成本/副作用**：必须用 mock agent，避免真实无头会话烧模型；watchdog 演练会改用户 systemd 状态，需可回滚（uninstall）。
- **预算**：`budget.used_rounds` 已跨链累计；T10 较大，若一轮做不完按协议拆细或提高 `max_rounds` 需公子批准。

## 上下文指针
- 设计：`.relay/spec/v1-autopilot/design.md` §0（L2 外环）/§3（audit/watchdog）/§4（runner 结算）/§5（钩子）
- 实现：`core/relay_core/plan.py::run_verify/_verify_command`、`core/relay_core/runner.py::render_agent_cmd/_inject_placeholder/_launch`、`core/relay_core/audit.py::run_session`
- 测试：`tests/test_brief.py`（新）、`tests/test_plan_v2.py`（pipefail 回归）、`tests/test_runner.py::LaunchInjectionTests`、`tests/test_audit.py`（注入单测）
- 前序交接：`HANDOFF-005.md`（T6 watchdog 与系统级风险）、`HANDOFF-004.md`（T5 审计与 T9 清单）
- 发现：`.relay/findings.md`（本会话 T9 发现已 note）
- 看板：`.relay/board.md` / `board.html`（T9 done 已刷新）
