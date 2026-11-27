# 看板：session-relay

- 状态：done · 阶段：done
- 当前里程碑：M1 流水线基建
- 任务进度：10/10 done（100%）
- 门禁：proposal approved · plan approved
- 心跳：- 前 · 渲染：2026-11-28 00:33:17

## 任务

| ID | 任务 | 状态 | 里程碑 | 认领 | 尝试 | 审计 |
|----|------|------|--------|------|------|------|
| T1 | T1 账本 v2：schema 增量+task add 新字段+规划期 lint | done | M1 流水线基建 | - | 1 | none |
| T2 | T2 spec 变更包+constitution+门禁状态机+/relay new\|approve | done | M1 流水线基建 | - | 1 | none |
| T3 | T3 runner L1 加固：轮级超时+崩溃分离计数退避+心跳+预算熔断 | done | M1 流水线基建 | - | 1 | none |
| T4 | T4 权限策略闸：PreToolUse/PermissionRequest 钩子 deny 白名单 | done | M1 流水线基建 | - | 1 | none |
| T5 | T5 审计轮：独立会话质量门+打回结算+audit_rounds 上限 | done | M1 流水线基建 | - | 1 | none |
| T6 | T6 watchdog：心跳判据+休眠免疫+systemd install+ALERT | done | M1 流水线基建 | - | 2 | none |
| T7 | T7 看板渲染器：board.md+board.html 双输出+结算侧刷新接线 | done | M1 流水线基建 | - | 1 | none |
| T8 | T8 session-tool 通道：capabilities+交接/Stop 指引文案+profile 更新 | done | M1 流水线基建 | - | 1 | none |
| T9 | T9 测试横切：新模块单测齐+golden 重生成+CI 绿 | done | M1 流水线基建 | - | 1 | none |
| T10 | T10 E2E 演练+文档：relay-lab 全链+杀链演练+权限闸演练+README/PROTOCOL 更新 | done | M1 流水线基建 | - | 1 | none |

## 最近轮次

| 轮 | 时间 | 任务 | 退出 | 耗时(s) |
|----|------|------|------|---------|
| 1 | 2026-11-27T23:47:51+08:00 | T1 | 0 | 1495.1 |
| 1 | 2026-11-27T23:47:51+08:00 | T4 | 0 | 1495.1 |
| 2 | 2026-11-27T23:56:54+08:00 | T3 | 0 | 543.6 |
| 3 | 2026-11-28T00:11:20+08:00 | T5 | 0 | 866.4 |
| 3 | 2026-11-28T00:11:20+08:00 | T6 | 0 | 866.4 |
| 4 | 2026-11-28T00:21:31+08:00 | T9 | 0 | 610.2 |

## 审计结论

（尚无审计轮）

## 会话

- #5 `sess_c59cd2b6-e154-445d-8a0d-7ce43f340993` done 交接 .relay/journal/HANDOFF-004.md
- #6 `sess_df2baad4-a9f0-488c-a78d-aea6f1844c3f` done 交接 .relay/journal/HANDOFF-006.md
- #7 `sess_64fde1c9-49d3-4e6a-a2df-9d3a845fb290` done 交接 .relay/journal/HANDOFF-007.md
