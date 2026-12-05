# 适配指南：把 session-relay 移植到新宿主

协议核心（`.relay/` 契约 + `ts/src/relay_core/` + 节拍规则）宿主无关。适配一个宿主 = **一份 Profile（适配器私有）+ 几个集成点的胶水**，不复制任何协议逻辑。

## 分层与依赖规则（0.6 起，只允许向下）

```
宿主层    钩子触发 / 命令 / 无头 CLI
适配层    profile_<host>.mjs（适配器私有）+ hooks.json + 命令/技能文本
契约层    relay_core.contract / profiles / capabilities —— 宿主知识的边界墙
内核层    engine（七事件）/ plan（任务账本）/ runner（执行闭环）/ findings / brief / state
数据契约  被接力项目根下 .relay/（宿主无关的真相）
```

**Profile 三件事**（`adapters/<host>/profile_<host>.mjs`，模块级 `PROFILE` 实例）：

1. `normalize(event, raw)`：宿主 stdin → 规范 payload（session_id / reason / prompt / tool_name / cwd）；
2. `render(event, response)`：规范响应 → 宿主输出文本（None = 不打印）；
3. `capabilities`：能力表（缺省继承 claude/zcode 同形假设）。

**规范响应 ×4**：`{"action":"inject","text"}` 注入上下文 / `{"action":"block","reason"}` 请求续跑 / `{"action":"deny","reason"}` 权限闸拒绝 / `{"action":"none"}` 静默。内核产出规范响应，Profile 渲染成宿主形状——缺省 generic 渲染 = claude/zcode 形（`hookSpecificOutput.additionalContext` / `decision:"block"` / `permissionDecision:"deny"`），（`ts/test/replay.test.ts` 黄金回放锁定；旧 python 测试已随 0.10.0 退役）。

## 能力表（内核策略的唯一宿主输入）

| 字段 | 取值 | 语义 |
|---|---|---|
| `inject` | `context` / `prepend` / `none` | 注入通道：hookSpecificOutput / 前置消息 / 不支持 |
| `block` + `block_limit` | bool + int | Stop 能否拦回续跑、上限次数 |
| `precompact` | bool | 有无独立 PreCompact 事件 |
| `schedule_mode` | `headless` / `manual` | **能否开新会话贴接力提示词**：无头 CLI 模板 / 只能手动（cron-tool 档已删——CronCreate 自续链实证封死） |
| `headless_cmd` | str 模板 | 无头命令，占位符 `{prompt}` `{cwd}` |
| `cross_session_read` | str / None | 跨会话上下文工具名；无则简报不引导 |
| `session_id` | `stdin+env` | 会话 id 来源 |

内核行为按能力降级（绝不 `if host == …`）：stop 拦截 `block 可用 → 拦回`；`仅可注入 → 尽力提示`；`皆无 → 静默靠自律`。自动接力（0.12.0）：headless 宿主由 CLI **代码级拉链**（`handoff` 直接 spawn `run --max 8`，`RELAY_NO_SPAWN=1` 关闭；指引文案仅作失败回退）；manual 请用户开新会话。state.json 的 `last_wakeup` 记录响应通道。

## 集成点

| 集成点 | 要做的事 | 缺省降级 |
|---|---|---|
| 1. 开场注入 | 宿主的会话开始事件 → `hook session-start` → 渲染注入 | 模型按节拍自查 |
| 2. 提示锚点 | 用户提交事件 → `hook user-prompt`（内核自带节流去重） | `relay.js digest` 手动前置 |
| 3. 收尾拦截 | 会话结束事件 → `hook stop`（内核自带分级：先推进/将满交接/断链补排） | 靠自律 |
| 4. 接力命令 | 斜杠命令 `/relay <init|next|task|next-task|status|handoff|skip|auto|run|…>` | 用户直接说「接力」 |
| 5. 无头闭环 | 确认宿主无头调用方式 → 能力表 `headless_cmd` 或 `RELAY_AGENT_CMD` 模板 | 手动逐会话 |

## 事件归一（所有适配器共用一个入口）

宿主事件名各不相同，但语义收敛到七个规范事件。适配器只做「事件名映射 + Profile 翻译」，逻辑全在内核：

| 规范事件 | 语义 | 内核行为 |
|---|---|---|
| session-start | 新会话 / resume / compact 后重锚 | 输出接力简报（上一会话、未完成任务、最近发现） |
| user-prompt | 用户每次提交 | 节流注入锚点：内容未变静默，5 轮强制重锚 |
| compact | 压缩前（宿主支持时） | 清空注入节流 + 强提醒核验落盘 |
| stop | 会话结束 | strict_stop 且可 block → 拦回；否则注入提示；皆无 → 静默 |
| pre-tool | 工具调用前 | 权限策略闸：`guard.decide` 命中不可逆操作 → deny（JSON 形状按宿主渲染） |
| permission | 权限请求（兜底第二闸） | 同 pre-tool；只拦不注入 |
| post-tool | 工具调用后 | 默认静默；`RELAY_WRITE_GUARD=1` 时每 3 次写操作催落盘 |

**一个事件只允许一个 owner**：如果同时装了别的规划类插件（如 planning-with-files），必须二选一挂 `user-prompt`/`stop`，否则两套 `block` 会互相吃掉宿主的续跑配额（ZCode/BitFun 均为 3 次）。

### 权限策略闸（deny 白名单）

- 接线：ZCode `PreToolUse`（matcher `Bash`）+ `PermissionRequest`（兜底第二闸）；Claude Code `PreToolUse`（matcher `Bash`）。二者都进 `guard.decide`，只检查 shell 工具的 `tool_input.command`。
- 内置禁区（CONSTITUTION 安全禁区，配置文件删不掉）：`rm -rf` 绝对路径/家目录/通配、`sudo rm`、`mkfs`、`dd if=`、`git push --force`、`git reset --hard`、`git clean -f`、直写块设备、`shutdown/reboot/poweroff/halt`。
- 项目配置 `.relay/config.json`：`{"guard": {"extra_rules": [{"id","pattern","reason"}], "exempt": ["正则"], "tools": ["额外 shell 工具名"]}}`；缺失/损坏按空配置处理，内置禁区照常生效。
- 输出按宿主严格 schema：`PreToolUse` 用 `hookSpecificOutput.permissionDecision=deny` + `permissionDecisionReason`；`PermissionRequest` 用 `hookSpecificOutput.decision={"behavior":"deny","message":...}`；放行时零输出。判定纯 stdlib 正则，单次 <50ms（`ts/test/guard.test.ts` 锁定）。
- 边界：变量拼接 / 脚本文件内部 / 嵌套 `bash -c` 的删除不在覆盖范围；本闸拦「命令文本里直接出现的不可逆操作」，不做沙箱。

### MCP 控制面（ZCode 专属，0.9.0 建、0.12.0 扩至 11 工具）

- `adapters/zcode-plugin/scripts/relay-mcp.mjs`（适配器私有，不参与同步）：零依赖 Node 单文件，MCP stdio 暴露 11 工具（status / next_task / **new** / **approve** / task_add / claim / verify / set / note / handoff / digest），全部 shell 出 relay.js，自身零业务逻辑；new/approve 是门禁入口（approve 须用户明确同意后模型才可代调）。0.12.0 起项目自报注册下沉到 relay.js 命令出口（`selfReport`），MCP 侧不再前置注册。
- plugin.json `mcpServers` 写 `command:"node"` + `cwd:${CLAUDE_PROJECT_DIR}`；ZCode 安装时把 `node` 改写为自家内置 runtime（实证：android-emulator 同款，进程 exe = `/opt/ZCode/zcode … __zcode-plugin-host`）——无 nvm PATH 问题，这是 ZCode 专属能力，其他宿主不适配。
- spawn relay.js 时钉死 `ZCODE_PROJECT_DIR=<cwd>`：`project_root()` 环境变量优先于 cwd，防宿主多开时继承串项目。
- 边界：`run` / `board` / `audit` / `migrate` / `watchdog` 不进 MCP 面（重操作 / 长时操作保留 Bash 显式路径）；会话无 MCP 工具（无头 / CLI）自动退回 Bash，两路等价。
- 测试：TS 侧暂无 MCP 专用测试（旧 `tests/test_mcp.py` 已随 python 退役）；MCP 面靠端到端冒烟验证。

### 无人值守、L2 与宿主环境（宿主无关，但环境有宿主差异）

- `relay.js run` 的 L1 自愈与 `watchdog` 的 L2 判据都在内核，配置见根 README 的 `.relay/config.json` 参考。适配器不复制这些逻辑，只需保证宿主无头 CLI 能被 `RELAY_AGENT_CMD` / `headless_cmd` 模板正确调用。
- **systemd unit 的 PATH**：`watchdog install` 生成的 service 会写 `Environment=PATH=<install 时探测到的 node 目录 + 标准 PATH>`。原因：systemd user manager 的 PATH 通常不含 nvm/volta 等用户态 node，而 ZCode 预设要执行 `node zcode.cjs`。若安装时的 shell 也解析不到 node，设 `watchdog.service_path` 显式指定；装完用 `systemctl --user list-timers` 与 `journalctl --user -u <unit>` 验证，而不是只看 install 成功。
- **cron 退化**：无 systemd（容器/WSL1）时 `watchdog install` 只打印 crontab 行，**必须人工添加**；`uninstall` 不会替你删用户 crontab。
- **审计模型**：审计轮跟随宿主 CLI 的默认模型（不传 `--model`，也不写死模型名）；宿主换默认模型，审计随之变化。
- **权限入口**：ZCode 没有可版本化的项目级权限配置文件；权限由 CLI `--mode` 或会话内 `/mode` 决定（无头 `-p` 缺省 yolo）。权限闸钩子是兜底，不替代宿主权限模式。若宿主对每个工具都要人工确认，无人值守链会停在授权上。
- **演练纪律**：在临时项目里演练 watchdog/runner 时用 `RELAY_AGENT=custom` + mock 命令；否则 watchdog 拉起的子链会按宿主的无头预设起**真实**会话（会烧模型、也可能改临时目录之外的文件）。

## 目录约定

```
adapters/<host>-plugin/
  .zcode-plugin/ | .claude-plugin/ | <该宿主的清单目录>
  profile_<host>.mjs                # 适配器私有：normalize/render/能力表（不参与同步）
  scripts/relay-mcp.mjs            # 适配器私有：MCP 控制面（仅 zcode，不参与同步）
  skills/session-relay/SKILL.md    # 协议正文（宿主化路径提示）
  commands/relay.md                # 集成点 4
  hooks/hooks.json                 # 集成点 1/2/3（args 带 --profile <host>）
  scripts/relay.js + relay_core/    # 由 tools/sync-core.sh 从 ts/dist/src 同步（构建产物），勿手改

adapters/pi-extension/              # pi / omp：扩展式适配（扩展 + profile_pi.mjs）
adapters/universal/                 # 任意宿主：AGENTS.md 片段 + 脚本副本（缺省 generic profile）
adapters/bitfun/                    # BitFun：install.sh 用 --profile-file 指向 profile_bitfun.mjs
```

改完运行 `bash tools/sync-core.sh`（CI 用 `--check` 防漂移；profile 文件不在同步范围），并跑该宿主的校验器（ZCode：`zcode plugins validate adapters/zcode-plugin`）。

## 已知宿主笔记

### ZCode（参考实现，已验证）

- 钩子恰好 7 事件：`SessionStart`（matcher: startup/resume/clear/**compact**）、`UserPromptSubmit`、`PreToolUse`、`PermissionRequest`、`PostToolUse`、`PostToolUseFailure`、`Stop`。**无 PreCompact**——压缩后重锚靠 `SessionStart(compact)`。
- 两种写法：`type:"process"` + `args[]`（不经 shell，`timeoutMs` 毫秒）与 `type:"command"` 字符串（`timeout` 秒）。**同一 handler 混用两套字段会被丢弃**。本适配器用 process 型。
- 钩子 stdin 有 `session_id`、`tool_name`、`tool_input`、`permission_mode`；输出严格 JSON（多键即校验失败）：`{"hookSpecificOutput":{"hookEventName":...,"additionalContext":...}}`；Stop 严格模式用 `{"decision":"block","reason":...}` 请求续跑，**上限 3 次**；PreToolUse 权限拒绝用 `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":...}}`，PermissionRequest 用 `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":...}}}`（2026-11-27 于 4.0 bundle schema 核对）。
- 变量：插件钩子注入 `${CLAUDE_PLUGIN_ROOT}`/`${ZCODE_PLUGIN_ROOT}`、`${CLAUDE_PROJECT_DIR}`、`${CLAUDE_SESSION_ID}`。
- 配置文件钩子默认关闭（`hooks.enabled:true` 才生效）；插件钩子存在时 runner 自动启用——"钩子不触发"最常见的假因。
- 无头：`node /opt/ZCode/resources/glm/zcode.cjs -p <prompt> --mode yolo --surface terminal --cwd <dir>`（yolo 全权；`--surface terminal` 钉死——desktop surface 会无视 yolo 仍弹授权，terminal 面权限归 CLI 自判；代价：terminal 会话不上界面列表，透明度由看板/runs.jsonl 承担）；会话落 `~/.zcode/cli/db/db.sqlite`。**无头会话实测触发插件钩子**（SessionStart 正常登记账本）；无头环境无 ToolSearch（deferred 工具不可加载），跨会话读取不可用，接力只走交接文件。
- **开新会话贴提示词**：主通道 `headless`（无头链，`run` 驱动）。**cron-tool 已降级为单跳辅助**——2026-10-27 于 0.17.0 实证：①自动化触发的 prompt 若属主会话仍开着会以 `delivery=queue` 塞回属主会话，不开新会话（`db.sqlite` `session_input` 实录）；②自动化开出的会话再调 CronCreate 被拒 "already belongs to a scheduled task"；③子 agent 与无头环境拿不到 Cron 工具；④CronCreate 工具契约明文禁止 prompt 再排程。cron 自续链不可行，一次排程最多开出一个新会话。0.12.0 定论：cron-tool 能力档与全部 CronCreate 指引文案已删，无人值守续链只走代码级拉链的无头链；Stop 断链文案只给无头链指令（session-tool 的 stopGuide 已删，CreateSession 界面会话仅看管辅助）。
- **L2 定时器注意**（2026-11-28 实机演练）：ZCode 预设依赖 `node`，本机 node 在 nvm 目录（`~/.config/nvm/.../bin/node`），而 systemd user 的 PATH 不含它。`watchdog install` 现已自动把 `shutil.which("node")` 所在目录写入 unit 的 `Environment=PATH=`；装完用 `systemctl --user list-timers`、`systemctl --user status <unit>.service`、`journalctl --user -u <unit>.service` 验证实际执行，不要只看 install 输出。timer 的 `OnBootSec=2min` 在开机已久时启用会立即触发一次，演练时先把账本置为不拉链（如 `budget.max_restarts=0`）或用空账本。
- **审计模型**：审计轮不传模型参数，跟随 ZCode CLI 默认模型。模型机制（2026-12-05 实证）：CLI `-p` **死读家目录 `~/.zcode/v2/provider_config.json` 的 `defaultModelSelection`**——`--model` 旗标不存在（0.18.3 实测 `Unknown option`）、`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 副本重定向无效（model-io 日志判据）、坏值（providerId 不在清单）**静默回落**。换模型 = 改该文件（看板「无头模型」面板一键切换，写前自动备份；全局生效，桌面新会话默认同步变化）。
- **权限入口**：无项目级权限配置文件；用 CLI `--mode`（`--prompt` 缺省 yolo）或会话内 `/mode`，钩子闸只是确定性兜底。
- 清单：`.zcode-plugin/plugin.json`；本地市场：根级 `marketplace.json`。

### Claude Code（未实测）

- 事件同形且另有 `PreCompact`（增强点，已接入 `hook compact`）；钩子用 `type:"command"` 字符串 + `${CLAUDE_PLUGIN_ROOT}`，`timeout` 单位为秒；清单 `.claude-plugin/plugin.json`。权限闸已接 `PreToolUse`（matcher `Bash` → `hook pre-tool`）；Claude Code 无 PermissionRequest 事件，兜底由 PreToolUse 单闸承担。
- 无头：`claude -p <prompt>`。**开新会话贴提示词**：`headless`——无调度器，交接后跑 `relay.js run --once` 或请用户开新会话；无 ReadSessionContext，简报不引导跨会话拉取。

### BitFun / OpenBitFun（GCWing/BitFun，已装未实机验证）

- Rust 运行时 + Tauri 桌面，可执行名 `openbitfun`；**hook 契约 = Codex**（"A Codex hook script runs in OpenBitFun unchanged"）。
- 事件 11 个：`PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart, SessionEnd, UserPromptSubmit, SubagentStart, SubagentStop, Stop`。
- handler 字段仅 `type`/`command`/`commandWindows`/`timeout`/`statusMessage`——**只支持 `type:"command"` 字符串，写 `process`+`args` 会被判非法**（与 ZCode 相反，勿直接复用 hooks.json）。
- **不注入插件根变量**（`PLUGIN_ROOT` 明确不支持）：命令必须是可解析路径，本适配器用 `RELAY_CLI=<abs> node <abs> --profile-file <abs> hook <event>` 形式。
- stdin：`session_id, cwd, hook_event_name, model, permission_mode`；`SessionStart` 带 `source`、`UserPromptSubmit` 带 `prompt`、`Stop` 带 `stop_hook_active`。已知 `transcript_path` 恒为 null。
- 输出：exit 0 时 stdout 按 JSON 解析，支持 `hookSpecificOutput.additionalContext` 与 `decision:"block"+reason`；exit 2 = 阻断。**Stop 续跑上限 3 次**。
- 配置位置：用户级 `~/.config/openbitfun/config/hooks.json`（默认启用）；项目级 `<workspace>/.openbitfun/config/hooks.json`（需 `app.hooks.project_hooks_enabled:true`，默认关）。
- 无头：`openbitfun exec "<prompt>" --auto`。**开新会话贴提示词**：`headless`。
- 适配：`adapters/bitfun/install.sh` 装 `SessionStart` + `UserPromptSubmit` + `Stop`（合并式、幂等、可 `--uninstall`）。

### pi（badlogic 0.84.2）/ omp（Oh My Pi 18.11.0）

- **无 hooks.json**，只有扩展 API：`pi.on(event, handler)` + `pi.registerCommand`；事件观察到 `session_start / input / before_agent_start / context / turn_end / tool_call / tool_result`。
- 注入通道：`context` 事件可改写 `messages`（把锚点拼到最新一条 user 消息前）；`input` 事件返回 `{action:"handled"}` 可中止整个 agent loop（本适配器不用，避免吞掉用户输入）。
- **无 block 语义**：`turn_end` 只能 `ctx.ui.notify` 提示，不能拦回会话；也无 `PreCompact`。能力表 `block:false` + `inject:prepend`，内核自动降级。
- 适配器：`adapters/pi-extension/relay.ts`（事件映射到 `relay.js --profile pi hook …`，出站为规范 JSON `{action,text|reason}`）。⚠️ 未实机验证——本机扩展目录存在但 CLI 未在 PATH 中，事件形状取自现有扩展 `trinity_pi.ts`。
- 指令文件：`~/.pi/agent/AGENTS.md`、`~/.omp/agent/AGENTS.md` → universal 片段直接可用。
- 无头：`pi -p` / `omp -p` **未确认**——`schedule_mode: manual`；确认后填 `headless_cmd` 即升 `headless`。

## 新增宿主 PR 清单

1. 新建 `adapters/<host>/profile_<host>.mjs`（normalize/render/能力表——**先查证三件事**：stdin 字段、输出 schema、能否开新会话贴提示词）；
2. 事件名映射到 `relay.js --profile <host> hook <规范事件>`，不要复制协议逻辑；
3. 能实现几个集成点算几个（hooks.json / 命令 / 技能），其余靠能力降级；
4. `bash tools/sync-core.sh` 同入脚本副本（profile 文件不受影响）；
5. 在本文件追加宿主笔记（事件名、输出 schema、变量、续跑上限、无头调用、已验证程度），更新根 README 的宿主支持矩阵与 CHANGELOG；
6. 为新 profile 补一条 `ts/test/profiles.test.ts` 用例。
