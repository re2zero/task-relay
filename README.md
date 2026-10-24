# session-relay（会话接力）

为「调查/需求之后需要多步、多会话推进」的长项目补上缺失的三件套：**计划 + 协议 + 接力**。
上下文将满时不被动压缩失真，而是主动落盘交接、开新会话无损续作。宿主中立，多适配器分发。

磁盘是工作记忆：计划（`PLAN.md`）定方向、证据（`findings.md`）记事实、交接（`HANDOFF-NNN.md`）给下一个会话——三层各有粒度，缺一层就会在压缩时失真。

![结构](docs/structure.svg)

> 架构：`core/`（协议规范源）→ `adapters/`（各宿主薄适配）→ `.relay/`（项目内数据契约）。
> 协议正文见 [PROTOCOL.md](PROTOCOL.md)，适配指南见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 宿主支持矩阵

| 宿主 | 适配器 | 开场注入 | 提示锚点 | 收尾拦截 | 接力命令 | 无头链 | 状态 |
|---|---|---|---|---|---|---|---|
| ZCode | `adapters/zcode-plugin` | ✅ SessionStart（含 compact） | ✅ UserPromptSubmit（节流） | ✅ Stop | ✅ /relay | ✅ zcode.cjs -p | ✅ 已验证 |
| BitFun | `adapters/bitfun` | ✅ SessionStart | ✅ UserPromptSubmit（节流） | ✅ Stop | —（说「接力」） | ✅ exec --auto | ⚠️ 钩子已装，未实机验证 |
| Claude Code | `adapters/claude-code-plugin` | ✅（同形钩子） | ✅ UserPromptSubmit | ✅ Stop + PreCompact | ✅ | ✅ claude -p | ⚠️ 未实测 |
| pi / omp | `adapters/pi-extension` | 🟡 session_start → context 前置 | 🟡 input → context 前置 | 🟡 turn_end 提示（无 block） | ✅ registerCommand | custom 模板 | ⚠️ 未实测 |

> 所有适配器共用同一个入口 `relay.py hook <event>`，只做事件名映射与输出包装；协议逻辑不复制。任意其它宿主走 `adapters/universal`（AGENTS.md 自律 + `relay.py digest` 手动锚点）。贡献方式见 [docs/ADAPTERS.md](docs/ADAPTERS.md)。

## 快速开始

### ZCode（推荐路径）

1. 插件市场 → 添加 → 添加插件市场，粘贴本仓库根目录（含 `marketplace.json`）。
2. 个人 → dev-zero-relay → 会话接力 → 安装。
3. 项目里发 `/relay init` 开始；上下文将满时交接后**自动排程新会话接力**（默认开，链到计划完成，无需人工触发）；`/relay auto off` 可关，`/relay next` 是手动备用通道。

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
bash <仓库>/core/relay-chain.sh 8                      # 默认 ZCode 无头链
RELAY_AGENT=claude bash <仓库>/core/relay-chain.sh 8   # Claude Code 无头链
RELAY_AGENT=bitfun bash <仓库>/core/relay-chain.sh 8   # BitFun 无头链（openbitfun exec --auto）
RELAY_AGENT=custom RELAY_AGENT_CMD='<宿主CLI> -p "{prompt}"' bash <仓库>/core/relay-chain.sh 2
```

每轮提示词以 `[relay 第N轮]` 开头，会话列表里可直接辨认。无头会话与交互会话写入同一会话账本（ZCode 已实测落库、界面可见、可 `--resume`）。

## 目录结构

```
core/                  规范源：relay.py（账本+钩子，纯 python3）、relay-chain.sh
adapters/zcode-plugin/        ZCode 插件（本地市场清单在仓库根 marketplace.json）
adapters/claude-code-plugin/  Claude Code 插件（未实测）
adapters/bitfun/              BitFun 用户级 hooks 安装器
adapters/pi-extension/        pi / omp 扩展式适配（relay.ts）
adapters/universal/           AGENTS.md 片段 + 脚本副本
docs/ADAPTERS.md       适配指南（事件归一表、各宿主事实与坑）
tools/sync-core.sh     core → adapters 同步（--check 防漂移）
```

## 设计蓝本

无一站式开源现成方案，本插件组装生态里最成熟的三层模式：计划层取 task-master/OpenSpec 的「工件即真相」；协议层取 claude-handoff/baton 的链式交接与「先验证再写」反幻觉规则；接力层移植 claude-auto-handoff 的阈值闭环与 ralph-claude-code 的无头链式 + 熔断退出。
