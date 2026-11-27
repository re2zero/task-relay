# 发现与证据（append-only）

<!-- 磁盘工作记忆：每 2 次探索/检索、每解决一个错误，就追加一条，不要攒到会话末尾。
     一条一行，带证据：文件:行号 / 命令输出摘要 / 结论。本文件只追加不删改。
     写 HANDOFF 时从这里摘录关键项进「关键决策与死路」。
     命令：relay.py note "内容" -->

- 2026-11-27 23:30 [M1 流水线基建·#1] P0-7 首枪：ZCode 0.18.0 无项目级权限策略配置文件（workspace .zcode/config.json 仅 mcp/hooks 等）。权限入口=CLI --mode build|edit|plan|yolo|guarded（--prompt 默认 yolo）或会话内 /mode；项目偏好持久化在本机 ~/.zcode/cli/db/db.sqlite 的 local_setting(scope=project, namespace=permission, key=mode)，不可版本化。结论：权限闸必须由 PreToolUse 钩子兜底（T4），项目默认入口按设计走 ALERT 文案指引公子手动 /mode。
- 2026-11-27 23:30 [M1 流水线基建·#1] T1 回归发现：HEAD 9b95276 的 tests.test_replay 已有 4 个失败（非 T1 引入，已在 HEAD 归档副本复现）：①lc-PLAN.md 模板日期未归一化（golden=2026-10-27，按当天日期生成即漂移）；②lc-16/17/18 自动接力/Stop 文案在 0.7.0 后变化。T9 重生成 golden 时必须同时修正日期归一化，否则永远红。
- 2026-11-27 23:33 [M1 流水线基建·#1] T1 实施中发现并修复死锁：task verify 在持有 plan.json.lock 时执行验收命令，若命令回调 relay.py（如 task lint）则 flock 自锁死（首跑实测卡满 120s）。修复：verify 命令移到锁外执行，结果回锁内落账；runner._settle_task 同改。已加回归测试 test_verify_command_may_call_relay_itself。
- 2026-11-27 23:35 [M1 流水线基建·#2] T4 实证：ZCode 4.0 钩子 deny 严格 schema 为 PreToolUse→hookSpecificOutput.permissionDecision=deny(+permissionDecisionReason)，PermissionRequest→hookSpecificOutput.decision={behavior:deny,message}（zcode.cjs bundle 的 zod discriminatedUnion 核对）；设计文档里的 {"decision":"deny","reason":...} 简写不可直接下发，已按官方 schema 渲染。
- 2026-11-27 23:35 [M1 流水线基建·#2] T4 边界：rm -rf 的判定=递归+强制且目标为绝对路径/家目录/通配（故提案验收的 rm -rf /tmp/x 被拒）；清理默认的 rm -rf .relay/work/<id>/ 为相对路径，放行。嵌套 bash -c / 变量拼接不在纯正则覆盖范围。
- 2026-11-27 23:35 [M1 流水线基建·#2] 测试基建修复：runner 给会话注入 RELAY_NO_AUTO=1，tools/make-golden.py 的 base_env 未剥离导致 golden 回放缺【自动接力】段；已补剥离 RELAY_NO_AUTO/RELAY_HEADLESS/RELAY_PROFILE/PROJECT_DIR；init 日期未归一也已在 test_replay 加 DATE_RE。<DATE> 归一后全量 63 测试绿。
- 2026-11-27 23:35 [M1 流水线基建·#2] 遗留风险：task verify 用 subprocess shell=True 执行 '… | tail -3'，/bin/sh 管道退出码取 tail，单测失败会被吞（T4/T9 验收命令均如此）。建议 T9 或门禁 lint 统一加 pipefail 包装，本轮不改已批准命令。
- 2026-11-27 23:40 [M1 流水线基建·#1] T7/T8 文件域冲突处置：lane1 串行持有 T7→T8（均已认领），cli.py/relay.py 由同一会话改完再验收；lane2 可安全并行 T3（只动 runner.py）。
- 2026-11-27 23:55 [M1 流水线基建·#3] T3 runner L1 加固已落地：轮级超时（默认1800s，config runner.round_timeout_secs）+ 超时/负返回码崩溃计数（crash_count，>2→blocked 绕行）+ 连续崩溃退避 30s→2m→5m（runner.backoff_secs）+ 每轮 touch .relay/heartbeat + 预算熔断（budget.used_rounds 跨链持久，MAX 优先于 stall）。验收 tests.test_runner_guard 9 项绿。
- 2026-11-27 23:55 [M1 流水线基建·#3] T3 实现决策：①崩溃=超时或负返回码，非零退出仍走 verify 结算；②人工 task todo 重开 blocked 任务时 runner 在认领处清零 crash_count（否则一崩即再 block）；③超时杀进程组用 start_new_session+killpg（附防误杀 runner 组的兜底）；④update_plan 返回 fn 原始值（不是统一 (result,msg) 二元组），崩溃结算曾误用导致 ValueError 已修；⑤verify 管道吞退出码风险仍在（T9 统一 pipefail 收口）。
- 2026-11-28 00:05 [M1 流水线基建·#5] T5 审计轮落地：core/relay_core/audit.py（构建提示词=验收+宪法清单+deliver+git裸文件；结论首行 PASS/FAIL；无结论=FAIL）；runner._settle_task 锁外起独立审计会话、锁内结算；开关 .relay/config.json audit.enabled 缺省 false，audit.max_rounds 缺省 2（rounds>2→blocked+ALERT.md）；审计会话随所在 runner 轮计入预算，不额外 bump。
- 2026-11-28 00:05 [M1 流水线基建·#5] T5 安全发现：审计提示词经 RELAY_AGENT_CMD 双引号模板拼进 shell 命令行，提示词里的反引号/$ 会触发命令替换（宪法条目本身带反引号）。audit.run_session 先做 _shell_safe 去元字符；runner._launch 的 worker 提示词仍有同类风险（task 标题/审计意见含元字符时），建议 T9/T10 统一收口。
- 2026-11-28 00:05 [M1 流水线基建·#5] 多 lane 同文件域实测（T5/T6 波3）：两个 lane 同改 core/relay.py 命令表但插入行不重叠，串精确匹配 Edit 可安全共存（audit 在 146 行、watchdog 在 148 行）；风险在 sync-core：任一 lane 同步会把对方半成品复制进适配器，T9 必须终检 sync-core --check。
- 2026-11-28 00:05 [M1 流水线基建·#5] T5 补设计 §4 第3步：done 结算尾巴 cleanup+裸文件已接入 runner（audit.done_tail），此前只有账本字段无执行；git_dirty 剔除 .relay/ 内部产物，裸文件=脏文件里不在 deliver 路径下者。tests/test_audit 22 项（纯逻辑/账本/settle 三分支/上限 ALERT/runner 集成/手动 CLI/提示词注入），全量 119 绿。
- 2026-11-28 00:09 [M1 流水线基建·#4] T6 真机 systemd 安装未演练：tests 只覆盖 --dry-run 与 mock systemctl；T10 需实机 install → list-timers → 杀链演练，并检查 systemd user 单元 PATH 是否能找到 node/zcode（runner zcode PRESET 依赖 node 与 /opt/ZCode）。
- 2026-11-28 00:09 [M1 流水线基建·#4] T6 语义定稿：交互会话钩子也 touch 心跳（有人用时不抢拉链）；budget.used_restarts 只在计划无进展时累积，任务状态指纹有变化即清零；ALERT.md 幂等只写一次，人工修复后须 watchdog reset。watchdog check 不消耗 budget.used_rounds。
- 2026-11-28 00:20 [M1 流水线基建·#6] T9 收口（lane1 第4轮）：plan.run_verify 改 bash -o pipefail（无 bash 退回 shell=True），`… | tail` 不再吞上游失败；runner/audit 提示词改 env 注入（render_agent_cmd），$、反引号、引号原样单 argv。新增 tests/test_brief 17 项；全量 165 测试绿、golden 重生成回放绿、task lint 0 错 0 警、sync-core 同步+--check 一致。
- 2026-11-28 00:20 [M1 流水线基建·#6] T9 死路：shell 里 ""${VAR}"" 不是带引号展开——两个 "" 是独立空串，中间 ${VAR} 仍会被分词（首版把提示词拆成 44 个 argv）。必须先吃掉占位符两侧引号再插入 "${VAR}"（runner._inject_placeholder）。
- 2026-11-28 00:20 [M1 流水线基建·#6] T9 语义备忘：task verify CLI 即使验收失败也退出 0（打印「失败，已置 failed」；runner 用 run_verify passed 标志结算）。T10 文档勿把 CLI 退出码当验收信号。T10 待办：e2e_pipeline.sh（mock agent）、实机 watchdog install/systemd/杀链、权限闸演练、README/PROTOCOL 更新。
- 2026-11-28 00:29 [M1 流水线基建·#7] T10 E2E 演练：tests/e2e_pipeline.sh 在 mktemp 临时 lab 跑通 init→task add/lint→run(custom mock)→failed→board/runs→handoff→guard(PreToolUse/PermissionRequest)→watchdog(dry-run/真实拉链/ALERT/reset)，35 项断言全过、约 1.3s；脚本自清理、不拉起真实宿主会话。
- 2026-11-28 00:29 [M1 流水线基建·#7] T10 systemd 实机：watchdog install 写入 ~/.config/systemd/user 后 timer 立即触发（OnBootSec=2min 早已过），journal 显示 systemd 环境下 watchdog check 正常执行并写 ALERT.md（演练设 max_restarts=0，不拉链）；unit 的 Environment=PATH= 已自动带入 nvm node 目录（本机 systemd user PATH 不含 nvm，不补则 zcode 预设找不到 node）；uninstall 后 timer/单元文件清理干净。
- 2026-11-28 00:29 [M1 流水线基建·#7] T10 杀链演练：长睡 mock runner 被 kill -9 后 chain.lock 释放，watchdog check 立即拉起（1/3）；used_restarts=2 时 check 拉到 3/3；再 check 达上限写 ALERT.md；watchdog reset 清 ALERT 且 used_restarts=0。演练必须 export RELAY_AGENT=custom，否则 watchdog 拉起的子链按 zcode 预设起真实无头会话（首次演练踩中，已用 custom 重跑取证据）。
