# 任务清单：v1.0 无人值守交付流水线

> 真相源 `.relay/plan.json`（task list 同步渲染）；本文件是门2 审查视图。
> 验收命令必须真实执行；审计质量门自 T5 合入生效，此前任务靠 verify + 门2 + T10 终审。

## 门2 审查点

1. 任务切分与依赖是否合理（波次见 design.md §9）
2. 验收命令是否足够硬（每卡都有可执行命令）
3. 预算：约 12–16 执行轮 + 审计轮，`budget.max_rounds=40` 是否合适

## 任务表

| ID | 任务 | 依赖 | 验收（真实执行） |
|----|------|------|------------------|
| T1 | 账本 v2：schema 增量 + task add 新字段（deliver/cleanup/audit/crash_count）+ 规划期 lint + 修复重复 --depends 覆盖 bug | — | `python3 -m unittest tests.test_plan_v2` + `relay.py task lint` |
| T2 | spec 变更包 + constitution + 门禁状态机 + /relay new\|approve | T1 | `python3 -m unittest tests.test_spec` |
| T3 | runner L1 加固：轮级超时 + 崩溃分离计数退避 + 心跳 touch + 预算熔断 | T1 | `python3 -m unittest tests.test_runner_guard` |
| T4 | 权限策略闸：PreToolUse/PermissionRequest 钩子 deny 白名单 | — | `python3 -m unittest tests.test_guard` |
| T5 | 审计轮：独立会话质量门 + 打回结算 + audit_rounds 上限 + cleanup/裸文件检查 | T1 T3 | `python3 -m unittest tests.test_audit` |
| T6 | watchdog：心跳判据 + 休眠免疫 + systemd install + ALERT | T3 | `python3 -m unittest tests.test_watchdog` |
| T7 | 看板渲染器：board.md + board.html 双输出 + 结算侧刷新接线 | T1 | `python3 -m unittest tests.test_board` |
| T8 | session-tool 通道：capabilities + 交接/Stop 指引文案 + profile 更新 | T1 | `python3 -m unittest tests.test_sessiontool` + `sync-core --check` |
| T9 | 测试横切：全单测绿 + golden 重生成 + CI | T2–T8 | `python3 -m unittest discover tests` + `sync-core --check` |
| T10 | E2E 演练 + 文档：relay-lab 全链 + 杀链演练 + 权限闸演练 + README/PROTOCOL 更新 | T9 | `bash tests/e2e_pipeline.sh` |

## 并行波次

- 波1：T1 ‖ T4
- 波2：T2 ‖ T3 ‖ T7 ‖ T8
- 波3：T5 ‖ T6
- 波4：T9 → 波5：T10
