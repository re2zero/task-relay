# 任务清单：五问题改造（无头模型看板切换·看板加固详情·执行通道钉死·失败重开·配置清障）

> 真相源 `.relay/plan.json`；本文件是门2 审查视图。
> 验收命令必须真实执行；全测试绿才叫 done。

## 门2 审查点

1. 任务切分与依赖是否合理（波次见 design.md，交集警告已按波次串行消化）
2. 验收命令是否足够硬（每卡 `cd ts && npm test` 全绿 + E2E 见 proposal 验收概览）
3. 预算（轮数/重试）：沿用缺省 max_rounds=40 / max_restarts=3

## 任务表

| ID | 任务 | 依赖 | 验收（真实执行） |
|----|------|------|------------------|
| T1 | 配置 schema 定稿（含 relay.next_task_mode）+ doctor 模型链路诊断 | — | `cd ts && npm test` |
| T2 | 看板守护加固：异常兜底 + watchdog/MCP 幂等 hubStart + 尾部读 + 微缓存 | T1 | 同上 |
| T3 | 看板模型接口：GET /api/models + POST /api/model/select（备份/原子/校验/回滚）+ UI 模型面板 | T2 | 同上 |
| T4 | 前端断连横幅 + 指数退避轮询 + 最后成功时间显示 | T2 | 同上 |
| T5 | next-task mode 分流（默认 headless 转无头链）+ MCP 认领 mcp: 前缀 + 文案改写 | T1 | 同上 |
| T6 | runner 详情落盘：runs/T#-N.log + runs.jsonl 扩展 prompt_head/out_tail + stdio 查实 | — | 同上 |
| T7 | 看板详情 API：/api/task/<id> + /api/journal + 抽屉四区块 | T6,T2 | 同上 |
| T8 | 失败重开一条龙：task reset + chain reset + next-task 指引 + 看板按钮 | T3,T7 | 同上 |
| T9 | 健康检查防线：API 错误特征轮作废 + 自报 done/verify 审计门封堵 | T6,T5 | 同上 |
| T10 | 文档对齐（PROTOCOL/README/ADAPTERS/CHANGELOG）+ 市场快照部署 + 守护重启 | T3,T4,T5,T7,T8,T9 | 同上 |

## 并行波次

- 波次一：T1 ｜ T6（无依赖先行）
- 波次二：T2（依赖 T1）
- 波次三：T3 ｜ T4 ｜ T5（依赖 T2/T1，文件不相交）
- 波次四：T7（依赖 T6,T2）→ T8（依赖 T7，board.ts 串行）
- 波次五：T9（依赖 T6,T5）
- 波次六：T10 收尾（文档+部署）
