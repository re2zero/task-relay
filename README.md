# session-relay（会话接力）

把一个目标变成一串可验收的任务，用接力协议保障上下文无损，用统一执行器无人值守跑完它——**任务规划 → 自动完成 → 会话接力** 的 agent 自动任务管理插件。

上下文将满时不被动压缩失真，而是主动落盘交接、开新会话无损续作。磁盘是工作记忆：计划（`PLAN.md` / `plan.json`）定方向、证据（`findings.md`）记事实、交接（`HANDOFF-NNN.md`）给下一个会话——三层各有粒度，缺一层就会在压缩时失真。

![结构](docs/structure.svg)

> 架构（依赖只允许向下）：`ts/src/relay.ts` + `ts/src/relay_core/`（构建产物同步进适配器）（契约层 Port：规范事件 ×7、规范响应 ×4、能力表 ← 内核：engine/plan/runner/findings/brief/state）→ `adapters/`（每宿主一个 Profile：normalize + render + 能力声明，宿主知识只存在于这一层）→ `.relay/`（项目内数据契约，宿主无关）。
> 内核零宿主知识：能不能拦截续跑、注入走什么通道、**能不能开新会话贴接力提示词**，全部是能力表字段，内核按能力降级。协议正文见 [PROTOCOL.md](PROTOCOL.md)，适配指南见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 宿主支持矩阵

| 宿主 | 适配器 | 开场注入 | 提示锚点 | 收尾拦截 | 接力命令 | 开新会话贴提示词 | 无头闭环 | 状态 |
|---|---|---|---|---|---|---|---|---|
| ZCode | `adapters/zcode-plugin` | ✅ SessionStart（含 compact） | ✅ UserPromptSubmit（节流） | ✅ Stop | ✅ /relay | ✅ 代码级拉链 + `zcode.cjs -p`（MCP 面含 11 工具） | ✅ `relay.js run` | ✅ 已验证 |
| BitFun | `adapters/bitfun` | ✅ SessionStart | ✅ UserPromptSubmit（节流） | ✅ Stop | —（说「接力」） | ⚠️ `exec --auto`（无调度器） | ✅ | ⚠️ 钩子已装，未实机验证 |
| Claude Code | `adapters/claude-code-plugin` | ✅（同形钩子） | ✅ UserPromptSubmit | ✅ Stop + PreCompact | ✅ | ⚠️ `claude -p`（无调度器） | ✅ | ⚠️ 未实测 |
| pi / omp | `adapters/pi-extension` | 🟡 session_start → context 前置 | 🟡 input → context 前置 | 🟡 turn_end 提示（无 block） | ✅ registerCommand | ❌ 未确认 → 降级手动 | ❌ 待确认 | ⚠️ 未实测 |

> 所有适配器共用同一内核：宿主差异收敛进各适配器私有的 `profile_<host>.mjs`（事件名映射、payload 归一、输出渲染、能力表），逻辑不复制。任意其它宿主走 `adapters/universal`（AGENTS.md 自律 + `relay.js digest` 手动锚点）。贡献方式见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 快速开始

### ZCode（推荐路径）

1. 插件市场 → 添加 → 添加插件市场，粘贴本仓库根目录（含 `marketplace.json`）。
2. 个人 → dev-zero-relay → 会话接力 → 安装。
3. 项目里发 `/relay init` 开始；旧项目可 `/relay migrate` 升级出任务账本。
4. 上下文将满时交接后**脚本直接拉起无人值守接力链**（代码级拉链，默认开，链到计划完成；`RELAY_NO_SPAWN=1` 可关）；`/relay auto off` 可关，`/relay next` 是手动备用通道。

### 需求分级与门禁（0.12.0）

- **小修**（≤3 任务、路径清晰）：直接 `task add` 建账开干——直接建账视为已过双门。
- **成体系需求**（多任务/多里程碑/架构取舍）：`relay.js new "<目标>"` 建变更包（proposal/design/tasks + CONSTITUTION，阶段 clarify）→ 澄清问题逐条与用户对齐 → `approve proposal` 过门 1 → design + 建账 + `task lint` → `approve plan` 过门 2 → 才可实施。**门 2 未过，claim/next-task/run 一律被脚本拒绝（rc=6）**；approve 必须用户明确同意（无人值守会话内直接拒绝）。ZCode 插件另有 MCP 面的 `relay_new` / `relay_approve` 等 11 个工具。

### 任务化推进

```bash
node relay.js migrate                 # 旧 PLAN.md → plan.json 任务账本
node relay.js task add "实现登录" --verify "pytest tests/test_login.py -q" \
    --m M2 --depends T1,T2 --deliver src/login.py --cleanup "rm -rf .relay/work/T3/"
node relay.js task lint                # 依赖环/未知依赖/无验收/交付交集/粒度
node relay.js next-task                # 下一任务（缺省转无头链执行；--mode local 才就地领取）
node relay.js task claim T1 && node relay.js task verify T1
node relay.js task reset T1            # 失败任务一条龙重开（清零 attempts/审计轮次/崩溃计数）
node relay.js chain reset              # 熔断/ALERT 后清障重启（预算清零+删 ALERT/残锁）
node relay.js doctor                   # 配置生效值一览 + 模型链路诊断
node relay.js run --max 8              # 无人值守：认领→执行→验收→熔断
```

验收命令通过即 `done`、失败即 `failed`（runner 自动重试 ≤2 次）；没有验收命令的任务由模型手动验收（给证据后 `task done`）。`run` 逐轮落 `.relay/runs.jsonl`，任务账本连续 3 轮无变化即熔断。

> 注意：`task verify` CLI 即使验收失败也退出 0（打印「失败，已置 failed」）；验收结果看输出或账本状态，runner 内部用验收返回值结算。

### BitFun（OpenBitFun）

```bash
bash adapters/bitfun/install.sh   # 用户级钩子：开场注入 + 收尾拦回（幂等，可 --uninstall）
```

然后在被接力项目里对 agent 说「初始化接力计划」（或把 universal 片段并入项目 AGENTS.md 更稳）。

### 任意宿主（pi / omp / …）

1. 克隆本仓库到任意位置；
2. 把 [`adapters/universal/SNIPPET-AGENTS.md`](adapters/universal/SNIPPET-AGENTS.md) 内容并入项目的 `AGENTS.md`（或该宿主对应的指令文件），把其中的 `RELAY_CLI` 改成你构建的 `ts/dist/src/relay.js` 绝对路径；
3. 在项目里对 agent 说「初始化接力计划」即可，协议照常运转。

## 无人值守流水线（v1.0 autopilot）

```bash
cd <被接力项目>
node <仓库>/ts/dist/src/relay.js run --max 8                    # ZCode 无头闭环
node <仓库>/ts/dist/src/relay.js run --max 8 --lanes 2          # 两 lane 并行认领（≤8；互斥靠 CAS 租约）
RELAY_AGENT=claude node <仓库>/ts/dist/src/relay.js run --once   # 其它宿主；bitfun 同理
RELAY_AGENT=custom RELAY_AGENT_CMD='<宿主CLI> -p "{prompt}"' node <仓库>/ts/dist/src/relay.js run
```

每轮提示词以 `[relay 第N轮]` 开头，按任务账本动态生成（当前任务 + 验收要求）；**提示词与 cwd 只走 env（`RELAY_PROMPT`/`RELAY_CWD`），不进命令行**，任务标题里的 `$`、反引号、引号都原样作为单个 argv 传给宿主 CLI。退出条件：账本全 done / `<!-- RELAY:EXIT -->` / `state.json` done / 最大轮数 / 连续无进展 / 预算熔断 / **门禁未过（阶段 clarify/design/plan）**。逐轮日志 `.relay/runs.jsonl`，看板 `.relay/board.md` + `board.html` 在结算侧自动刷新。子会话注入 `RELAY_NO_AUTO=1`（排程权归 runner，防双链）与 `RELAY_HEADLESS=1`（简报按无头能力降级）。

**退出码**：`0` 计划完成 · `2` 达最大轮数 · `3` 连续无进展熔断 · `4` 已有链在跑（`chain.lock`）· `5` 预算熔断 · `6` 门禁未过。

### L1 执行器自愈

- **轮级超时双判据（0.12.0 前为 bd045c7）**：主判据无进展超时（`runner.round_idle_timeout_secs`，缺省 900s）——进程组 CPU 零增长判僵尸（权限卡死/挂死）；总时长安全网（`runner.round_timeout_secs`，缺省 7200s）只防病态绕圈。超时/负返回码记「崩溃」，与「无进展」分开计数。
- **崩溃与退避**：单任务累计崩溃 >2 → blocked 绕行；连续崩溃轮按 `runner.backoff_secs`（缺省 `[30,120,300]` 秒）退避，崩溃轮不推进 stall 熔断。
- **预算熔断**：每轮 `budget.used_rounds+1`（跨链持久，watchdog 重启不清零），达到 `budget.max_rounds`（缺省 40）→ 退出码 5，优先于 stall 判定。
- **失败重试**：shell 验收失败 → failed，runner 自动重试 ≤2 次（`attempts`）；手动验收未确认则每轮释放认领重开。

### L2 监护人 watchdog

```bash
node <仓库>/ts/dist/src/relay.js watchdog check       # 单次判定（systemd timer / cron 调这个）
node <仓库>/ts/dist/src/relay.js watchdog install     # 安装 systemd user timer（缺省 5min）
node <仓库>/ts/dist/src/relay.js watchdog status      # 心跳/链锁/重启计数/ALERT/定时器
node <仓库>/ts/dist/src/relay.js watchdog uninstall   # 停用并移除 timer
node <仓库>/ts/dist/src/relay.js watchdog reset       # 人工修复后清 ALERT 与重启计数
```

判据**同时成立**才拉链：计划未完 && `chain.lock` 可 flock（没有 runner 在跑）&& 心跳 mtime 超龄（缺省 600s）。拉链计数入 `budget.used_restarts`（跨检查持久）；期间任务状态有进展则清零，连续重启仍无进展达 `budget.max_restarts`（缺省 3）→ 写 `.relay/ALERT.md` 停手（幂等，等人工处置）。休眠唤醒按 `/proc/uptime` 与墙钟差免疫误判。交互会话的钩子也会 touch 心跳——有人用项目时 watchdog 不抢拉链。

无 systemd 时 `install` 只打印 crontab 行（**需人工添加**，不自动改用户 crontab）。unit 会带 `Environment=PATH=`（安装时自动探测 node 目录 + 标准 PATH）——本机 nvm/volta 的 node 不在 systemd user PATH 时也能工作；若安装环境解析不到 node，用 `watchdog.service_path` 显式指定。`loginctl enable-linger <user>` 可让 timer 在无人登录时也运行。

### 审计质量门与权限闸

- **审计轮**：`audit.enabled` 缺省 **false**（保持旧行为）。开启后，每个 shell 验收通过的任务再起一轮独立无头审计会话（提示词 = 验收标准 + 宪法清单 + deliver + git 裸文件；结论首行 `PASS`/`FAIL`，无有效结论按 FAIL）。FAIL → 任务回 `todo` 并把意见注入下轮简报；`audit.rounds > audit.max_rounds`（缺省 2，即第 3 次 FAIL）→ blocked + ALERT。结论落 `.relay/audit/<T#>-N.md`；手动重审 `relay.js audit T1`。**审计模型跟随宿主 CLI 默认**（CLI `-p` 死读家目录 `provider_config.json` 的 `defaultModelSelection`，无按运行指定模型入口；看板「无头模型」面板可一键切换全局默认，写前自动备份）。审计开启时自报 `task done`/`task verify` 置 `audit.pending` 不静默放行；结算前健康检查（`runner.health_patterns` 命中 ≥5 行）判假完成作废回 todo。
- **权限策略闸**：`PreToolUse`/`PermissionRequest` 钩子对 shell 工具命令做确定性 deny——`rm -rf` 绝对路径/家目录/通配、`sudo rm`、`mkfs`、`dd if=`、`git push --force`、`git reset --hard`、`git clean -f`、直写块设备、`shutdown/reboot/poweroff/halt`。项目可在 `.relay/config.json` 用 `guard.extra_rules` / `guard.exempt` / `guard.tools` 追加规则、豁免或声明额外 shell 工具名；配置文件损坏只影响项目自定义层，内置禁区照常生效。
- **权限入口**：ZCode **没有可版本化的项目级权限配置文件**，权限由 CLI `--mode` 或会话内 `/mode` 决定（无头 `-p` 缺省 yolo）；若宿主要求逐工具确认，无人值守链会停在授权上，这是环境配置问题而不是链的 bug。

### `.relay/config.json` 配置参考

```json
{
  "runner": {
    "round_timeout_secs": 7200,
    "round_idle_timeout_secs": 900,
    "backoff_secs": [30, 120, 300],
    "agent_cmd": null,
    "health_patterns": ["AI_APICallError", "ECONNRESET", "ETIMEDOUT", "upstream request failed", "provider .* unavailable"]
  },
  "watchdog": {
    "heartbeat_stale_secs": 600,
    "sleep_skip_secs": 60,
    "check_interval_secs": 300,
    "launch_args": ["run", "--max", "8"],
    "service_path": null
  },
  "audit": { "enabled": false, "max_rounds": 2 },
  "relay": { "next_task_mode": "headless" },
  "guard": {
    "extra_rules": [{"id": "no-drop-db", "pattern": "dropdb\\b", "reason": "删库（项目禁区）"}],
    "exempt": ["rm -rf \\.relay/work/"],
    "tools": ["MyShellTool"]
  }
}
```

- `runner.agent_cmd`：整条无头命令模板覆盖（等价 `RELAY_AGENT_CMD` 环境变量收进配置；上游 CLI 支持 `--model` 后可在此注入）。
- `runner.health_patterns`：结算健康检查的特征正则（命中行 ≥5 判假完成作废，见 0.13）。
- `relay.next_task_mode`：`next-task` 缺省模式，`headless`（默认，转无头链）｜`local`（当前会话就地实施）。

`budget.max_rounds` / `used_rounds` / `max_restarts` / `used_restarts` 在 `.relay/plan.json` 账本内（`task add` 自动建，缺省 40/0/3/0），`stage` / `gates` / `constitution` 也在账本内。`config.json` 缺失或损坏一律按空配置处理。

## 目录结构

```
ts/src/relay.ts            薄入口（构建产物 ts/dist/src/relay.js）：CLI 分发 + profile 加载
ts/src/relay_core/        内核包（零依赖 TS，编译到 ts/dist）：contract 契约 / profiles 画像基类 /
                          capabilities 能力表 / engine 七事件 / plan 任务账本 /
                          runner 执行闭环 / audit 审计轮 / watchdog L2 监护人 /
                          board 看板 / guard 权限闸 / spec 变更包与门禁 /
                          constitution 宪法 / findings 证据 / brief 文本 / state 原子账本
adapters/zcode-plugin/        ZCode 插件（本地市场清单在仓库根 marketplace.json；scripts/relay-mcp.mjs 为 MCP 控制面 11 工具）
adapters/claude-code-plugin/  Claude Code 插件（未实测）
adapters/bitfun/              BitFun 用户级 hooks 安装器
adapters/pi-extension/        pi / omp 扩展式适配（relay.ts + profile_pi.mjs）
adapters/universal/           AGENTS.md 片段 + 脚本副本
ts/src/relay_hub_daemon.ts    看板 Hub 常驻守护（多项目总览，随宿主 MCP 常驻）
docs/ADAPTERS.md          适配指南（契约层/Profile、事件归一表、能力矩阵、各宿主事实与坑）
tools/sync-core.sh        core → adapters 整目录同步（--check 防漂移；profile 不参与）
tests/                    黄金回放 + 账本/runner/审计/watchdog/看板/权限闸/契约测试
tests/e2e_pipeline.sh     T10 端到端演练：临时 relay-lab 跑全链（mock agent，自清理）
```

## 设计蓝本

无一站式开源现成方案，本插件组装生态里最成熟的模式：计划层取 task-master/OpenSpec 的「工件即真相」；协议层取 claude-handoff/baton 的链式交接与「先验证再写」反幻觉规则；接力层移植 claude-auto-handoff 的阈值闭环与 ralph-claude-code 的无头链式 + 熔断退出；分层取 Hexagonal（Port/Adapter）——宿主能力（含能否开新会话贴提示词）是适配器声明、内核消费的一张表。
