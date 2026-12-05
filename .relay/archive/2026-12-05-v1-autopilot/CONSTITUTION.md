# 项目宪法：session-relay

> 所有阶段的产物（design/tasks/代码/审计）都对照本宪法审查；审计轮的检查清单由本文件生成。
> 修改宪法 = 修改游戏规则，须经公子确认。

## 验收纪律

1. **验收命令必须真实执行**：模型自评「应该能过」无效；verify 命令非零即失败。
2. **黄金回放不破**：`tests/test_replay.py` 逐字节回放是行为守护；破坏即回退（文案变更须重生成 golden 并说明）。
3. **全测试绿才叫完成**：`python3 -m unittest discover tests` 通过是 done 的前提。

## 工程规约

4. **纯 stdlib**：core 不引第三方依赖；cp -r 目录同步纪律不破（`sync-core --check` 必须绿）。
5. **分层不越界**：宿主知识只进适配器 profile；core 不感知具体宿主（PROTOCOL.md 契约）。
6. **钩子轻量**：钩子内联同步阻塞会话——只做 touch/短文本，<50ms，禁重活禁网络。
7. **结论一律落盘**：跨会话传递只认文件（账本/audit/journal/board），不信会话记忆。

## 安全禁区（权限全开也不放行）

8. **不可逆操作禁令**：`rm -rf /`、`sudo rm`、`mkfs`、`dd if=`、`git push --force`、`git reset --hard`、
   `git clean -fd`、裸块设备写入、shutdown/reboot——钩子白名单确定性拦截。
9. **推送须公子明示**：commit 本地可做，push/发外部服务必须公子明确授权。

## 产物纪律

10. **中间产物入 scratch**：任务工作产物一律写 `.relay/work/<task>/`；交付物只进 `--deliver` 登记路径。
11. **done 前清理**：结算时 cleanup 命令确定性执行；`git status` 裸文件 = 未完成。
12. **文档随行**：行为变更同步 README/PROTOCOL/ADAPTERS；死路与实证结论追加进 PLAN.md 决策记录。
