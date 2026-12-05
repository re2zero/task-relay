# 技术设计：五问题改造（无头模型看板切换·看板加固详情·执行通道钉死·失败重开·配置清障）

> 阶段：design（门1 通过后）。设计定稿、任务账本建好并通过 lint 后，
> 由负责人 `/relay approve plan` 过门2；过门2 前禁止无人值守实施。
> 事实基线全部来自 2026-12-05 实证（详见 proposal.md 背景）。

## 架构总览
改动收敛在内核层 + ZCode 适配器，数据流不变（内核 → .relay 数据契约 → 看板/CLI/MCP 三面）：

```
runner.run ──spawn(zcode.cjs -p)──> 无头会话
   │  ├─ 新：stdout/stderr tee → .relay/runs/T#-N.log（D4）
   │  ├─ 新：结算前健康检查（D6）
   │  └─ runs.jsonl 扩展 prompt_head/out_tail
board hub daemon(127.0.0.1:877x)
   ├─ 新：/api/models + /api/model/select → ~/.zcode/v2/provider_config.json（D1）
   ├─ 新：/api/task/<id> + /api/journal（D4）
   ├─ 新：POST /api/task/<id>/reset + /api/chain/reset → spawn relay.js（D5）
   └─ 加固：异常兜底/降载（D2）+ 前端断连横幅（D2）
MCP 面（relay-mcp.mjs）
   ├─ relay_next_task +mode（默认 headless → spawnChain）（D3）
   ├─ 新 relay_task_reset / relay_chain_reset（D5）
   └─ 每次调用前幂等 hubStart()（D2）
```

## 数据与接口
- 全局模型文件（唯一权威）：`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 或
  `~/.zcode/v2/provider_config.json`；结构 `{schemaVersion, config:{providerOrder,
  providerConfigRules, modelConfigRules, defaultModelSelection}}`。
  enabled 判定：`modelConfigRules.providerModelRules[].config.enabled === false` → 禁用，
  缺省/true → 可用。
- config.json 终稿（全部真实生效，不配无效项）：
  `board.{scan_roots,scan_depth}`、`runner.{round_timeout_secs,round_idle_timeout_secs,
  backoff_secs,agent_cmd,health_patterns}`、`audit.{enabled,max_rounds}`、
  `watchdog.{heartbeat_stale_secs,sleep_skip_secs,check_interval_secs,launch_args,
  service_path}`、`guard.{extra_rules,exempt,tools}`、**`relay.next_task_mode`（新）**。
- runs.jsonl 行扩展：`{round,ts,agent,task,exit,secs, prompt_head≤200字, out_tail≤500字,
  log, health?}`；日志文件 `.relay/runs/T#-N.log`（任务-轮次）。
- 看板 HTTP 白名单新增：`GET /api/models`、`POST /api/model/select`、
  `GET /api/task/<id>`、`GET /api/journal`、`POST /api/task/<id>/reset`、
  `POST /api/chain/reset`；守护侧 `RELAY_CLI_PATH` env（hubStart spawn 时注入
  自身推导的 relay.js 绝对路径）供写操作路由。
- 审计日志：`~/.local/share/relay-board/model-switch.log`（ts/operator/from/to）。

## 模块拆解（文件级，标注归属任务）
| 文件 | 改动 | 任务 |
|---|---|---|
| relay_core/board.ts | makeServer 六条新路由 + try/catch 兜底 + req/res error 监听 + 尾部读 + 2s 微缓存；modelCfg 读改写工具函数（备份/原子/校验/回滚）；写操作 spawn relay.js | T3 T4 T7 T8 |
| relay_core/board_html.ts | 断连横幅+指数退避；模型面板；抽屉四区块；重开/清障按钮 | T4 T3 T7 T8 |
| relay_hub_daemon.ts | uncaughtException/unhandledRejection 兜底不退场 | T2 |
| relay_core/watchdog.ts | checkOnce 开头幂等 hubStart() | T2 |
| adapters/zcode-plugin/scripts/relay-mcp.mjs | 每工具前幂等 hubStart；relay_next_task mode 参数与文案；认领 `--by mcp:<tool>`；新 relay_task_reset/relay_chain_reset | T2 T5 T8 |
| relay_core/runner.ts | spawn stdio tee 落 runs/T#-N.log；runs.jsonl 扩展；健康检查；ROUND_PROMPT 文案补「结算归 runner」 | T6 T9 |
| relay_core/plan.ts | resetTask（全清重开）；task todo 对齐清理 | T8 |
| relay_core/cli.ts | next-task --mode（缺省 config）；task reset / chain reset 子命令；task done/verify 审计门约束 | T5 T8 T9 |
| relay_core/audit.ts | doneTail 补审挂接自报 done 路径 | T9 |
| relay_core/doctor（cli.ts 内） | 模型链路诊断段 | T1 |
| PROTOCOL.md / README.md / docs/ADAPTERS.md / CHANGELOG.md | schema/行为/版本演进记录 | T10 |

## 状态机与错误处理
- 模型切换：校验 enabled → 备份 → 原子写 → 重读校验 → 失败回滚备份返回 500；
  禁用/未知模型 400（防静默回落坑）；并发写以最后写入为准（UI 提示）。
- next-task headless：门未过→rc=6 原样文案；链已在跑→rc=4 转「链已在跑」提示；
  spawn 失败→回退 local 文案并附错误。
- 健康检查误伤防线：特征行 ≥5 行或集中 stderr 尾部才判 api_error；任务代码合法
  含特征词时按比例阈值防误判；判定为 health 轮作废回 todo，不计 crash 熔断、
  写一次 ALERT 提示。
- task reset 仅对非 doing（或租约过期）任务生效，doing 且租约新鲜 → 409 语义拒绝。

## 测试矩阵
- 单测（ts/test/）：modelCfg 读改写（备份/原子/回滚/禁用拒绝）board.test.ts；
  next-task mode 分流 gate/contract.test.ts；resetTask 字段全清 state.test.ts；
  健康检查特征判定 audit.test.ts；尾部读/微缓存 board.test.ts。
- E2E（lab，四件套钉死）：failed→task reset→next-task 可取；chain reset→run 可启动；
  relay_next_task 默认转链（chain.lock 出现）；kill 守护→MCP 调用自动拉起。
- 验收命令见 proposal「验收概览」；全量 `npm test` 绿（基线 125+新增）。

## 实施波次（依赖/并行）
- 波次一（基建，可并行）：T1 配置定稿+doctor ｜ T2 守护加固+自愈 ｜ T6 详情落盘
- 波次二（依赖一波）：T3 模型接口+面板（依赖 T2 守护稳定）｜ T5 通道钉死（依赖 T1 config）
- 波次三：T7 详情 API+抽屉（依赖 T6/T2）｜ T8 重开一条龙（依赖 T3 路由框架）
- 波次四：T9 健康检查+审计门 ｜ T10 文档+部署（最后）

## 已知限制
- CLI 死读家目录模型配置（12-05 实验判死重定向/副本/env/`--model` 全部无效），
  模型切换是全局生效（桌面 app 新会话默认同步变化）——公子已拍板接受。
- 审计独立模型受同一限制不可行，靠审计门+健康检查兜底。
- 守护死亡的未知根因未完全复现（杂散请求击杀已排除），自愈+横幅保证可感知可恢复。
- 上游未来支持 `--model` 时，`runner.agent_cmd` 一行接入，本轮不做探测开关。
