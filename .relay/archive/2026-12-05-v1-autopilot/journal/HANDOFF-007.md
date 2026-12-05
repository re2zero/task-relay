# HANDOFF-007（会话 #7 / lane1 第5轮 → 收尾）
会话：sess_64fde1c9-49d3-4e6a-a2df-9d3a845fb290（lane1 第5轮）  日期：2026-11-28  基线：9b95276 + 工作区改动（M1 全部改动仍未 commit）

## 一句话状态
**M1 流水线基建完成**：T1–T10 全部 done。T10 交付 `tests/e2e_pipeline.sh`（35 项断言、~1.3s、自清理）、systemd 实机 install/触发/uninstall、杀链自动拉起与 ALERT/reset 演练，并更新 README/PROTOCOL v0.5/ADAPTERS/CHANGELOG；PLAN.md 已写 `<!-- RELAY:EXIT -->`、`state.json` 已置 done。**剩余事项全部是发布/提交决策，需公子拍板**。

## 已完成（含证据）

### T10 本会话
- **E2E 脚本** `tests/e2e_pipeline.sh`：mktemp 临时 relay-lab，覆盖 init → task add（--verify/--deliver/--cleanup）→ `task lint`（0 错）→ `run --max 4 --fuse 2`（`RELAY_AGENT=custom` + mock agent，产出 artifact）→ 2/2 done、board.md/html、runs.jsonl → 失败任务 failed 与 `--max 1` 退出码 2 → 权限闸（PreToolUse `rm -rf /`/`git push --force` deny、PermissionRequest `sudo rm` deny、相对 `.relay/work/` 放行、非 shell 工具不误拦）→ `handoff` 登记 → watchdog status/dry-run/真实拉链（1/3）/ALERT 幂等/reset/install dry-run。**`bash tests/e2e_pipeline.sh` → 35 项通过，0 失败，约 1.3s**；`task verify T10` 已 done（验收命令即此脚本）。
- **实机 systemd 演练**（临时 lab `/tmp/relay-sd-drill.*`，已删）：`watchdog install` 写 `~/.config/systemd/user/session-relay-watchdog-<slug>-<hash>.{service,timer}` 并 enable；timer 因 `OnBootSec=2min` 早已过而**立即触发**，journal 显示 systemd 上下文执行 `watchdog check` 成功（status 0）并按演练配置写 ALERT.md（`max_restarts=0`，不拉真实链）；`systemctl --user list-timers` 可见；`watchdog uninstall` 后 timer/单元文件清理干净。linger 已启用。
- **杀链演练**（临时 lab，已删）：长睡 mock runner（`RELAY_AGENT=custom`，`sleep 297`）持 chain.lock → SIGKILL runner+子进程 → 链锁空闲 → `watchdog check` 立即拉起（第 1/3 次重启）；`used_restarts=2` 时 check → 3/3 拉起；再 check → 达 `max_restarts=3` 写 ALERT.md（幂等）；`watchdog reset` → ALERT 删除、used_restarts=0。
- **代码修复**：`core/relay_core/watchdog.py` 的 systemd unit 增 `Environment=PATH=`，install 时自动探测 `node` 目录 + 标准 PATH（本机 node 在 nvm 目录，systemd user PATH 不含它）；`watchdog.service_path` 可显式覆盖；`tests/test_watchdog.py::test_dry_run_prints_systemd_units` 增 PATH 断言。
- **文档**：README 重写无人值守段（run 选项/退出码 0/2/3/4/5、L1 自愈、L2 watchdog、审计、权限闸、`.relay/config.json` 参考、task verify 退出码提醒）；PROTOCOL 升 **v0.5**（文件契约补 config/heartbeat/chain.lock/ALERT/board/audit，新增 §2.6 run、§2.7 watchdog，§6 变更规则）；docs/ADAPTERS 增「无人值守、L2 与宿主环境」（systemd PATH、cron 人工添加、审计模型跟随 CLI 默认、权限入口 `--mode`/`/mode`、演练纪律）与 ZCode 注意事项；CHANGELOG 增「Unreleased — 0.8.0 候选（M1）」。
- **终检**：全量 unittest **165 OK**（19.9s）、`task lint` 10 任务 0 错 0 警、`sync-core` 同步 + `--check` 一致（把 watchdog PATH 改动同步进三适配器）、E2E 35 项绿、T10 verify done。
- **落盘**：`.relay/findings.md` 追加 T10 三条发现（E2E / systemd 实机 / 杀链演练）；PLAN.md「决策与死路」追加 T10 收口、PATH 修复、演练纪律、M1 收口四条。

### 之前依赖（摘要）
T1 账本 v2、T2 spec/门禁、T3 runner L1、T4 权限闸、T5 审计轮、T6 watchdog、T7 看板、T8 session-tool、T9 测试横切均 done；细节见 HANDOFF-001～006 与 `.relay/findings.md`。

## 关键决策与死路
1. **演练必须 `RELAY_AGENT=custom`**：`watchdog check` 拉起的子链继承检查进程环境；不设 custom 时按宿主预设（zcode）起**真实无头会话**。首次杀链演练踩中（临时 lab 内起过一条 zcode 链，已随临时目录清理；后续已用 custom 重跑取证据）。E2E 脚本已全局 export custom。
2. **不要用 `pkill -f 'sleep 300'` 清理演练进程**：会匹配到演练脚本自身的命令行，把外层 shell 一起杀掉。改为启动时捕获 runner/子进程 PID 精确 kill；runner 用 `$!`（不要 `setsid`，会 fork 导致 `$!` 是已退出的父进程）。
3. **systemd timer 的 `OnBootSec=2min`**：开机已久时 `enable --now` 会立即触发一次；装 timer 演练要么用空账本、要么把 `budget.max_restarts` 置 0 让它只写 ALERT，避免拉起真实链。
4. **systemd PATH**：ZCode 预设要 `node`；本机 systemd user PATH 无 nvm。unit 必须补 `Environment=PATH=`（已实现自动探测），否则真机 watchdog 拉起的链会因找不到 node 秒失败。装完用 `list-timers`/`journalctl` 验证，不能只看 install 成功。
5. **`task verify` CLI 退出码恒 0**（失败也 0，只打印「已置 failed」）；验收信号看输出/账本，runner 用 `plan.run_verify` 的 passed 标志。
6. **提示词 env 注入**：`$`/反引号/引号原样作为单个 argv，宿主模板用 `{prompt}` 占位且不要 `eval`。

## 下一步精确动作（需公子决策）
1. **提交**：T1–T10 改动 + `.relay/` 全部未 commit（HEAD 仍 9b95276）。本地 commit 可做；**push 须公子明示**。建议提交信息：`feat: 无人值守流水线 M1（账本v2/门禁/L1/L2/审计/看板/权限闸/E2E）`。
2. **0.8.0 发布与插件升级**：manifest 版本仍是 0.7.0（`marketplace.json`、`.zcode-plugin/plugin.json`；claude 0.6.0），本机 cache 仍是 0.7.0，不含 T1+ 能力。发布前需决定版本号、是否跑 `zcode plugins validate adapters/zcode-plugin`、以及是否同步 bump `core/relay_core/__init__.py` 的 `__version__`。
3. **watchdog dogfooding**：演练后已 `uninstall`（不替用户留后台 timer）。若要在本项目常驻：`python3 core/relay.py watchdog install`，并决定 `budget.max_rounds`/`max_restarts` 是否调整；当前账本 `used_rounds=3`。
4. **下一里程碑**：M1 已收口，PLAN.md 只有 M1。若继续 v1.0 后续（P2/P3 或多计划），用 `/relay new "<目标>"` 建变更包与门1，再 task add + lint + approve plan。

## 风险与阻塞
- **工作区未提交**：commit 前请先跑 `python3 -m unittest discover -s tests` 与 `bash tests/e2e_pipeline.sh`（本次均已绿）；push 未授权。
- **本机插件未升级**：cache 0.7.0 不含 T1+；在升级前，真机钩子仍是旧行为（新代码只在仓库 core/adapters 副本）。
- **真实无头链未跑**：E2E/演练全部用 mock agent；`run` 对真实 ZCode 无头会话的端到端（含审计轮）仍是 T5 之后的既有验证，本次未再加真机样本。
- **首次杀链演练的 zcode 子链**：在临时 lab 内按 zcode 预设启动后很快结束（未观察到残留进程）；如担心，可查 `~/.zcode/cli/db/db.sqlite` 最近无头会话，但临时目录已删除、无项目数据污染。

## 上下文指针
- E2E：`tests/e2e_pipeline.sh`（35 断言）；权限闸：`core/relay_core/guard.py`；watchdog：`core/relay_core/watchdog.py::_unit_files/_service_path`
- runner 提示词：`core/relay_core/runner.py::render_agent_cmd/_launch`；验收：`core/relay_core/plan.py::run_verify`
- 文档：`README.md`（无人值守/config 参考）、`PROTOCOL.md` v0.5 §2.6/§2.7、`docs/ADAPTERS.md`（宿主环境/演练纪律）、`CHANGELOG.md`（0.8.0 候选）
- 发现：`.relay/findings.md`（T10 三条）；看板：`.relay/board.md` / `board.html`
- 前序交接：`HANDOFF-006.md`（T9 收口与 T10 清单）、`HANDOFF-005.md`（T6 watchdog）
