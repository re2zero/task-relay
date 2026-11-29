# session-relay · BitFun（OpenBitFun）适配器

非插件目录适配：BitFun 无需打包安装，本目录提供**用户级钩子安装器** + 接入指引。
依据 [BitFun agent-hooks 文档](https://github.com/GCWing/BitFun/blob/main/docs/features/agent-hooks.md)（hooks 与 Codex 同名同形，未实测处已标注）。

## 安装

```bash
bash adapters/bitfun/install.sh              # 安装/升级（幂等，自动备份原 hooks.json）
bash adapters/bitfun/install.sh --uninstall  # 卸载
```

- 写入位置：用户级 `~/.config/openbitfun/config/hooks.json`（项目级钩子默认关闭，故不用项目级；用户级 `app.hooks.enabled` 默认开启）。
- 已有 hooks.json 会被**合并**而非覆盖，其他钩子条目原样保留。

## 装完有什么

| 能力 | 机制 | 状态 |
|---|---|---|
| 开场注入 | SessionStart 钩子（含压缩后，`source` 字段识别）→ `hookSpecificOutput.additionalContext` | ⚠️ 未实测 |
| 收尾拦回 | Stop 钩子 → `{"decision":"block","reason":…}`（BitFun 支持该 schema） | ⚠️ 未实测 |
| 接力操作 | 对 agent 说「接力 / 交接 / 初始化接力计划」；或把 [`../universal/SNIPPET-AGENTS.md`](../universal/SNIPPET-AGENTS.md) 并入项目 AGENTS.md | ✅ 可用 |
| 无人值守链 | `node ts/dist/src/relay.js run --max 8`（`RELAY_AGENT=bitfun`，`openbitfun exec --auto`） | ⚠️ 未实测 |

## 已知边界

- BitFun hook stdin 的字段以 Codex 文档为准；若 payload 不含 `session_id` 类字段，账本登记退化为 `adhoc`、Stop 拦回自动静默（开场注入不受影响，它只依赖 `.relay/` 文件）。
- BitFun 另有 `PreCompact/PostCompact` 事件，可做「压缩前强制交接」增强（当前用 SessionStart 的压缩后重锚定已够用，未实现）。
- 升级方式：`git pull` 后重跑 `install.sh`（安装器先清本插件旧条目再写入，路径变更也会更新）。
