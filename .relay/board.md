# 看板：session-relay

- 状态：done · 阶段：done
- 当前里程碑：M1 流水线基建
- 任务进度：13/13 done（100%）
- 门禁：proposal approved · plan approved
- 心跳：- 前 · 渲染：2026-11-28 13:15:36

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
| T11 | T11 看板 v2：重甲渲染器(内联JSON+JS活刷新+阶段流水条+任务卡墙)+board serve 本地服务 | done | M1 流水线基建 | - | 0 | none |
| T12 | T12 看板 v3：Hub 守护服务(自动发现多项目+总览墙+?p 切换)+board start/stop/status 守护化+泳道kanban+任务详情抽屉+预算条 | done | M1 流水线基建 | - | 0 | none |
| T13 | T13 看板 v3.1：侧栏项目导航+总览页停止服务按钮(POST /api/stop 受控停机)+主题三态(系统/深/浅)对齐 ZCode 风格 | done | M1 流水线基建 | - | 0 | none |

## 最近轮次

| 轮 | 时间 | 任务 | 退出 | 耗时(s) |
|----|------|------|------|---------|
| 1 | 2026-11-27T23:47:51+08:00 | T1 | 0 | 1495.1 |
| 1 | 2026-11-27T23:47:51+08:00 | T4 | 0 | 1495.1 |
| 2 | 2026-11-27T23:56:54+08:00 | T3 | 0 | 543.6 |
| 3 | 2026-11-28T00:11:20+08:00 | T5 | 0 | 866.4 |
| 3 | 2026-11-28T00:11:20+08:00 | T6 | 0 | 866.4 |
| 4 | 2026-11-28T00:21:31+08:00 | T9 | 0 | 610.2 |
| 5 | 2026-11-28T00:33:51+08:00 | T10 | 0 | 740.2 |

## 审计结论

（尚无审计轮）

## 会话

- #7 `sess_64fde1c9-49d3-4e6a-a2df-9d3a845fb290` done 交接 .relay/journal/HANDOFF-007.md
- #8 `session_107d0e7e70ad63f2958c87a0d546b023` active 交接 -
- #9 `sess_a233ea23-21eb-4d91-8346-b88b90b8cdde` active 交接 -
