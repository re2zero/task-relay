// constitution —— 项目宪法：验收标准/工程规约/安全禁区/产物纪律。
//
// 一次制定、多计划复用；`.relay/CONSTITUTION.md` 是人读真相，审计轮的检查
// 清单由 load() 的正文生成（T5）。ensure() 只在缺失时落模板，绝不覆盖项目
// 已经写好的宪法。

import fs from "node:fs";
import path from "node:path";
import * as st from "./state.js";

export const CONSTITUTION_FILE = "CONSTITUTION.md";

export const DEFAULT_TEMPLATE = `# 项目宪法：{project}

> 所有阶段的产物（design/tasks/代码/审计）都对照本宪法审查；审计轮的检查清单由本文件生成。
> 修改宪法 = 修改游戏规则，须经项目负责人确认。

## 验收纪律

1. **验收命令必须真实执行**：模型自评「应该能过」无效；verify 命令非零即失败。
2. **行为守护不回退**：既有测试/黄金回放是行为契约；破坏即回退，或重生成样本并说明。
3. **全测试绿才叫完成**：测试套件全绿是任务 done 的前提。

## 工程规约

4. **依赖最小**：核心实现不引非必要第三方依赖（本仓库：纯 stdlib）。
5. **分层不越界**：宿主相关逻辑只进适配器；核心不感知具体宿主。
6. **钩子轻量**：钩子内联阻塞会话——只做快速读写，禁重活禁网络。
7. **结论一律落盘**：跨会话传递只认文件（账本/audit/journal/board），不信会话记忆。

## 安全禁区（权限全开也不放行）

8. **不可逆操作禁令**：\`rm -rf /\`、\`sudo rm\`、\`mkfs\`、\`dd if=\`、\`git push --force\`、
   \`git reset --hard\`、\`git clean -fd\`、裸块设备写入、shutdown/reboot——确定性拦截。
9. **推送须明示**：commit 本地可做，push/发外部服务必须负责人明确授权。

## 产物纪律

10. **中间产物入 scratch**：任务工作产物写 \`.relay/work/<task>/\`；交付物只进登记路径。
11. **done 前清理**：结算时 cleanup 确定性执行；\`git status\` 裸文件 = 未完成。
12. **文档随行**：行为变更同步 README/PROTOCOL/ADAPTERS；死路与实证结论追加进 PLAN.md。
`;

export function constitutionPath(): string {
  return path.join(st.relayDir(), CONSTITUTION_FILE);
}

export function exists(): boolean {
  return fs.existsSync(constitutionPath());
}

export function load(): string {
  try {
    return fs.readFileSync(constitutionPath(), "utf-8");
  } catch {
    return "";
  }
}

export function ensure(project?: string | null): [string, boolean] {
  // 缺失时落默认宪法；返回 [路径, 是否新建]。已存在则原样保留
  if (exists()) return [constitutionPath(), false];
  const name =
    project || path.basename(st.projectRoot());
  st.atomicWrite(constitutionPath(), DEFAULT_TEMPLATE.replace("{project}", name));
  return [constitutionPath(), true];
}

export function checklist(): string[] {
  // 给审计提示词的对照清单：宪法正文的编号条目（T5 使用）
  const lines: string[] = [];
  for (const line of load().split("\n")) {
    const s = line.trim();
    if (s && /^[0-9]/.test(s[0]) && s.slice(0, 4).includes(".")) {
      lines.push(s);
    }
  }
  return lines;
}
