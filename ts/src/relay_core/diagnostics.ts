import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 模型链路诊断（doctor / 看板模型接口共用的事实源）。
// 2026-12-05 实证：zcode CLI -p 死读个人 provider 配置的 defaultModelSelection
//（--model / env 重定向 / 副本 / 项目级覆盖全部无效，坏值静默回落），
// 因此模型切换的唯一权威就是这个文件，诊断围绕它做。

export interface ModelRow {
  providerId: string;
  modelId: string;
  enabled: boolean;
}

export interface ModelDiag {
  path: string;
  exists: boolean;
  selection: { providerId: string; modelId: string } | null;
  models: ModelRow[];
  warnings: string[];
}

export function personalModelConfigPath(): string {
  return (
    process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE ||
    path.join(os.homedir(), ".zcode", "v2", "provider_config.json")
  );
}

export function loadModelConfig(pathname?: string): Record<string, any> | null {
  // 缺失/损坏返回 null（调用方按「无法读取」渲染，不抛错）。
  const p = pathname || personalModelConfigPath();
  try {
    const doc = JSON.parse(fs.readFileSync(p, "utf-8"));
    return doc && typeof doc === "object" && !Array.isArray(doc) ? doc : null;
  } catch {
    return null;
  }
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function asRules(v: unknown): Record<string, any>[] {
  return Array.isArray(v)
    ? v.filter((x): x is Record<string, any> => !!x && typeof x === "object" && !Array.isArray(x))
    : [];
}

function providerCatalog(doc: Record<string, any>): { order: string[]; models: ModelRow[] } {
  const cfg = doc.config && typeof doc.config === "object" ? doc.config : {};
  const rules = asRules(cfg.providerConfigRules?.providerRules);
  const disabled = new Set<string>();
  const forced = new Set<string>();
  for (const r of asRules(cfg.modelConfigRules?.providerModelRules)) {
    const key = `${String(r.providerId ?? "")}\u0000${String(r.modelId ?? "")}`;
    if (r.config?.enabled === false) disabled.add(key);
    else if (r.config?.enabled === true) forced.add(key);
  }
  const order = asStringArray(cfg.providerOrder);
  const seen = new Set(order);
  const models: ModelRow[] = [];
  for (const pr of rules) {
    const pid = String(pr.providerId ?? "");
    if (!pid) continue;
    if (!seen.has(pid)) {
      order.push(pid);
      seen.add(pid);
    }
    const listed = new Set([
      ...asStringArray(pr.config?.modelOrder),
      ...asStringArray(pr.config?.personalModelIds),
    ]);
    for (const mid of listed) {
      const key = `${pid}\u0000${mid}`;
      // enabled:false 显式禁用（enabled:true 强制可用，即便清单疏漏）
      const enabled = disabled.has(key) ? false : forced.has(key) ? true : true;
      models.push({ providerId: pid, modelId: mid, enabled });
    }
  }
  return { order, models };
}

export function modelDiagnostics(pathname?: string): ModelDiag {
  const p = pathname || personalModelConfigPath();
  const doc = loadModelConfig(p);
  const warnings: string[] = [];
  if (!doc) {
    return {
      path: p,
      exists: false,
      selection: null,
      models: [],
      warnings: ["无法读取个人 provider 配置（缺失或损坏）——CLI 将按内置顺序回落"],
    };
  }
  const { order, models } = providerCatalog(doc);
  const cfg = doc.config && typeof doc.config === "object" ? doc.config : {};
  const sel = cfg.defaultModelSelection;
  let selection: { providerId: string; modelId: string } | null = null;
  if (sel && typeof sel === "object" && typeof sel.modelId === "string") {
    selection = { providerId: String(sel.providerId ?? ""), modelId: sel.modelId };
    const known = order.includes(selection.providerId);
    const row = models.find(
      (m) => m.providerId === selection!.providerId && m.modelId === selection!.modelId,
    );
    if (!known) {
      warnings.push(
        `defaultModelSelection.providerId「${selection.providerId}」不在 provider 清单——坏值将静默回落`,
      );
    } else if (row && !row.enabled) {
      warnings.push(
        `默认模型「${selection.providerId}/${selection.modelId}」已被禁用——将静默回落`,
      );
    }
  } else {
    warnings.push("未设置 defaultModelSelection——CLI 将按 providerOrder 首个可用模型回落");
  }
  return { path: p, exists: true, selection, models, warnings };
}

export function enabledModels(diag: ModelDiag): ModelRow[] {
  return diag.models.filter((m) => m.enabled);
}

export function renderModelDiag(diag: ModelDiag): string[] {
  const lines: string[] = [];
  lines.push(`模型配置（CLI -p 唯一权威）：${diag.path}${diag.exists ? "" : "（缺失）"}`);
  if (diag.selection) {
    lines.push(
      `  无头默认（defaultModelSelection）：${diag.selection.providerId}/${diag.selection.modelId}`,
    );
  }
  const avail = enabledModels(diag);
  if (avail.length) {
    lines.push(
      `  可用模型 ${avail.length} 个：` +
        avail.slice(0, 8).map((m) => `${m.providerId}/${m.modelId}`).join(", ") +
        (avail.length > 8 ? " …" : ""),
    );
  }
  for (const w of diag.warnings) lines.push(`  [警告] ${w}`);
  return lines;
}

// --------------------------------------------------------------------------- #
// 模型切换（0.13 看板接口的核心）：校验 → 备份 → 原子写 → 重读校验 → 审计        #
// --------------------------------------------------------------------------- #

export interface SelectResult {
  ok: boolean;
  error?: string;
  backup?: string;
  from?: { providerId: string; modelId: string } | null;
}

function backupStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

export function switchAuditLogPath(): string {
  return path.join(
    os.homedir(), ".local", "share", "relay-board", "model-switch.log",
  );
}

export function selectModel(
  providerId: string, modelId: string, pathname?: string,
): SelectResult {
  // 唯一权威文件的 defaultModelSelection 写入。禁用/未知模型拒绝写——CLI 对坏值
  // 静默回落（2026-12-05 实证），写进去只会造成「配了却没生效」的新坑。
  const p = pathname || personalModelConfigPath();
  const doc = loadModelConfig(p);
  if (!doc) return { ok: false, error: `无法读取模型配置：${p}` };
  const diag = modelDiagnostics(p);
  const row = diag.models.find(
    (m) => m.providerId === providerId && m.modelId === modelId,
  );
  if (!row || !row.enabled) {
    return {
      ok: false,
      error: `模型 ${providerId}/${modelId} 不可用（不存在或已禁用）——写入会被 CLI 静默回落，拒绝`,
    };
  }
  const from = diag.selection;
  if (from && from.providerId === providerId && from.modelId === modelId) {
    return { ok: true, from, backup: undefined }; // 幂等：已是目标值
  }
  // 备份（保留最近 3 份 relay 侧备份）
  let backup: string | undefined;
  try {
    backup = `${p}.bak-relay-${backupStamp()}`;
    fs.copyFileSync(p, backup);
    const dir = path.dirname(p);
    const mine = fs.readdirSync(dir)
      .filter((n) => n.startsWith("provider_config.json.bak-relay-"))
      .sort();
    while (mine.length > 3) {
      try {
        fs.unlinkSync(path.join(dir, mine.shift()!));
      } catch {
        break;
      }
    }
  } catch (e) {
    return { ok: false, error: `备份失败，放弃写入：${(e as Error).message}` };
  }
  // 原子写
  try {
    const cfg = (doc.config = doc.config && typeof doc.config === "object" ? doc.config : {});
    cfg.defaultModelSelection = { providerId, modelId };
    const tmp = `${p}.tmp-relay`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", "utf-8");
    fs.renameSync(tmp, p);
  } catch (e) {
    try {
      fs.copyFileSync(backup!, p);
    } catch {
      /* 回滚失败时如实报错 */
    }
    return { ok: false, error: `写入失败（已回滚备份）：${(e as Error).message}` };
  }
  // 重读校验
  const check = loadModelConfig(p);
  const sel = check?.config?.defaultModelSelection;
  if (!check || sel?.providerId !== providerId || sel?.modelId !== modelId) {
    try {
      fs.copyFileSync(backup!, p);
    } catch {
      /* 尽力回滚 */
    }
    return { ok: false, error: "写后重读校验失败（已回滚备份）" };
  }
  // 审计日志（谁、何时、从什么改到什么）
  try {
    const lp = switchAuditLogPath();
    fs.mkdirSync(path.dirname(lp), { recursive: true });
    fs.appendFileSync(
      lp,
      JSON.stringify({
        ts: new Date().toISOString(),
        operator: "board",
        from: from ?? null,
        to: { providerId, modelId },
        backup,
      }) + "\n",
      "utf-8",
    );
  } catch {
    /* 审计日志失败不影响切换结果 */
  }
  return { ok: true, backup, from };
}
