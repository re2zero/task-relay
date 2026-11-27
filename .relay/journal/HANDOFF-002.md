# HANDOFF-002（会话 #2 → 会话 #3）
会话：sess_8bb2112a-0891-4b5c-b35d-b91167fff480（lane2）  日期：2026-11-27  基线：9b95276 + 工作区改动（T1/T4 均未提交）

## 一句话状态
M1 首波收口：T1（账本 v2，lane1）与 T4（权限策略闸，lane2）已 done；波2 待起跑——T2/T3 可直接并行，T7/T8 都会改 `cli.py`/`relay.py`，认领前必须先处理文件域冲突。

## 已完成（含证据）

### T4 权限策略闸（本会话）
- `core/relay_core/guard.py`（新）：`decide(tool, payload) -> None|"deny:原因"`。内置宪法禁区：`rm -rf` 绝对路径/家目录/通配、`sudo rm`、`mkfs`、`dd if=`、`git push --force`（`--force-with-lease` 放行）、`git reset --hard`、`git clean -f`、`> /dev/sd*` 块设备、`shutdown/reboot/poweroff/halt`。配置层：`.relay/config.json` 的 `guard.extra_rules / exempt / tools`；缺失或损坏时按空配置处理，内置禁区照常生效；判定纯 stdlib 正则 + 轻量 token 检查。
- 契约/内核接线：`contract.py` 增第 7 规范事件 `permission` 与 `deny` 响应；`engine.py::hook_guard` 供 `pre-tool` 与 `permission` 共用；`profiles.py` 归一 `tool_input`/`permission_mode`，deny 按宿主官方 schema 渲染，pre-tool/permission 静默时零输出。
- 适配器：`adapters/zcode-plugin/hooks/hooks.json` 增 `PreToolUse`（matcher `Bash`）与 `PermissionRequest`；`adapters/claude-code-plugin/hooks/hooks.json` 增 `PreToolUse`（Claude 无 PermissionRequest 事件）。core 已 `sync-core` 到三个适配器。
- 测试：`tests/test_guard.py`（新）15 项：规则表 19 条危险命令全拦、13 条安全命令零误伤、config 追加/豁免、畸形配置、钩子端到端 JSON schema、非 shell 工具不查、单次判定 <50ms。
- 验收：`python3 core/relay.py task verify T4` → done；`tail: Ran 15 tests in 0.709s / OK`。
- zcode profile 冒烟：`rm -rf /tmp/x` → `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"…"}}`；`git push --force` 走 permission → `decision:{behavior:"deny",message:…}`；`ls -la` 零输出。

### T1 账本 v2（lane1，本会话复核）
- `core/relay_core/plan.py` / `cli.py`：schema v2（`deliver/cleanup/audit/crash_count` 等）、`task lint`、`--depends` 累积修复、`--deliver/--cleanup` 参数。
- 复核：`python3 -m unittest tests.test_plan_v2` → 11 项 OK；`python3 core/relay.py task lint` → 10 个任务，0 错误 0 警告。

### 全量验证（本会话真实执行）
- `python3 -m unittest discover tests` → **Ran 63 tests, OK**
- `bash tools/sync-core.sh --check` → **core 与各适配器一致**
- `python3 -m unittest tests.test_replay` → 4/4 OK（含修复后的 golden 回放）

## 关键决策与死路
1. **ZCode 4.0 deny schema 与设计简写不同**：官方 bundle 的 zod 判别联合是 `PreToolUse → hookSpecificOutput.permissionDecision=deny + permissionDecisionReason`；`PermissionRequest → hookSpecificOutput.decision={behavior:"deny",message}`。设计文档里的 `{"decision":"deny","reason":...}` 会被严格 schema 判非法，已按官方形状实现；T10 权限闸演练请按此断言。
2. **`rm -rf` 的判定边界**：递归 + 强制，且目标为绝对路径/`~`/通配/上级目录 → deny（因此提案验收里的 `rm -rf /tmp/x` 会被拦）；任务清理默认的 `rm -rf .relay/work/<id>/` 是相对路径 → 放行。嵌套 `bash -c`、变量拼接、脚本文件内部删除不在纯正则覆盖范围，已写入 `guard.py` 与 `docs/ADAPTERS.md` 的边界说明。
3. **config 语义**：`exempt` 命中即放行（对所有规则生效，含内置禁区）；这是配置所有者（公子/项目）的显式决定，不是「权限全开」。`extra_rules` 坏正则会被忽略，不拖垮整表。
4. **失败策略**：guard 自身异常/配置损坏 → 放行，不让护栏故障卡死会话；内置规则仍生效（配置损坏只让自定义层失效）。
5. **测试基建两处修复（不改产品行为）**：① `tools/make-golden.py` 的 `base_env` 补剥离 `RELAY_NO_AUTO/RELAY_HEADLESS/RELAY_PROFILE/PROJECT_DIR/RELAY_PROJECT_DIR`——runner 注入的 `RELAY_NO_AUTO=1` 会让 golden 回放缺【自动接力】段；② `tests/test_replay.py` 增 `DATE_RE`，把 init 写入的日期归一为 `<DATE>`（否则过了 2026-10-27 回放必红）。
6. **verify 管道吞退出码风险（未改）**：`plan.run_verify` 用 `shell=True` 执行 `… | tail -3`，`/bin/sh` 的管道退出码取 `tail`，单测失败会被吞成通过（T4/T9 验收命令均如此）。建议 T9 或门禁 lint 统一包一层 pipefail 再执行；已记入 findings。
7. **波2 文件域冲突（重要）**：T7「看板」和 T8「session-tool 通道」都要在 `core/relay_core/cli.py` 注册命令/改 `core/relay.py` 命令表，T2 也要。技能纪律是「会改同一批文件的任务必须串成 depends」；当前账本三者都只依赖 T1，`run --lanes 2` 下一轮若同时命中会互相覆盖。**建议**：T2 先单独合入并在 `relay.py`/`cli.py` 预注册 `new/approve/board/watchdog` 等入口（占位返回「未实现」），T7/T8 只动各自新模块；或最小改动把 T7、T8 的 `depends` 加 `T2` 串行。T3 只动 `runner.py`，可立即与 T2 并行。

## 下一步精确动作
1. 读本文件后先跑 `cd /home/zero/projects/session-relay && python3 core/relay.py task list` 与 `task lint` 确认账本；
2. 处理波2 冲突（二选一）：
   - 推荐：先认领 **T2**，在 `core/relay.py` 命令表与 `core/relay_core/cli.py` 一次性注册 `new/approve/board/watchdog` 入口（可先占位），再放 T7/T8；
   - 或：把 T7、T8 的 `depends` 追加 `T2`（改账本前先与公子确认，避免推翻门2 批准的波次）。
3. **T3** 可与 T2 并行（只改 `core/relay_core/runner.py`，验收 `tests.test_runner_guard`）；
4. 每完成一卡立即 `task verify <T#>`；T2–T8 全绿后 T9（全量测试 + golden 重生成 + sync --check）→ T10（E2E + 权限闸演练 + README/PROTOCOL）。

## 风险与阻塞
- **工作区未提交**：T1+T4 全部改动、`.relay/` 均未 commit；HEAD 仍是 `9b95276`。commit 本地可做，push 须公子明示。
- **本机插件未升级**：`~/.zcode/cli/plugins/cache/dev-zero-relay/session-relay/0.7.0` 不含 guard；当前交互会话的钩子没有权限闸，需 T10 后发布/安装才真机生效。
- **并行 lane 共享工作区**：租约只保证任务不重复认领，不隔离文件；同一文件域必须靠 depends 串行（本会话已实际遇到 `relay.py` 并发编辑的 stale-read）。
- **guard 边界**：只拦命令文本直接出现的不可逆操作，不防脚本/变量/嵌套 shell；权限模式与审计轮仍是第二道防线。

## 上下文指针
- 设计：`.relay/spec/v1-autopilot/design.md` §3（guard）、§5（钩子接线）、§9（波次）
- 宪法：`.relay/CONSTITUTION.md` 安全禁区
- 实现：`core/relay_core/guard.py`、`core/relay_core/engine.py::hook_guard`、`core/relay_core/profiles.py::render_claude`、`adapters/zcode-plugin/hooks/hooks.json`
- 发现：`.relay/findings.md`（本会话 4 条 T4 发现）
- 会话：本会话 `sess_8bb2112a-0891-4b5c-b35d-b91167fff480`（lane2）；lane1 `sess_df656b1b-6749-4718-a733-c584c929e6e2`
