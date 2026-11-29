# pi / omp 适配（扩展式）

pi 与 omp 没有声明式 `hooks.json`，只有扩展 API（`pi.on(event, handler)`）。本适配器用一个
TS 扩展把宿主事件翻译成 `relay.js hook <event>`，从而复用 core 的同一套逻辑。

## 安装

```bash
cp relay.ts ~/.pi/agent/extensions/relay.ts    # pi
cp relay.ts ~/.omp/agent/extensions/relay.ts   # omp
export RELAY_CLI=/abs/path/to/session-relay/ts/dist/src/relay.js   # 写进 shell profile
```

`RELAY_CLI` 也可以直接写死成绝对路径；未设置时扩展全程静默（不影响宿主）。

## 事件映射

| 宿主事件 | relay 规范事件 | 行为 |
|---|---|---|
| `session_start` | `session-start` | 生成接力简报，下一轮 `context` 前置到用户消息 |
| `input` | `user-prompt` | 轻量重锚（计划未变则不重复注入） |
| `context` | — | 把待注入锚点拼到最新一条 user 消息前 |
| `turn_end` | `stop` | 未交接时用 `ui.notify` 提示（pi 无 block 语义） |
| `registerCommand("relay")` | — | 查看 `.relay/state.json` 状态 |

## 状态

⚠️ **未实机验证**：本机 pi 0.84.2 / omp 18.11.0 的扩展目录存在，但 CLI 可执行文件未在
PATH 中找到，因此事件名与返回值形状取自现有扩展 `~/.pi/agent/extensions/trinity_pi.ts`
的用法，尚未跑通端到端接力。跑通后请把结论补进 `docs/ADAPTERS.md`。

## 与钩子宿主的差异

- 无 `Stop` 阻断：只能提示，不能拦回会话；
- 无 `PreCompact`：压缩后靠下一次 `session_start` 或 `input` 重锚；
- 无自动排程：接力仍是手动开新会话（无人值守可用 `relay.js run`，需宿主无头调用已确认后配 RELAY_AGENT_CMD）。
