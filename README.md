# session-relay（会话接力）

把一个目标变成一串可验收的任务，用接力协议保障上下文无损，用统一执行器无人值守跑完它——**任务规划 → 自动完成 → 会话接力** 的 agent 自动任务管理插件。

上下文将满时不被动压缩失真，而是主动落盘交接、开新会话无损续作。磁盘是工作记忆：计划（`PLAN.md` / `plan.json`）定方向、证据（`findings.md`）记事实、交接（`HANDOFF-NNN.md`）给下一个会话——三层各有粒度，缺一层就会在压缩时失真。

![结构](docs/structure.svg)

> 架构（依赖只允许向下）：`core/relay.py` + `core/relay_core/`（契约层 Port：规范事件 ×6、规范响应 ×3、能力表 ← 内核：engine/plan/runner/findings/brief/state）→ `adapters/`（每宿主一个 Profile：normalize + render + 能力声明，宿主知识只存在于这一层）→ `.relay/`（项目内数据契约，宿主无关）。
> 内核零宿主知识：能不能拦截续跑、注入走什么通道、**能不能开新会话贴接力提示词**，全部是能力表字段，内核按能力降级。协议正文见 [PROTOCOL.md](PROTOCOL.md)，适配指南见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 宿主支持矩阵

| 宿主 | 适配器 | 开场注入 | 提示锚点 | 收尾拦截 | 接力命令 | 开新会话贴提示词 | 无头闭环 | 状态 |
|---|---|---|---|---|---|---|---|---|
| ZCode | `adapters/zcode-plugin` | ✅ SessionStart（含 compact） | ✅ UserPromptSubmit（节流） | ✅ Stop | ✅ /relay | ✅ CronCreate + `zcode.cjs -p` | ✅ `relay.py run` | ✅ 已验证 |
| BitFun | `adapters/bitfun` | ✅ SessionStart | ✅ UserPromptSubmit（节流） | ✅ Stop | —（说「接力」） | ⚠️ `exec --auto`（无调度器） | ✅ | ⚠️ 钩子已装，未实机验证 |
| Claude Code | `adapters/claude-code-plugin` | ✅（同形钩子） | ✅ UserPromptSubmit | ✅ Stop + PreCompact | ✅ | ⚠️ `claude -p`（无调度器） | ✅ | ⚠️ 未实测 |
| pi / omp | `adapters/pi-extension` | 🟡 session_start → context 前置 | 🟡 input → context 前置 | 🟡 turn_end 提示（无 block） | ✅ registerCommand | ❌ 未确认 → 降级手动 | ❌ 待确认 | ⚠️ 未实测 |

> 所有适配器共用同一内核：宿主差异收敛进各适配器私有的 `profile_<host>.py`（事件名映射、payload 归一、输出渲染、能力表），逻辑不复制。任意其它宿主走 `adapters/universal`（AGENTS.md 自律 + `relay.py digest` 手动锚点）。贡献方式见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 快速开始

### ZCode（推荐路径）

1. 插件市场 → 添加 → 添加插件市场，粘贴本仓库根目录（含 `marketplace.json`）。
2. 个人 → dev-zero-relay → 会话接力 → 安装。
3. 项目里发 `/relay init` 开始；旧项目可 `/relay migrate` 升级出任务账本。
4. 上下文将满时交接后**自动排程新会话接力**（默认开，链到计划完成）；`/relay auto off` 可关，`/relay next` 是手动备用通道。

### 任务化推进（可选，0.6 起）

```bash
python3 relay.py migrate                 # 旧 PLAN.md → plan.json 任务账本
python3 relay.py task add "实现登录" --verify "pytest tests/test_login.py -q"
python3 relay.py next-task               # 依赖解析出的下一个可做任务
python3 relay.py task claim T1 && python3 relay.py task verify T1
python3 relay.py run --max 8             # 无人值守：认领→执行→验收→熔断
```

验收命令通过即 `done`、失败即 `failed`（自动重试 ≤2 次）；没有验收命令的任务由模型手动验收（给证据后 `task done`）。`run` 逐轮落 `.relay/runs.jsonl`，任务账本连续 3 轮无变化即熔断。

### BitFun（OpenBitFun）

```bash
bash adapters/bitfun/install.sh   # 用户级钩子：开场注入 + 收尾拦回（幂等，可 --uninstall）
```

然后在被接力项目里对 agent 说「初始化接力计划」（或把 universal 片段并入项目 AGENTS.md 更稳）。

### 任意宿主（pi / omp / …）

1. 克隆本仓库到任意位置；
2. 把 [`adapters/universal/SNIPPET-AGENTS.md`](adapters/universal/SNIPPET-AGENTS.md) 内容并入项目的 `AGENTS.md`（或该宿主对应的指令文件），把其中的 `RELAY_CLI` 改成你克隆的 `core/relay.py` 绝对路径；
3. 在项目里对 agent 说「初始化接力计划」即可，协议照常运转。

## 无人值守（实验性）

```bash
cd <被接力项目>
bash <仓库>/core/relay-chain.sh 8                      # 默认 ZCode 无头闭环（0.6 起等价 relay.py run）
RELAY_AGENT=claude bash <仓库>/core/relay-chain.sh 8   # Claude Code 无头闭环
RELAY_AGENT=bitfun bash <仓库>/core/relay-chain.sh 8   # BitFun 无头闭环（openbitfun exec --auto）
RELAY_AGENT=custom RELAY_AGENT_CMD='<宿主CLI> -p "{prompt}"' bash <仓库>/core/relay-chain.sh 2
```

每轮提示词以 `[relay 第N轮]` 开头，**按任务账本动态生成**（当前任务 + 验收要求；无账本时与 0.x 相同的通用提示词）。退出条件：任务账本全部 done / `<!-- RELAY:EXIT -->` 退出标记 / `state.json` done / 最大轮数 / 连续 3 轮无进展（熔断）。逐轮日志在 `.relay/runs.jsonl`。执行器给子会话注入 `RELAY_NO_AUTO=1`——无头链的排程权归 runner，防止双链失控。

## 目录结构

```
core/relay.py             薄入口：CLI 分发 + profile 加载
core/relay_core/          内核包（纯 stdlib）：contract 契约 / profiles 画像基类 /
                          capabilities 能力表 / engine 六事件 / plan 任务账本 /
                          runner 执行闭环 / findings 证据 / brief 文本 / state 原子账本
adapters/zcode-plugin/        ZCode 插件（本地市场清单在仓库根 marketplace.json）
adapters/claude-code-plugin/  Claude Code 插件（未实测）
adapters/bitfun/              BitFun 用户级 hooks 安装器
adapters/pi-extension/        pi / omp 扩展式适配（relay.ts）
adapters/universal/           AGENTS.md 片段 + 脚本副本
docs/ADAPTERS.md          适配指南（契约层/Profile、事件归一表、能力矩阵、各宿主事实与坑）
tools/sync-core.sh        core → adapters 整目录同步（--check 防漂移；profile 不参与）
tests/                    黄金回放（0.x 行为锁定）+ 任务账本 + runner + 契约测试
```

## 设计蓝本

无一站式开源现成方案，本插件组装生态里最成熟的模式：计划层取 task-master/OpenSpec 的「工件即真相」；协议层取 claude-handoff/baton 的链式交接与「先验证再写」反幻觉规则；接力层移植 claude-auto-handoff 的阈值闭环与 ralph-claude-code 的无头链式 + 熔断退出；分层取 Hexagonal（Port/Adapter）——宿主能力（含能否开新会话贴提示词）是适配器声明、内核消费的一张表。
