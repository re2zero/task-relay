# 变更提案：v1.0 无人值守交付流水线（autopilot）

- 状态：**proposal 已批（门1）· plan 已批（公子，2026-11-27 门2）→ 放行实施**
- 变更包：`.relay/spec/v1-autopilot/`（proposal / design / tasks）

## 为什么做（Why）

0.7.0 的接力链有两个机制性缺陷（公子实测反馈）：
1. **异常中断（网络/模型/进程）后需人工输入才能继续**——崩溃轮混入熔断计数（3 连崩即停链）、runner 死后无人拉起、`proc.wait()` 无超时挂死整链。
2. **交付质量靠人工盯**——实施会话自评完成即 done，小遗漏/中间产物残留需人工逐一指出的处理。

同时 ZCode 4.0 带来原生会话工具族（CreateSession 等自续链已实证）与 PreToolUse/PermissionRequest 钩子 allow/deny 决定权，使「全开权限 + 确定性护栏」「可见接力链」成为可能。

## 变更什么（What）

在 0.7.0 的「任务账本 + 钩子注入 + 无头 runner」骨架上新增五个子系统，升级为五阶段流水线：

| 子系统 | 内容 | 对应任务 |
|---|---|---|
| 阶段与门禁 | spec 变更包（openspec 式）+ constitution 项目宪法 + 门1/门2 状态机 | T2 |
| 链监护人 | L1 轮内自愈（超时/崩溃退避/心跳/预算）+ L2 watchdog（自动拉链/ALERT）+ L3 交互链自愈指引 | T3 T6 T8 |
| 审计质量门 | 独立会话审计轮 + constitution 对照 + 打回结算 + scratch/deliver/cleanup 产物纪律 | T5 |
| 权限策略闸 | PreToolUse/PermissionRequest 钩子白名单 deny（不可逆操作确定性拦截） | T4 |
| 看板 | board.md + board.html 双输出，脚本确定性渲染，账本的投影 | T7 |

地基加固：账本 v2（schema 增量 + 规划期 lint + 修复重复 `--depends` 覆盖 bug）（T1）；测试横切（T9）；E2E 演练与文档（T10）。

## 裁决记录（公子已拍板）

1. 人工闸门 = **双门**：门1 审 proposal（已过），门2 审计划；实施阶段全自动。
2. 看板 = **board.md + board.html 双输出**；渲染器确定性，模型只读。
3. 阻塞 = **绕行**：被卡分支标红暂停，无依赖分支继续；全停才 ALERT 叫人。
4. 范围 = **单项目单计划**先行。
5. 权限 = **全开 + PreToolUse 策略闸**：不可逆操作（rm -rf / force push / reset --hard 等）白名单 deny，其余放行。
6. 无头链模型 = 接受 CLI 默认（deepseek-v4.1-flash）；session-tool 通道可逐会话钉模型（CreateSession model 参数）。
7. 不可逆操作禁令为底线，权限全开也不放行。

## 验收标准（本变更整体）

- relay-lab 全链 E2E：new→approve→go→审计打回一次→绕行→全 done→归档+看板生成，全程零人工输入。
- 杀链演练：kill runner 后 watchdog 5 分钟内自动拉起；心跳持续超龄 3 次 → ALERT.md 生成且停手。
- 权限闸演练：构造 `rm -rf /tmp/x` 类命令被钩子 deny，普通命令不受影响。
- 现有 43 份 golden 回放 + 全部单测绿；`sync-core --check` 通过。
