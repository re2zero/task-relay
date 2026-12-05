# Changelog

> **版本策略（2026-11-29 起，公子定）**：插件版本号自 0.9.0 起**不随提交升级**，演进看本账本；**例外：0.9.1（2026-12-02，公子令，verify 超时修复发版）、0.9.2（2026-12-05，公子令，模型面板修正后整理发版——此后依旧不随提交升级）**。下方 0.8.0–0.12.0 等号码是当时的快照记录，仅作演进史查阅。

## 0.9.2 — 2026-12-05（公子令整理发版，含 0.13+0.14 全部演进）

- **升版 0.9.1 → 0.9.2**（公子令，解 pin 特例第二次；**重申：不随提交升级**）：marketplace.json / zcode+claude plugin.json / relay-mcp SERVER_INFO 四处同步；黄金样本无版本串，无需重生成。发版内容 = 0.13（五问题改造）+ 0.14（模型可用清单 API 目录过滤+切换去备份+守护/tee 竞态根修）两节，详见图内上方两节。
- **部署**：市场快照（dev-zero-relay）刷新 + 插件缓存切 0.9.2（installed_plugins 指向新缓存，0.9.0/0.9.1 缓存留存可回退）；MCP/技能面宿主热重载或下会话生效。

## 0.14（2026-12-05，模型可用清单对齐界面 + API 目录过滤 + 切换去备份，公子两令）

公子两问驱动：①「这些模型哪里来的，配置里没看到啊」——下拉框混入 7 个 opencode 幽灵型号（glm-5.2/glm-5.1/kimi-k2.6/deepseek-v4-flash/deepseek-v4-flash-vision-exp/hy4-preview/hy3）；②界面开启了 opencode 模型，刷新面板却没看到。当日三步实证拿到全貌：磁盘 `modelOrder` 是 **provider 目录缓存（19 个型号）**，而 opencode API `GET /models` **实际只供应 `deepseek-v4.1-flash`**；宿主运行时 `ListModels` 恰好列出 `opencode-go-chat-2/deepseek-v4.1-flash`（公子刚开启的）+ 各 account plan 型号，与「API 供应 ∩ 目录 − 显式禁用」完全吻合。第一版修正（仅认 `enabled:true`）据此推翻——enabled 规则只是显式开关，**界面开启态并不完整落盘，清单必须问 API**。

- **API 目录过滤（问题根修）**：`diagnostics` 新增目录拉取（`GET {baseUrl}/models`，openai-chat-completions 用 Bearer、anthropic-messages 试 `/v1/models`+x-api-key，5s 超时/组，5min 缓存，测试可注入 fetcher）；**可用 = API 供应 ∩ 目录 − `enabled:false`**，无规则=默认可用（CLI 实证可用，运行时亦然）；同 apiKey 多实例视为同一服务——端点继承组内带 `api` 块的成员（宿主 `opencode-go-chat-2` 无 api 块即靠此），归属 `providerOrder` 末位未禁用成员（镜像界面新建 `*-2` 为准）；account 类（无 key）拉不到目录，按磁盘规则展示；目录不可知的组整体不列并给警告（宁可少列不列幽灵）。`refreshModelCatalog` 接入看板 GET/POST 与 `relay doctor`（doctor 转 async）。
- **切换去备份（公子令：设置不需要备份）**：`selectModel` 删备份/回滚支路（`bak-relay-*` 三份滚动保留逻辑废）——tmp+rename 原子写本就保证中途失败原文件不动；审计 `model-switch.log` 保留（去 `backup` 字段）。前端文案同步（「原配置已自动备份」删）。宿主当日遗留 `.bak-relay-20261205-130418` 已清（删前验证：仅 defaultModelSelection 与现值异，余全同）。
- **顺带根修两处既有 flake（本轮全量连跑实证）**：①守护**先写注册表后 listen**——重载下 hubStart 见注册表即判就绪，首 GET 落在 bind 前直接 ECONNREFUSED，测试失败又跳过 api/stop → 泄漏守护毒化下一轮（13:11/13:13/13:14 三次泄漏皆此）；改为 listen 回调里写注册表 + bind 失败清注册表退场（不落「继续服务」兜底网）。②runner tee 日志 `file.end()` 不等 flush 就读 `out_tail`——重载下尾块丢失；改为等待 end 回调再结算。
- **测试**：157 例全绿（diagnostics：可用清单合成/API 过滤/同 key 归属/目录拉取失败警告/selectModel 三态拒绝与幂等，假 fetcher 注入；board_guard：无规则可切 + 禁用 400 + 不落 bak）。连跑三轮全绿确认 flake 根修；泄漏守护与陈旧注册表已清。
- **部署**：版本不升，sync-core 三适配器一致 + 0.9.1 缓存内容刷新 + 8770 宿主守护重启。宿主清单当场核对：`opencode-go-chat-2/deepseek-v4.1-flash`（api 证实）+ individual/start 两个 account GLM-5.3-Flash，与运行时 `ListModels` 一致（offpeak/highspeed 不在磁盘 providerRules，CLI 无法指向，不列）。

## 0.13（2026-12-05，五问题改造：模型切换·看板加固·通道钉死·详情·重开）

公子报告五问题，全部根因当日实证定位（含三组关键实验），按变更包 `.relay/spec/v0.13-board-and-recovery/` 双门放行实施。

- **无头模型看板切换（问题 1）**：当日实验链判死全部旁门——`zcode.cjs -p` 无 `--model`（实测 `Unknown option`；npm 无官方包，镜像版文档明文不支持且版本更旧）、无环境变量、`ZCODE_PERSONAL_PROVIDER_CONFIG_FILE` 副本重定向无效（model-io 日志判据：实际请求仍走家目录配置）、app-server 虽有 model 字段但 app 会话权限无法协议层指定。**唯一权威 = 家目录 `~/.zcode/v2/provider_config.json` 的 `defaultModelSelection`**（死读，坏值静默回落——与 BitFun HANDOFF-051 互证）。落地：看板 `GET /api/models`（enabled 判定）+ `POST /api/model/select`（校验→备份保留 3 份→原子写→重读校验→失败回滚→`model-switch.log` 审计）+ 侧栏「无头模型」面板一键切换（公子拍板：改全局默认，桌面新会话同步生效）。`relay doctor` 新命令：配置生效值一览 + 模型链路诊断（当场命中宿主 `new-provider` 坏值回落现场）。
- **看板守护加固+自愈（问题 2）**：当日实验修正调研推测——杂散请求（垃圾请求行/`OPTIONS *`/响应中途 RST/坏 URL）在 Node 20/22 全部不崩；「无响应」实为守护死亡后**前端静默冻结在最后一帧**+死亡无自动拉起。三层兜底（不赌单一根因）：守护 `uncaughtException/unhandledRejection` 不退场 + 逐请求 try/catch(500)+req/res error 监听；watchdog 每拍与 MCP 每次工具调用幂等 `hubStart()` 复活守护（`RELAY_NO_HUB=1` 逃生门）；前端断连红横幅（第 N 次+最后成功时间）+指数退避 5s→60s、恢复即消。降载：runs.jsonl/watchdog.log 尾读 64KB、audit 目录最近 20 份、`/hub.json` collect 2s 微缓存。
- **执行通道钉死（问题 3）**：实证「转发无头」约束不存在——next-task 输出末行就是「领取→直接开工」，0.12.0 只钉了续链未钉执行通道。`next-task --mode headless|local`（缺省读 `config relay.next_task_mode`，**默认 headless**）：headless 复用 `spawnChain` 拉无头链并返回「已转无头链，当前会话不要实施」；链忙返回「链已在跑」；受限环境回退本地指引并注明。MCP `relay_next_task` 同名参数 + description 明示「返回已转无头链时当前会话绝不要实施」；MCP 认领默认 `--by mcp`（与真 runner 可区分）；relay.md/SKILL.md「直接开工」文案全部分流改写。
- **任务详情+日志面板（问题 4）**：runner 每轮 stdout/stderr tee 落 `.relay/runs/T#-N.log`（原 inherit 直通控制台不变）+ 提示词落 `.prompt.md` + runs.jsonl 扩展 `prompt_head/out_tail/log`（stdout 结算前等待 flush 封顶 2s）。看板 `GET /api/task/<id>`（任务全量+该任务轮次线+提示词全文+日志尾）与 `GET /api/journal`（HANDOFF 列表+最新正文限 16KB）；抽屉新增四区块：提示词（折叠）/实时日志尾（doing 任务随 5s 轮询刷新）/轮次时间线/最新交接摘要。
- **失败重开一条龙（问题 5）**：lab 全链复现重开架空（`task todo` 后 attempts 残留→二次失败耗尽→next-task 只报「受阻」无指引；audit.rounds/used_rounds 无 CLI 重置）。落地：`task reset T#` 一条龙（todo+attempts/审计轮次/崩溃计数/租约/验收结果全清）；`task todo` 对齐轻量清理；`chain reset` 清障重启（used_rounds/used_restarts 清零+删 ALERT/watchdog.json/残锁/心跳）；next-task 受阻输出附 reset 指引；MCP `relay_task_reset`/`relay_chain_reset`；看板任务抽屉「↺ 重开此任务」按钮 + 项目卡「↺ 清障重启链」按钮（守护 spawn `RELAY_CLI_PATH` 同版本 CLI 落地，chain 锁新鲜时拒绝防误杀）。
- **健康检查防线（假完成兜底）**：结算前扫描本轮日志（尾 64KB）——`AI_APICallError/ECONNRESET/ETIMEDOUT` 等特征行 ≥5 行（config `runner.health_patterns` 可覆盖）判 `api_error`：验收「过」也作废回 todo 不置 done、不烧崩溃计数，runs.jsonl 记 `health` 字段。自报旁路封堵：`task done`/`task verify` 在审计开启时置 `audit.pending`（不静默放行），看板抽屉「未审计」徽章；无头轮提示词明示「结算归 runner，勿自行 verify/done」。
- **测试**：155 例全绿（125 基线→155：diagnostics/board_guard/runner 落盘与健康检查/gate 通道钉死与 reset 等新用例）；hub 生命周期守护拉起 flaky 加一次重试。
- **部署**：版本不升（0.9.1 pin），市场快照内容刷新（sync-core 三适配器一致）+ 守护重启；宿主废件清理（公子批）：`provider_config.headless.json.DEPRECATED-20261205`、`zcode-headless.sh.DEPRECATED-20261205`、`provider_config.json.bak-20261030`、`cli/config.json.bak`。

## 0.9.1 — 2026-12-02（修复：verify 超时单位）

- **修复：验收超时按秒计**：`MAX_VERIFY_TIMEOUT=600` 原按毫秒直传 `spawnSync` 的 `timeout`（Node 语义）＝**0.6s**，凡超 0.6s 的验收命令（多命令串联、任何像样的测试）必被判「验收超时（>600s）」置 failed——python `subprocess.run(timeout=600)` 秒语义移植丢单位所致，无头链结算（runner settle）与 `task verify` CLI 同被殃及。修法＝只在 spawnSync 边界换算 `timeoutSecs * 1000`（对齐 `audit.ts` `GIT_TIMEOUT * 1000` 先例），对外语义与文案不变。回归：新增「默认超时按秒计」用例（`sleep 1.5` 默认超时下必须通过；旧 `timeout=1` 用例在两种单位下都红，拦不住此 bug）。全量 125 绿、e2e 35/35、sync-core --check 三适配器一致；前后对照实证见 `.relay/findings.md` 2026-12-02 两条。
- **升版 0.9.0 → 0.9.1**（公子令，解 pin 特例）：marketplace.json / zcode+claude plugin.json / relay-mcp SERVER_INFO 四处同步；黄金样本无版本串，无需重生成。
- 已知边界（顺带记录，未动）：①600s 仍是硬上限，长验收（整包测试套件）超 10 分钟仍会超时——是否开 config 旋钮待公子拍板；②`task lint` 只读却会 bump plan.json 的 `updated` 时间戳；③`task verify` CLI 失败仍退出 0（历史既有）。

## 0.12.0 — 2026-11-29（通道钉死 + 注册闭环 + 引导分级）

公子实测三问驱动：接力通道抖动（定时触发/桌面接力/同会话续跑轮番出现）、计划建好面板没有、前期讨论无引导流程。三路探查定位根因后，公子拍板三决策：模型智能分级、approve 上 MCP（口头同意后代放）、代码级拉链。

- **通道钉死（代码级拉链）**：`handoff` 在 auto_relay 开启、链锁空闲、非无头环境时**由 CLI 直接 spawn 无头链**（复用 watchdog 的 `spawnChain`，日志 `.relay/chain.log`；`RELAY_NO_SPAWN=1` 可关闭）——通道不再依赖会话内模型照文案执行。spawn 成功/链已在跑都清 `pending_auto_relay`；失败才回退指引文案（保持置位，Stop 会拦）。**通道记账**：`state.json` 新增 `last_wakeup`（via=handoff-chain/already-running/session-start/stop-chain-active），哪条通道响应了自动接力可审计。**Stop 断链改造**：链活着（chainBusy）不拦直接放行；文案分支重排——无头链是第一指令，session-tool/CronCreate 指引绝不出现（`sessiontool.stopGuide` 删除）。**旧文案清除**：relay.md 的 CronCreate 排程指引（0.8.0 起四版未更新，cron 抖动第一来源）删除；`relay-chain.sh` zcode 分支补 `--mode yolo --surface terminal`（原样缺省=desktop 弹授权形态）并标注「旧环境兼容，zcode 勿用」；find 定位改 `sort -V`（字典序 0.9.x>0.10.x 翻车面）。**僵尸会话清扫**：SessionStart 把超 24h 仍 active 无交接的旧会话置 skipped（修 state.json 僵尸条目成因）。
- **注册闭环（看板漏注册根修）**：自报注册从 MCP tools/call 前置钩子**下沉到 relay.js 命令出口**（`selfReport`）——所有 CLI 子命令（Bash 直调 + MCP spawn）跑完且 plan.json 在场即 upsert，根除「先注册后建账」的时序拒收（全新项目首次 relay_task_add 必漏）与 /relay Bash 路径零注册；MCP 前置注册删除。**同名遮蔽修复**：`discoverProjects`/`discoverAllProjects` 去重键 name→绝对路径，同名不同目录项目互不顶掉，注册条目不再被同名扫描项遮蔽。
- **引导分级（门禁反旁路）**：0.9.0 内建的 clarify→design→plan→execute 双门状态机此前被三重旁路（直接建账写死 execute+双 approved、三通路不路由 new、执行器不读门），本次反制：**执行侧强制**——`plan.gateBlocked` 校验接入 `tryClaim`/`next-task`/`run`（新退出码 EXIT_GATE=6）/`watchdog checkOnce`（action=gated，不烧重启计数）：账本停在 clarify/design/plan 一律拒绝领取/执行/无人值守，快速路径（task add/migrate 直建）保持 execute 放行。**MCP 面补齐门禁工具**：`relay_new`（变更包+澄清五问，对齐 openspec proposal→review→execute）、`relay_approve`（门 1/门 2 放行，description 明示「仅用户明确同意后可调」；RELAY_HEADLESS/NO_AUTO 无人值守拒绝保留）。**分级文案**：SKILL.md 新增「节拍 0 · 需求分级」（小修直建 vs 成体系必走 new 双门）；relay.md 语义兜底补「规划/建计划/新需求→new」、优先工具清单补漏（relay_task_add/relay_digest）；SKILL/relay.md 的 handoff/auto/approve 段全部改为「脚本已拉链」语义。
- **测试**：126 例全绿（117→126，新增 gate.test.ts：gateBlocked 决策表/tryClaim 拦截/EXIT_GATE 且释放链锁/watchdog gated 不计数/僵尸清扫+last_wakeup/同名遮蔽去重）；黄金样本 lc-state.json 补 last_wakeup（回放逃生口 RELAY_NO_SPAWN=1，绝不真 spawn）；brief.test 锁定「无头链是第一指令」新铁律。
- **适配器**：zcode/claude-code 双侧 relay.md、SKILL.md、relay-chain.sh 同步 0.12.0 语义（claude 侧保留无 MCP 裁剪形态）。

## 0.11.0 — 2026-11-28（看板服务发现：自报注册 + 常驻化）

- **项目自报注册（公子拍板：不加工具，被调即注册）**：`relay_*` 九个 MCP 工具任一被调，当前项目自动 upsert 进机器级注册表 `~/.local/share/relay-board/registered.json`（`RELAY_BOARD_REGISTRY_DIR`/`XDG_DATA_HOME` 可覆盖；无 `.relay/plan.json` 的项目拒收；upsert 按 path 去重）。注册表与活进程注册表（hub.json）分离、持久。
- **发现 = 扫描 ∪ 注册**：`discoverAllProjects` 取并集——扫描兜底 `board.scan_roots` 内的老项目，注册覆盖任意目录（dtk-gpui 在 `~/deeprs` 这类扫描根外项目由此可见）；同名冲突扫描优先；合并结果回写 10s 发现缓存。注册条目带 source（auto/manual/scan），面板按来源显示清理按钮。
- **Hub 随宿主常驻**：relay-mcp 启动时幂等拉起看板守护（`hubStart` 已存活则跳过；失败仅 stderr 记日志不影响工具）——宿主在，看板就在，不再依赖手动 `board start`。`board start/stop/status` 与常驻守护共用同一注册表，语义不变。
- **面板手动清理**：总览项目卡右上角 ✕（仅 auto/manual 来源显示）→ `POST /api/unregister`；扫描发现的条目不可删（ok=false）。移除后项目下次调用接力工具自动重新注册——自报语义使然，面板提示已写明。
- **测试**：board.test.ts 增注册表两例（upsert 幂等/拒收/清理/陈旧自净；合并发现与扫描优先），116 例全绿。

## 0.10.0 — 2026-11-28（全量 TS 重写切换）

- **node 单运行时，python 内核退役**：`ts/src` 全 17 模块 + `relay.ts` 入口（零运行时依赖、NodeNext/strict、node:test），切换前以双引擎逐字对比 + 旧黄金样本（43 份）证明与 0.x python 行为逐字节一致，切换后以 `tools/make-golden.mjs` 重生成 TS 基线。`core/`、python 测试、make-golden.py 退役；CI 收敛单 ts 矩阵（node 18/22）；e2e 仅 ts 引擎。
- **入口全面换 node**：hooks.json（`${CLAUDE_PLUGIN_ROOT}/scripts/relay.js`）、命令/技能/relay-chain.sh/bitfun install.sh 文案、relay-mcp spawn node relay.js（process.execPath，免 nvm PATH）；`tools/sync-core.sh` 改同步 ts/dist/src 构建产物（安装免构建）；适配器 scripts 补 `package.json`（type:module，node<22 解析 ESM 必需，系统 /usr/bin/node v20 实弹复验）。
- **修复**：loadProfile 搜索路径多跳一级（适配器 scripts 布局找不到 profile）；runs.jsonl 序列化对齐 python（pyJson + 浮点 secs）；status 布尔输出 True/False（pyBool）；CHAIN_CMD 双写引擎名 wart；无头命令显式 `--mode yolo`（无人值守全权，公子要求默认完全访问）；`/relay` 命令 `$ARGUMENTS` 提为独立显式行 + 空值兜底 status + 自然语言语义兜底两级分发。

## 0.9.0 — 2026-11-28（Node MCP 控制面）

- **relay MCP 控制面（trellis 调研驱动，去 Python 化第一步）**：新增 `adapters/zcode-plugin/scripts/relay-mcp.mjs`——零依赖 Node 单文件（无构建步骤），MCP stdio（newline-delimited JSON-RPC）暴露 9 个结构化工具（status / next_task / task_add / task_claim / task_verify / task_set / note / handoff / digest），全部壳出已验证的 relay.py（Python 内核不动，无头/CLI Bash 路径不变）。plugin.json 增 `mcpServers`（`command:"node"` + `${CLAUDE_PLUGIN_ROOT}` + `cwd:${CLAUDE_PROJECT_DIR}`）——实证 ZCode 安装时把 `node` 改写为自家内置 runtime（android-emulator 同款机制），nvm PATH 风险不存在；服务器 spawn relay.py 时钉死 `ZCODE_PROJECT_DIR=<cwd>`（`project_root()` 环境变量优先于 cwd，防宿主多开继承串项目）。`task_set` 对 blocked 强制 reason；无 `.relay/` 一律 isError 引导 init，不诱导空调用；verify 超时 10min。trellis 0.6.7 调研结论（存档）：其产品是 Node 但钩子仍是 Python（`{{PYTHON_CMD}}` 占位符）、ZCode 被它归为 pull 型无钩子平台、task.json 账本无锁——本插件钩子集成与并发加固均领先，二者互补。
- **测试**：`tests/test_mcp.py` 8 例真实 JSON-RPC 往返（握手 / 9 工具清单 / 未知 method -32601 / 账本接线 / blocked-reason 拦截 / note 落盘 / 无 `.relay` 守卫），node 缺席整文件跳过；全套 178 绿。

## 0.8.0 — 2026-11-28（M1 流水线基建）

- **看板 v2→v3（T11+T12）**：`board.html` 升级为实施状态看板——阶段流水条（澄清→…→完成）、泳道 kanban（待办/进行中/已完成/失败/阻塞五列）、任务卡点击弹详情抽屉（验收命令/交付路径/依赖/审计意见）、轮次预算条、活心跳、watchdog 拉链计数；新增 `board.json` 第三输出。**`board start/stop/status` 守护化 Hub 服务**：自动发现本机所有带 `.relay` 的项目（`board.scan_roots` 可配），单端口多项目总览墙 + `?p=项目名` 切换，双 fork 脱离会话、注册表带进程启动时间防 pid 复用误判、`stop` 幂等防呆；`complete` 收尾时提醒停看板防遗忘；file:// 双击 = 静态快照，经 Hub 访问 = 每 5s 活刷新。XSS 防线为 payload `</` 转义 + JS 端 esc（单测锁定）。
- **看板 v3.1（T13，公子反馈）**：侧栏项目导航（状态点=心跳色/ALERT 脉冲，所见即所点，取代下拉切换）；总览页与侧栏底部新增**停止看板服务**按钮（`POST /api/stop` 受控停机，shutdown 走非 handler 线程防死锁，守护清注册表退场；停止页明示「任务与账本不受影响」+ 重开命令）；主题三态**跟随系统/深色/浅色**（localStorage 记忆，深色调板对齐 ZCode 桌面风格）；窄屏侧栏自动折叠为顶部条。**v3.2 头部重排（公子反馈）**：品牌简为「看板」；主题改三图标（◐跟随系统/☀浅色/☾深色）右置、当前态高亮；最右「⋯」菜单收纳「停止看板服务」；删除底部控制栏。项目头部徽标条升级为**图标化统计条**——门禁 ✓门1·✓门2（✓放行绿/◷待审琥珀/–未设灰）、心跳（●活/●超龄/○无记录）、⚑里程碑、⟳ watchdog 拉链数、活跃状态彩点计数（done 数由进度条表达，不再重复），每项带悬停释义，发丝线分隔取代胶囊堆叠。

- **变更包与门禁（T2）**：`/relay new` 建立 `.relay/spec/<name>/`（proposal/design/tasks）+ `CONSTITUTION.md`；`approve proposal|plan` 人工放行双门，无人值守会话拒绝；`archive` 收尾归档；`stage`/`gates` 入 v2 账本。
- **任务账本 v2（T1）**：`task add` 支持 `--deliver/--cleanup` 与多 `--depends` 累积；`task lint` 查依赖环/未知依赖/无验收/交付路径交集/粒度；`task claim` 为 CAS 租约（`--force` 抢占）；`plan.json`/`state.json` 全部锁 + 唯一临时文件。
- **runner L1（T3）**：轮级超时杀进程组、崩溃与无进展分离计数、连续崩溃退避、每轮心跳、预算熔断（`budget.max_rounds/used_rounds`）；`--lanes` 并行认领。
- **权限策略闸（T4）**：`PreToolUse`/`PermissionRequest` 钩子对 shell 命令确定性 deny（内置禁区不可删，项目可 `guard.extra_rules/exempt/tools` 扩展）；ZCode 严格 JSON schema 输出。
- **审计质量门（T5）**：`audit.enabled`（缺省 false）开启后独立审计会话，首行 PASS/FAIL；FAIL 打回并注入意见，超 `audit.max_rounds`（缺省 2）→ blocked + ALERT；`relay.py audit T#` 手动重审。
- **watchdog L2（T6）**：心跳+链锁+计划状态三判据、休眠免疫、`budget.used_restarts`/`max_restarts`、ALERT 幂等、`check/install/uninstall/status/reset`；systemd user timer（unit 自动补 node PATH）+ cron 退化打印。
- **看板（T7）**：`board.md` + `board.html` 同源投影（任务/轮次/审计/告警），结算/门禁/watchdog 侧自动刷新。
- **session-tool 通道（T8）**：能力表增 `session_tool`，交接/Stop 文案与 ZCode profile 按交互会话能力分流。
- **测试横切（T9）**：新模块单测补齐（165 项）、验收命令 `bash -o pipefail` 防尾管道吞失败、worker/审计提示词改 env 注入（`$`/反引号/引号原样单 argv）、golden 重生成回放绿。
- **E2E 与文档（T10）**：新增 `tests/e2e_pipeline.sh`（临时 relay-lab 全链 + 权限闸 + watchdog 拉链/ALERT/reset，mock agent 自清理）；README/PROTOCOL/ADAPTERS 补齐 `run` 退出码、L1/L2 配置、审计语义、权限入口（`--mode`/`/mode`，无项目级权限文件）、systemd PATH 与 cron 人工添加。

## 0.7.0 — 2026-10-27

- **接力换道：无头链成为主通道（实证驱动）**。2026-10-27 于 ZCode 0.17.0 实证：自动化开出的会话无权再排程（"already belongs to a scheduled task"）、自动化触发的提示词会 queue 回仍开着的属主会话而不开新会话、子 agent/无头环境拿不到 Cron 工具、CronCreate 契约禁止 prompt 再排程——cron 自续链封死。ZCode profile 的 `schedule_mode` 改为 `headless`：交接登记后自动拉起 `nohup … run --max 8` 无人值守链（真实新进程新会话，钩子实测在无头会话正常触发）；cron 文案降级为「单跳辅助」并如实告知限制；删除「交接后再次排程下一轮」的死路指引。缺省能力表 `schedule_mode` 收紧为 `manual`（保守缺省）。
- **账本并发加固（P0）**：`plan.json`/`state.json` 全部读改写走 fcntl 锁 + 唯一临时文件（原固定名 `.tmp` 并发下互相 `os.replace` 搬走对方文件 → FileNotFoundError；无锁认领 → 丢更新，6 进程实测 4 个同时「成功」）。新增 `task claim` **CAS 认领**：租约内被他人持有即拒绝并报持有人，`--force` 显式抢占；`next-task`、`run` 结算、handoff/skip/auto/milestone/complete 全部入锁。
- **并行执行（P2）**：`run --lanes N`（≤8）每轮同时派 N 个无头会话各认领一个任务，互斥由 CAS 租约保证；文件域冲突需在规划期用 `--depends` 表达。新增 `.relay/chain.lock` **链锁**防双链（重复拉起 rc=4）；子会话注入 `RELAY_HEADLESS=1`，简报按无头能力降级（无 ToolSearch/跨会话读取，只走交接文件）。
- **测试**：新增 `tests/test_concurrency.py`（CAS 拒绝/强制抢占/6 进程并发唯一赢家/链锁/双 lane 同轮分发）；黄金样本按新文案重生成（43 份）。

## 0.6.0 — 2026-10-24 — 2026-10-24

- **分层重构（Port / Adapter）**：core 拆为 `relay_core/` 包——`contract`（规范事件 ×6、规范响应 ×3：inject/block/none）+ `profiles`（每宿主一个 Profile：normalize 入站归一 / render 出站渲染）+ `capabilities`（能力表）。宿主知识（stdin 字段嗅探、输出 JSON 形状、脚本指路）全部移出内核；缺省 generic profile 与 0.x 行为**逐字节一致**（`tests/golden/` 黄金回放锁定，`tests/test_replay.py` 守护）。
- **「开新会话贴接力提示词」成为一等能力**（`schedule_mode`：cron-tool / headless / manual）：ZCode = CronCreate 排程 + 无头 `-p`；Claude Code / BitFun = 无头 CLI；pi / omp 未确认降级手动。交接后的【自动接力】指引与 Stop 断链防护文案按宿主能力分流——不再对没有调度器的宿主硬念 CronCreate。
- **适配器私有 profile**：`adapters/*/profile_<host>.py`（不随 core 同步）。hooks.json 传 `--profile zcode|claude`；BitFun 安装器用 `--profile-file`；pi 走规范 JSON（relay.ts 消费 `{action, text|reason}`）。
- **任务账本（`.relay/plan.json`）**：新增 `task add|list|done|blocked|todo|claim|verify`、`next-task`（依赖解析 + 领取指引）、`migrate`（旧 PLAN.md 一次性迁移）。任务真相迁到 plan.json（状态/依赖/验收命令/认领租约/重试计数），PLAN.md 的「里程碑/阶段拆解」变为渲染视图，散文段照旧自由维护；`phase` 命令在有无账本时分别路由 task / 旧刮取，行为兼容。
- **执行闭环（`relay.py run`，runner）**：`relay-chain.sh` 变薄委托。每轮提示词按任务账本**动态生成**（当前任务 + 验收要求）、认领租约（过期回收）、shell 验收轮后结算（通过→done / 失败→failed，手动验收未确认→释放重试）、**无进展熔断**（默认连续 3 轮账本无变化）、逐轮落 `runs.jsonl`。runner 给子会话注入 `RELAY_NO_AUTO=1`——无头链的排程权归 runner，防止双链失控。
- **稳健性**：state.json 原子写（tmp + os.replace）+ fcntl 跨进程锁（并发钩子不再互踩）；注入节流与写守卫计数入锁。
- **测试与 CI**：`tests/`（黄金回放 + 任务账本 + runner + 契约/profile，32 例）；GitHub Actions（py3.10/3.12 × `sync-core --check` + unittest）。`sync-core.sh` 升级为整目录同步（profile 文件不受影响）。
- 协议文档升 v0.4：分层架构、能力矩阵、数据契约 v2（plan.json / runs.jsonl）。

## 0.5.0 — 2026-10-24

- **磁盘工作记忆（吸收 planning-with-files 核心思想）**：`.relay/` 三层契约成型——`PLAN.md`（方向，新增「阶段拆解」）、`findings.md`（证据，append-only）、`journal/HANDOFF-NNN.md`（交接）。新增 `relay.py note "…"`（别名 `finding`）与 `phase add|done|list`，`handoff` 登记时提示本会话 findings 条数，防止证据只躺在上下文里。
- **钩子事件归一**：所有适配器改走单一入口 `relay.py hook <session-start|user-prompt|compact|stop|pre-tool|post-tool>`，宿主只做事件名映射；旧 `hook-session-start`/`hook-stop` 保留兼容。
- **提示锚点 + 节流**：新增 `UserPromptSubmit` 集成点。锚点（里程碑 + 未完成阶段 + 最近 3 条发现）**只在计划变化时注入**，未变化静默、每 5 轮强制重锚，压缩后清空节流记忆；单次目标 ≤300 字。新增 `relay.py digest` 供无钩子宿主手动前置。
- **ZCode/Claude 适配**：hooks.json 接入 `UserPromptSubmit`；Claude 另接 `PreCompact`（ZCode 无此事件，靠 `SessionStart(compact)`）。
- **BitFun 适配修正**：依据实查事实——handler 只支持 `type:"command"`（`process`+`args` 判非法）、不注入插件根变量、Stop 续跑上限 3 次；install.sh 增装 `UserPromptSubmit` 并加 `timeout`。
- **pi / omp 适配（新）**：`adapters/pi-extension/relay.ts`，用扩展 API 把 `session_start`/`input`/`context`/`turn_end` 映射到规范事件；`context` 事件前置锚点，`turn_end` 降级为提示（无 block 语义）。⚠️ 未实机验证。
- 文档：PROTOCOL 升 v0.3（文件契约三层 + §2.5 磁盘工作记忆与注入节流）；ADAPTERS 重写为事件归一表 + 各宿主实查事实；README 矩阵改为七列（含提示锚点）。

## 0.4.1 — 2026-10-09

- **Stop 提示分级（核心场景修正）**：接力大多发生在"里程碑做完了、agent 停了、上下文还很空"，而不是上下文将满。Stop 钩子现在从 PLAN.md 抽取「当前里程碑/下一步精确动作」注入提示，二选一：上下文充裕 → 直接继续推进（不要停）；上下文将满 → 才交接三步。strict_stop 语义从"必须交接"改为"必须表态：继续或交接"。
- **断链防护**：交接已登记但自动排程未做成时，Stop 拦回补排（按【自动接力】指引调 CronCreate），防止接力链条悄悄断掉。
- strict_stop 关闭时 Stop 提示降级为 additionalContext（尽力注入）。
- 技能节拍补强：完成里程碑不停下等待指示，读下一里程碑继续。

## 0.4.0 — 2026-10-05

- **自动接力（免人工触发）**：交接登记后模型自动用宿主调度器（CronCreate 一次性延时任务，默认 2 分钟）开新会话续作，链到计划完成。防重位 `pending_auto_relay` 由脚本维护（handoff 置位、新会话开场清除），排程 prompt 内含上一会话 sessionId 供 ReadSessionContext 接续。
- relay.py 新增 `auto [on|off|delay N]` 子命令；init 默认 `auto_relay:true / auto_relay_delay:2`；handoff 输出【自动接力】排程指引（含 prompt 全文）；SessionStart 简报标注「由自动接力排程唤起」。
- `/relay` 命令与技能新增自动接力编排节拍；排程失败自动退回手动路径。
- 文档：PROTOCOL 集成点表新增「自动排程」行；ADAPTERS 记录 deep-link 路由查证结论（无带提示词开新会话的通道）。

## 0.3.0 — 2026-10-05

- **修复**：PLAN 模板注释含 "RELAY:EXIT" 字样，导致无头链对全新计划误判"已完成"而秒退；停机条件改为精确匹配 HTML 注释形式 `<!-- RELAY:EXIT -->`，模板与提示词措辞同步收敛。
- **新增 BitFun（OpenBitFun）适配** `adapters/bitfun/`：用户级 hooks.json 安装器（SessionStart 开场注入 + Stop 收尾拦回，合并式/幂等/可卸载/可升级）、`RELAY_AGENT=bitfun` 无头链预设（`openbitfun exec --auto`）。依据其 agent-hooks 文档（与 Codex 同名同形），未实机测试。
- relay.py：新增 `-h/--help`；stdin 会话字段兼容 `session_id/sessionId/thread_id/conversation_id`；SessionStart 原因字段兼容 `reason/source`；支持 `RELAY_CLI` 环境变量指路（通用安装用）。
- 文档：ADAPTERS.md 补 BitFun 实查机制笔记；README 宿主矩阵与快速开始更新；universal 片段补「计划完成」动作。

## 0.2.0 — 2026-10-05

- 重构为多宿主 monorepo：`core/`（规范源）+ `adapters/{zcode-plugin, claude-code-plugin, universal}`。
- 新增宿主中立协议规范 `PROTOCOL.md`、适配指南 `docs/ADAPTERS.md`、universal `SNIPPET-AGENTS.md`（pi / omp / BitFun 等任意宿主经 AGENTS.md 接入）。
- `relay-chain.sh` 宿主可插拔：`RELAY_AGENT=zcode|claude|custom`（`RELAY_AGENT_CMD` 模板占位 `{prompt}/{cwd}`）；每轮提示词加 `[relay 第N轮]` 前缀，宿主会话列表可直接辨认接力会话。
- `tools/sync-core.sh` 保证 core 与各适配器脚本副本一致（`--check` 供 CI 防漂移）。
- 实测结论（ZCode 0.16.9）：无头 `-p` 会话写入与桌面端相同的 `session` 账本（task_type=interactive），界面可见、可 `--resume`。

## 0.1.0 — 2026-10-05

- ZCode 插件首发：计划（`.relay/PLAN.md`）+ 交接协议（`journal/HANDOFF-NNN.md` + 会话节拍）+ 接力自动化（SessionStart/Stop 钩子、`/relay` 命令、无头链脚本）。
- 通过 `zcode plugins validate` 与 12 项沙盒生命周期测试。
