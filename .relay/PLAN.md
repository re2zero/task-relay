# 项目计划：session-relay

<!-- RELAY:EXIT -->

<!-- 本文件是接力的「计划层」真相源：里程碑完成就勾选，决策与死路只追加不删改。
     全部完成或终止时：在文件顶部另起一行写入「退出标记」——HTML 注释内写 RELAY:EXIT
     （格式见仓库 README / /relay complete 的指引），无人值守链式会话据此停止。 -->

## 目标与范围
交付 v1.0「无人值守交付流水线」（autopilot）：澄清→方案→计划→自动实施→收尾五阶段 + 双门 + 链监护人三级自愈 + 审计质量门 + 权限策略闸 + 看板。
Out of scope：多计划并行（P3）、Windows 适配、无头编排器开可见 app 会话（P2）、ZCode 之外宿主的 session-tool 通道。

## 里程碑

- [x] M1 流水线基建
## 当前焦点
- 当前里程碑：M1 流水线基建（已完成）
- 下一步精确动作：M1 已收口（T1–T10 全部 done，E2E/杀链/systemd/权限闸演练通过）。后续交公子决策：①审阅工作区未提交改动（T1–T10 全部改动仍未 commit；push 需明示）；②评估 0.8.0 发布与本机插件缓存升级（当前 `~/.zcode/cli/plugins/cache/dev-zero-relay/session-relay/0.7.0` 不含 T1+ 能力）；③决定本项目是否保留 watchdog systemd timer（演练后已 uninstall，dogfooding 建议保留但需确认）。

## 阶段拆解（当前里程碑内，可选）

<!-- 由 relay.js task/phase 命令生成，真相源 .relay/plan.json；发现记 findings：relay.js note "…" -->

- [x] T1 T1 账本 v2：schema 增量+task add 新字段+规划期 lint
- [x] T2 T2 spec 变更包+constitution+门禁状态机+/relay new|approve
- [x] T3 T3 runner L1 加固：轮级超时+崩溃分离计数退避+心跳+预算熔断
- [x] T4 T4 权限策略闸：PreToolUse/PermissionRequest 钩子 deny 白名单
- [x] T5 T5 审计轮：独立会话质量门+打回结算+audit_rounds 上限
- [x] T6 T6 watchdog：心跳判据+休眠免疫+systemd install+ALERT
- [x] T7 T7 看板渲染器：board.md+board.html 双输出+结算侧刷新接线
- [x] T8 T8 session-tool 通道：capabilities+交接/Stop 指引文案+profile 更新
- [x] T9 T9 测试横切：新模块单测齐+golden 重生成+CI 绿
- [x] T10 T10 E2E 演练+文档：relay-lab 全链+杀链演练+权限闸演练+README/PROTOCOL 更新
- [x] T11 T11 看板 v2：重甲渲染器(内联JSON+JS活刷新+阶段流水条+任务卡墙)+board serve 本地服务
- [x] T12 T12 看板 v3：Hub 守护服务(自动发现多项目+总览墙+?p 切换)+board start/stop/status 守护化+泳道kanban+任务详情抽屉+预算条
- [x] T13 T13 看板 v3.1：侧栏项目导航+总览页停止服务按钮(POST /api/stop 受控停机)+主题三态(系统/深/浅)对齐 ZCode 风格

## 决策与死路（追加式）
- 2026-11-27 初始化计划。
- 2026-11-27 门1 通过：方案 v0.2（无人值守交付流水线）经公子批准，变更包见 `.relay/spec/v1-autopilot/`。
- 2026-11-27 实证发现 0.7.0 `task add` 重复 `--depends` 后者覆盖前者（T9 曾只挂上 T8）——账本已手工修复，修复进 T1 范围。
- 2026-11-27 ZCode 4.0 session-tool 通道实证可用（project 三元组须逐字重放）；无头 CLI 默认模型 deepseek-v4.1-flash（公子接受）。
- 2026-11-27 权限策略：全开 + PreToolUse 钩子白名单闸（不可逆操作确定性拦截）；项目默认权限配置入口待实施首枪验证。
- 2026-11-27 门2 通过：T1–T10 计划经公子批准，`run --lanes 2` 放行，波次按 design.md §9。
- 2026-11-27 首波收口：T1 账本 v2（lane1）与 T4 权限策略闸（lane2）均 done；T1 的 `task lint` 0 错 0 警，全量 63 测试绿、golden 回放绿、`sync-core --check` 绿。
- 2026-11-27 T4 实证：ZCode 4.0 deny 严格 schema 是 PreToolUse→`permissionDecision:deny`(+`permissionDecisionReason`)、PermissionRequest→`decision:{behavior:"deny",message}`，设计文档的 `{"decision":"deny"}` 简写不可直接下发；`rm -rf` 判定含绝对路径（`/tmp/x` 也拦），清理默认的相对路径放行。
- 2026-11-27 测试基建修复：runner 注入的 `RELAY_NO_AUTO=1` 会污染 golden 回放（make-golden 未剥离），已补剥离；init 日期已归一为 `<DATE>`。两者不改产品行为。
- 2026-11-27 波2 文件域冲突预警：T2/T7/T8 均会改 `core/relay_core/cli.py`（命令注册）与 `core/relay.py`（命令表）——按技能「同文件任务串 depends」纪律，建议 T2 先合入并预注册命令入口，或把 T7/T8 之一改为 depends T2 串行；T3 只动 runner.py，可独立并行。
- 2026-11-27 波2 收口（lane1）：T2 spec/门禁/constitution、T7 看板、T8 session-tool 串行完成并 verify（T8 含 `sync-core --check`），全量 88 测试绿、plan lint 0 错 0 警。T7/T8 冲突处置：同会话串行持有，未开第二 lane。
- 2026-11-27 死锁修复（T1 首跑实测）：`task verify` 在持 `plan.json.lock` 时执行验收命令，命令回调 `relay.py`（T1 验收含 `task lint`）会 flock 自锁死。已改为命令锁外执行、回锁内落账；runner `_settle_task` 同步修复，并加回归测试。
- 2026-11-27 P0-7 首枪结论：ZCode 0.18.0 无可版本化的项目级权限配置文件（workspace `.zcode/config.json` 仅 mcp/hooks 等）；权限入口 = CLI `--mode`（`--prompt` 缺省 yolo）或会话内 `/mode`，项目偏好落在本机 `~/.zcode/cli/db/db.sqlite`。权限策略闸必须由钩子兜底（T4 已落地），文档与 ALERT 文案按此写。
- 2026-11-27 多 lane 交接修正：`last_done_session` 原先按列表顺序取「最新」，两 lane 完成顺序≠登记顺序时会选错旧交接；改为按 `ended` 取最新（`core/relay_core/state.py`，含单测）。
- 2026-11-27 T3 收口（lane1）：runner L1 加固落地——轮超时杀进程组、崩溃计数（crash=超时/负返回码）与 stall 分离、连续崩溃退避、每轮 touch 心跳、预算熔断（`budget.used_rounds` 跨链持久且优先于 stall）；人工 `task todo` 重开 blocked 任务时 runner 认领处清零 crash_count。新增 `tests/test_runner_guard` 9 项，全量 97 测试绿、`sync-core --check` 一致。
- 2026-11-28 T5 收口（lane1 第3轮）：审计质量门落地。新 `core/relay_core/audit.py`（提示词=验收标准+宪法清单+deliver+git 裸文件；结论首行 PASS/FAIL；无结论=FAIL）；runner `_settle_task` 锁外起独立审计会话、锁内结算，PASS→done、FAIL→todo+意见注入下轮简报、`audit.rounds>audit.max_rounds`（缺省2）→blocked+ALERT.md；done 尾巴 cleanup+裸文件检查接线。`audit.enabled` 缺省 false（保持现行为，T10 文档说明）。`relay.py audit <T#>` 手动重审入口。新增 `tests/test_audit` 22 项，全量 119 测试绿、`sync-core --check` 一致。
- 2026-11-28 波3 并发实证：T5/T6 两 lane 同改 `core/relay.py` 命令表，插入行不重叠可安全共存；sync-core 会互相同步对方半成品，T9 必须终检 `sync-core --check`。审计提示词经 shell 模板注入需 `_shell_safe` 去元字符（反引号/$ 会命令替换）；worker `_launch` 同类风险留 T9/T10 收口。
- 2026-11-28 T6 收口（lane2 第3轮）：watchdog 落地。新 `core/relay_core/watchdog.py`：判据=计划未完 && `chain.lock` 可 flock && 心跳 mtime 超龄（缺省 600s，config `watchdog.heartbeat_stale_secs`）；缺心跳文件视为无限超龄。休眠免疫用 `/proc/uptime` 增量 vs 墙钟（差 >60s 跳过本轮并更新采样）。重启计数入 `budget.used_restarts`（跨检查持久），任务状态指纹有变化则清零；无进展达 `budget.max_restarts` → 写 `ALERT.md` 停手（幂等，不重复写盘），`watchdog reset` 供人工修复后清账。拉起链=`python3 relay.py run --max 8`（config `watchdog.launch_args` 可覆盖），nohup 语义（start_new_session + 日志进 `.relay/watchdog.log`）。安装=`watchdog install` 写 systemd user timer（OnUnitActiveSec=5min，`loginctl enable-linger` 提示；无 systemctl 打印 crontab 行，退出 1）；`status/uninstall/check --dry-run` 齐。钩子侧 SessionStart/UserPromptSubmit/Stop/compact 只 `os.utime` 心跳（state.touch_heartbeat）。测试 `tests/test_watchdog.py` 27 项，全量 146 绿、`sync-core --check` 一致。
- 2026-11-28 T6 观测语义：交互会话的钩子也 touch 心跳——有人开着项目时 watchdog 不抢拉链（心跳新鲜即视为活）；心跳超龄只在「无人用且链死」时出现。`watchdog check` 自身不写 `used_rounds`，重启链的轮次由 runner 按常计入 `budget.used_rounds`。ALERT 只写一次，后续检查仅追加 `watchdog.log`，避免看板/日志刷屏。
- 2026-11-28 T9 收口（lane1 第4轮）：`plan._verify_command` 用 `bash -o pipefail -c` 执行验收（无 bash 退回 shell=True），`… | tail` 不再吞上游失败，回归 2 项。worker/审计提示词改为 env 注入：`runner.render_agent_cmd` 把 `{prompt}/{cwd}` 收敛为 `"${RELAY_PROMPT}"`/`"${RELAY_CWD}"`，`$`/反引号/引号/反斜杠原样作为单个 argv；`audit.run_session` 同步统一，删除 `_shell_safe`。新增 `tests/test_brief.py` 17 项补齐 brief 分支。golden 重生成 43 份（仅时间戳漂移，归一化回放不变）。全量 **165 测试绿**、`task lint` 0 错 0 警、`sync-core` 同步+`--check` 一致（等价 CI 三步本地全过）。
- 2026-11-28 T9 死路：shell 里 `""${VAR}""` **不是**一个带引号展开——两个 `""` 是独立的空串，中间的 `${VAR}` 仍未加引号会被分词。正确做法是替换前先吃掉占位符两侧的引号，再统一插入 `"${VAR}"`（`_inject_placeholder`）。首版实现因此让提示词被拆成 44 个 argv，回归测试当场抓住。
- 2026-11-28 T9 语义备忘：`task verify` CLI 即使任务验收失败也退出 0（输出「失败，已置 failed」，runner 用 run_verify 的 passed 标志结算）；T10 文档不要把 CLI 退出码当验收信号。golden 只锁 0.x 生命周期/钩子文案，不覆盖 task/audit/watchdog 新命令，新增模块行为由单测守护。
- 2026-11-28 T10 收口（lane1 第5轮）：`tests/e2e_pipeline.sh` 落地——临时 lab（mktemp）跑 init→task add/lint→run（`RELAY_AGENT=custom` + mock agent）→失败结算→board/runs→handoff→guard（PreToolUse/PermissionRequest）→watchdog（dry-run/真实拉链/ALERT 幂等/reset）→install dry-run，35 项断言全过（约 1.3s），脚本自清理。实机 systemd：`watchdog install` 后 timer 立即触发（OnBootSec 已过），journal 证明 systemd 上下文执行成功；`uninstall` 清理干净。杀链演练：长睡 mock runner SIGKILL → chain.lock 释放 → check 立即拉起（1/3），used_restarts=2 时拉到 3/3，再 check 写 ALERT，reset 清零。全量 165 测试绿、`task lint` 0 错 0 警、`sync-core --check` 一致、T10 verify done。
- 2026-11-28 T10 修复：watchdog systemd unit 增 `Environment=PATH=`（install 时自动探测 `node` 目录 + 标准 PATH）。本机 node 在 nvm 目录而 systemd user PATH 不含它，不补则 zcode 预设的 `node zcode.cjs` 找不到；解析不到 node 时用 `watchdog.service_path` 显式指定（README/ADAPTERS 已写）。
- 2026-11-28 T10 死路/纪律：演练 watchdog 必须 `RELAY_AGENT=custom`，否则 `watchdog check` 拉起的子链按宿主预设起真实无头会话（首次杀链演练踩中，已改 custom 重跑取证据）；`pkill -f 'sleep 300'` 会匹配到演练脚本自身命令行，改用 PID/子进程精确 kill。
- 2026-11-28 M1 收口：文档更新 README（run 退出码/L1/L2/审计/权限闸/config 参考）、PROTOCOL v0.5（文件契约新增 config/heartbeat/chain.lock/ALERT/board/audit，新增 §2.6 run 与 §2.7 watchdog）、docs/ADAPTERS（systemd PATH、cron 人工添加、审计模型跟随 CLI 默认、权限入口、演练纪律）、CHANGELOG（0.8.0 候选）。

## 接力索引
- 会话账本：`.relay/state.json`
- 交接文档：`.relay/journal/HANDOFF-*.md`（以最新为准）
- 变更包：`.relay/spec/v1-autopilot/`（门1/门2 均已批准，stage=wrap）
- 约定：`.relay/` 建议纳入版本库（团队接力）；个人项目可自行 gitignore。
