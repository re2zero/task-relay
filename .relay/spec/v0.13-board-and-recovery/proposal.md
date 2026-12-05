# 变更提案：五问题改造（无头模型看板切换·看板加固详情·执行通道钉死·失败重开·配置清障）

> 阶段：clarify（门1 审核材料）。答完「澄清问题与答复」后由负责人
> `/relay approve proposal` 过门1；未过门1 不进入设计/实施。

## 目标
修复公子 2026-12-05 报告的五问题，全部根因已实证定位（见背景），改造后达成：
1. 无头模型可在看板一键切换（写全局 `defaultModelSelection`，唯一可行通道）；
2. 看板服务自愈 + 断连可见化，不再静默冻结；
3. MCP 领任务默认转无头链执行（通道钉死）；
4. 看板任务详情含提示词 / 实时日志尾 / 轮次时间线 / 最新交接；
5. 失败任务一条命令（看板一键）重开，预算熔断一键清障。

## 背景与现状（全部实证，含今天 12-05 的三组实验）

### 问题 1：无头模型不可配置 → 假完成
- 无头通道 `zcode.cjs -p`（runner.ts:46-47）模型跟随宿主 CLI 默认。实测（12-05）：
  - `--model` 报 `Unknown option`（CLI 0.18.3）；npm 无官方包，镜像 `@wormw/zcode-cli`
    文档明文「不要使用未经解析器支持的 `--model`」且版本更旧（0.13.3）；
  - **模型选择死读真实家目录 `~/.zcode/v2/provider_config.json` 的
    `defaultModelSelection`**：副本重定向实验（`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE`
    指向 defaultModelSelection 改为 GLM-5.3-Flash 的副本）实测实际请求仍为
    `opencode-go-chat/deepseek-v4.1-flash`（model-io 日志 model.providerId 判据）；
    假 provider 静默回落。与 BitFun HANDOFF-051「死读」结论互证；
  - app-server 协议 createSession 虽有 model 字段，但 app 会话权限模式无法协议层指定，
    无头 Bash 卡批准，不能当主通道。
- **结论：看板接口写全局 `provider_config.json` 是唯一可行通道**（公子拍板），全局生效。
- 假完成的真正主通道是验收旁路（代码实证）：自报 `task done` 无验证直置 done
  （cli.ts:578-585）→ runner 结算早退、审计轮跳过（runner.ts:459-460）；自报
  `task verify` 绕审计门（cli.ts:547）；`audit.enabled` 默认 false；verify 判据仅退出码。

### 问题 2：看板时间长了无响应
- 守护死后**无任何自动拉起**（仅下一个 MCP server 加载时自愈）；前端 fetch 失败后
  **静默停在最后一帧**继续空转（board_html.ts:469-474,484）——「无响应无法刷新」的直接机制。
- 12-05 实测修正：「杂散请求击杀」未复现（OPTIONS */垃圾请求行/响应中途 RST/坏 URL
  全部不崩，Node 20/22 已兜住）；真实项目数据量小（deskhub .relay 3.4MB，响应 1ms），
  「IO 拖慢」当前不成立（长跑防御仍做，成本极小）。修复不赌单一根因：自愈拉起 +
  断连横幅 + 降载三层全覆盖。
- 宿主守护现跑插件缓存 0.9.1 构建产物，修复部署须走市场快照刷新。

### 问题 3：MCP 领任务后当前会话直接实施
- 「转发无头」约束不存在（全链路实证）：relay_next_task 工具描述与输出只给
  「领取→直接开工」（relay-mcp.mjs:53-60、cli.ts:642-658 实测输出）；relay.md:32、
  SKILL.md:33 明文「直接开工」；0.12.0 通道钉死只钉续链未钉执行通道。
- 交互会话执行是设计内合法路径，故加 mode 参数分流而非一刀切禁止。

### 问题 4：看板任务无详情
- 任务对象无提示词字段（每轮动态拼，从不落盘）、无进行度字段（runs.jsonl 每轮仅
  exit/secs）；看板不读 journal、无静态路由；board.json 已有 verify/result.tail/
  attempts/audit 字段未展示。

### 问题 5：失败不能手动重开
- lab 全链复现（12-05）：`task todo` 重开后 `attempts=1` 残留；二次失败 attempts=2
  后 next-task 只报「受阻：T1（failed）」无重开指引；`audit.rounds`/`budget.used_rounds`
  无 CLI 重置路径（须手改 plan.json）；ALERT.md 不清则 watchdog 永不拉链；看板纯只读。

### 配置清障（公子新增要求）
- relay 自创失败机制废件（BitFun HANDOFF-051 已标记待清）：
  `~/.zcode/v2/provider_config.headless.json.DEPRECATED-20261205`、
  `~/.local/bin/zcode-headless.sh.DEPRECATED-20261205`；
- 旧备份：`~/.zcode/v2/provider_config.json.bak-20261030`、`~/.zcode/cli/config.json.bak`；
- 插件侧精神：**不引入注定无效的配置项**（runner.model/audit.model 不做——CLI 死读家目录，
  配了也不生效，配了就是新坑）；`.relay/config.json` schema 定稿只含真实生效字段。

## 范围（In scope）
- 看板：守护加固（异常兜底+自愈拉起+降载）、断连横幅、模型切换接口与 UI 面板、
  任务详情 API 与抽屉改造（提示词/日志尾/轮次/交接）、重开与清障按钮；
- runner：每轮提示词与输出落盘（详情数据源）、输出健康检查（API 错误特征→轮作废）、
  spawn stdio 查实与修复；
- CLI/MCP：`relay_next_task` mode 参数（默认 headless，转无头链）、`task reset`、
  `chain reset`、next-task 受阻附重开指引、MCP 认领 `mcp:` 前缀；
- 配置：config.json schema 定稿（relay.next_task_mode / runner.agent_cmd / audit 段）、
  relay doctor 模型链路诊断；
- 文档：PROTOCOL / README / ADAPTERS / CHANGELOG 对齐；部署走市场快照刷新。

## 不做（Out of scope）
- 不做无头专用模型副本/重定向（实测无效，死路）；
- 不做审计独立模型（受同一 CLI 限制不可行；审计门靠 audit.enabled + 健康检查兜底）；
- 不做 SSE/WebSocket 推送（5s 轮询够用，改动大）；
- 不动全局模型文件的自动切换/定时切换（只做手动一键，写前备份）；
- 版本号不升（沿用 0.9.1 pin，演进记 CHANGELOG）。

## 澄清问题与答复
1. 目标用户与使用场景？——公子本人，ZCode 桌面单机，无人值守链 + 看板监控。
2. 验收条件？——见「验收概览」；五问题逐一对应可执行验收。
3. 硬约束？——全 TS 单运行时（Node）；零第三方依赖（原生 http）；守护只监听
   127.0.0.1；写全局配置文件必须备份+原子写+JSON 校验；版本号不升。
4. 冲突/依赖/迁移？——宿主守护跑的是插件缓存旧构建，部署必须刷新市场快照并重启
   守护（`relay board restart`）；`.relay/config.json` 现有 `board.scan_roots` 保留兼容。
5. 失败与回滚？——写全局配置前自动备份（保留最近 3 份），写坏可一键回滚备份；
   代码改动全 TS 有测试护栏（125 测试基线+新增用例）。

## 验收概览
- 模型切换：看板 POST `/api/model/select` 后 `python3 -c` 读
  `~/.zcode/v2/provider_config.json` 的 defaultModelSelection 断言变更+备份存在；
  切到禁用模型被拒（400）。
- 看板加固：kill 守护后 5s 内 watchdog/MCP 幂等拉起；前端断连横幅出现/消失。
- 通道钉死：MCP `relay_next_task`（默认）返回「已转无头链」且 `chain.lock`/runs.jsonl
  出现新链；`mode=local` 保持现行领取文案。
- 详情：跑一轮后 `GET /api/task/T1` 返回 prompt_head/out_tail/轮次线；抽屉四区块渲染。
- 重开：lab 里 failed 任务 `task reset` 后 attempts/audit.rounds/crash_count 归零；
  `chain reset` 后 used_rounds=0 且 run 可启动；看板按钮同效。
- 健康检查：注入含 `AI_APICallError` 输出的假会话 → 轮作废任务回 todo。
- 清障：四个废件删除（公子确认后）；`relay doctor` 输出模型链路诊断。
- 全量测试绿（基线 125 + 新增）。

## 风险与未决
- 全局模型文件为桌面 app 共享：app 内切换模型与看板接口并发写时以最后写入为准
  （低频，UI 提示）；写前备份兜底。
- 「杂散请求击杀」未复现，守护死亡的未知根因可能仍存在——自愈+横幅保证可感知可恢复。
- 上游 zcode CLI 未来支持 `--model` 时，`runner.agent_cmd` 即可整条注入（预留位）。
