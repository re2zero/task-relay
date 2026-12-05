import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 模型链路诊断（doctor / 看板模型接口共用的事实源）。
// 2026-12-05 实证：zcode CLI -p 死读个人 provider 配置的 defaultModelSelection
//（--model / env 重定向 / 副本 / 项目级覆盖全部无效，坏值静默回落），
// 因此模型切换的唯一权威就是这个文件，诊断围绕它做。
// 「可用」语义（2026-12-05 二次实证，公子令：只列界面开启的模型）：
// 磁盘 modelOrder 是 provider 目录缓存（含大量 API 已下架的幽灵型号，宿主
// opencode 19 个型号 API 只供应 deepseek-v4.1-flash），enabled 规则只是显式
// 开关（false=关 / true=钉住 / 无规则=默认可用）——真正决定清单的是
// **API 实际供应 ∩ 目录 − 显式禁用**（ListModels 实证吻合）。同 apiKey 多实例
// 视为同一服务（端点继承自带 api 块的成员），去重保 providerOrder 末位（界面
// 新建的 *-2 实例）；account 类（无 key）拉不到目录，按磁盘规则展示。

export interface ModelRow {
  providerId: string;
  modelId: string;
  enabled: boolean;
  via?: "api" | "disk"; // api=经 API 目录证实；disk=目录不可知按磁盘规则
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

interface ProviderInfo {
  id: string;
  models: string[];
  ruleOf: (modelId: string) => boolean | undefined;
  apiType?: string;
  apiBaseUrl?: string;
  apiKey?: string;
}

function providerInfos(doc: Record<string, any>): ProviderInfo[] {
  const cfg = doc.config && typeof doc.config === "object" ? doc.config : {};
  const ruleMap = new Map<string, boolean | undefined>();
  for (const r of asRules(cfg.modelConfigRules?.providerModelRules)) {
    ruleMap.set(
      `${String(r.providerId ?? "")}\u0000${String(r.modelId ?? "")}`,
      typeof r.config?.enabled === "boolean" ? r.config.enabled : undefined,
    );
  }
  const order = asStringArray(cfg.providerOrder);
  const seen = new Set(order);
  const infos: ProviderInfo[] = [];
  for (const pr of asRules(cfg.providerConfigRules?.providerRules)) {
    const pid = String(pr.providerId ?? "");
    if (!pid) continue;
    if (!seen.has(pid)) {
      order.push(pid);
      seen.add(pid);
    }
    const api = pr.config?.api && typeof pr.config.api === "object" ? pr.config.api : null;
    const access = pr.config?.access && typeof pr.config.access === "object" ? pr.config.access : null;
    infos.push({
      id: pid,
      models: [...new Set([
        ...asStringArray(pr.config?.modelOrder),
        ...asStringArray(pr.config?.personalModelIds),
      ])],
      ruleOf: (mid) => ruleMap.get(`${pid}\u0000${mid}`),
      apiType: api && typeof api.type === "string" ? api.type : undefined,
      apiBaseUrl: api && typeof api.baseUrl === "string" ? api.baseUrl : undefined,
      apiKey: access && typeof access.apiKey === "string" ? access.apiKey : undefined,
    });
  }
  // 按 providerOrder 排（account 类不在 order 里，保持出现顺序垫底）
  const pos = new Map(order.map((n, i) => [n, i]));
  infos.sort((a, b) => (pos.get(a.id) ?? order.length) - (pos.get(b.id) ?? order.length));
  return infos;
}

// --------------------------------------------------------------------------- #
// API 目录拉取（5min 缓存；测试可注入 fetcher）                                 #
// --------------------------------------------------------------------------- #

type FetchLike = (
  url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

let catalogFetcher: FetchLike = (url, init) => fetch(url, init as never);

export function setCatalogFetcher(fn: FetchLike | null): void {
  catalogFetcher = fn ?? ((url, init) => fetch(url, init as never));
}

interface CatalogEntry {
  ids: Set<string> | null; // null = 不可知（拉取失败/不支持/无端点）
  ts: number;
}
const catalogCache = new Map<string, CatalogEntry>(); // key: apiKey
const CATALOG_TTL = 5 * 60 * 1000;

async function fetchServedIds(info: ProviderInfo): Promise<Set<string> | null> {
  if (!info.apiBaseUrl) return null;
  const base = info.apiBaseUrl.replace(/\/+$/, "");
  const url = info.apiType === "anthropic-messages" ? `${base}/v1/models` : `${base}/models`;
  const headers: Record<string, string> = {};
  if (info.apiKey) {
    if (info.apiType === "anthropic-messages") {
      headers["x-api-key"] = info.apiKey;
      headers["anthropic-version"] = "2023-06-01";
    } else {
      headers["Authorization"] = `Bearer ${info.apiKey}`;
    }
  }
  try {
    const res = await catalogFetcher(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { data?: { id?: unknown }[] };
    const arr = Array.isArray(j?.data) ? j.data : [];
    const ids = new Set<string>();
    for (const m of arr) if (m && typeof m.id === "string") ids.add(m.id);
    return ids;
  } catch {
    return null;
  }
}

export async function refreshModelCatalog(): Promise<void> {
  // 按 apiKey 分组拉取（同 key = 同一服务）；TTL 内跳过。逐组 5s 超时封顶。
  const doc = loadModelConfig();
  if (!doc) return;
  const infos = providerInfos(doc);
  const groups = new Map<string, ProviderInfo[]>();
  for (const inf of infos) {
    if (!inf.apiKey) continue; // account 类拉不到目录
    const g = groups.get(inf.apiKey) ?? [];
    g.push(inf);
    groups.set(inf.apiKey, g);
  }
  await Promise.all(
    [...groups.entries()].map(async ([key, members]) => {
      const hit = catalogCache.get(key);
      if (hit && Date.now() - hit.ts < CATALOG_TTL) return;
      const endpoint = members.find((m) => m.apiBaseUrl) ?? members[0];
      const ids = await fetchServedIds(endpoint);
      catalogCache.set(key, { ids, ts: Date.now() });
    }),
  );
}

export function resetCatalogCacheForTest(): void {
  catalogCache.clear();
}

// --------------------------------------------------------------------------- #
// 清单合成：API 实际供应 ∩ 目录 − 显式禁用（同 key 去重保末位实例）              #
// --------------------------------------------------------------------------- #

function composeModels(doc: Record<string, any>): { rows: ModelRow[]; warnings: string[] } {
  const rows: ModelRow[] = [];
  const warnings: string[] = [];
  const infos = providerInfos(doc);
  const groups = new Map<string, ProviderInfo[]>(); // apiKey → 成员（account 类不进组）
  for (const inf of infos) {
    if (!inf.apiKey) continue;
    const g = groups.get(inf.apiKey) ?? [];
    g.push(inf);
    groups.set(inf.apiKey, g);
  }
  const grouped = new Set([...groups.values()].flat().map((m) => m.id));
  for (const [key, members] of groups) {
    const hit = catalogCache.get(key);
    if (!hit || !hit.ids) {
      // 目录不可知：整体不列（宁可少列也不列幽灵型号）；doctor/面板给警告
      warnings.push(
        `provider「${members.map((m) => m.id).join("/")}」模型目录不可知（API 拉取失败或不支持）——未列入可用清单`,
      );
      continue;
    }
    for (const mid of hit.ids) {
      // 归属：目录里有它且未显式禁用的末位成员（镜像界面新建 *-2 实例为准）
      const owners = members.filter((m) => m.models.includes(mid) && m.ruleOf(mid) !== false);
      const owner = owners[owners.length - 1];
      if (!owner) continue; // 全部成员显式禁用或目录根本没有
      rows.push({ providerId: owner.id, modelId: mid, enabled: true, via: "api" });
    }
  }
  for (const inf of infos) {
    if (grouped.has(inf.id)) continue; // account 类：磁盘规则展示
    for (const mid of inf.models) {
      if (inf.ruleOf(mid) === false) continue;
      rows.push({ providerId: inf.id, modelId: mid, enabled: true, via: "disk" });
    }
  }
  // 按 providerOrder 归位（下拉顺序稳定）
  const pos = new Map(infos.map((m, i) => [m.id, i]));
  rows.sort((a, b) => (pos.get(a.providerId) ?? 1e9) - (pos.get(b.providerId) ?? 1e9));
  return { rows, warnings };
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
  const { rows, warnings: composeWarnings } = composeModels(doc);
  warnings.push(...composeWarnings);
  const cfg = doc.config && typeof doc.config === "object" ? doc.config : {};
  const sel = cfg.defaultModelSelection;
  let selection: { providerId: string; modelId: string } | null = null;
  if (sel && typeof sel === "object" && typeof sel.modelId === "string") {
    selection = { providerId: String(sel.providerId ?? ""), modelId: sel.modelId };
    const known = rows.some((m) => m.providerId === selection!.providerId);
    const row = rows.find(
      (m) => m.providerId === selection!.providerId && m.modelId === selection!.modelId,
    );
    if (!known) {
      warnings.push(
        `defaultModelSelection.providerId「${selection.providerId}」不在 provider 清单——坏值将静默回落`,
      );
    } else if (!row) {
      warnings.push(
        `默认模型「${selection.providerId}/${selection.modelId}」不在可用清单（已禁用或 API 未供应）——将静默回落`,
      );
    }
  } else {
    warnings.push("未设置 defaultModelSelection——CLI 将按 providerOrder 首个可用模型回落");
  }
  return { path: p, exists: true, selection, models: rows, warnings };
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
// 模型切换（0.13 看板接口的核心）：校验 → 原子写 → 重读校验 → 审计              #
// --------------------------------------------------------------------------- #

export interface SelectResult {
  ok: boolean;
  error?: string;
  from?: { providerId: string; modelId: string } | null;
}

export function switchAuditLogPath(): string {
  return path.join(
    os.homedir(), ".local", "share", "relay-board", "model-switch.log",
  );
}

export async function selectModel(
  providerId: string, modelId: string, pathname?: string,
): Promise<SelectResult> {
  // 唯一权威文件的 defaultModelSelection 写入。不在可用清单的模型拒绝写——CLI
  // 对坏值静默回落（2026-12-05 实证），写进去只会造成「配了却没生效」的新坑。
  // 不备份设置（公子令）：tmp+rename 原子写，中途失败原文件不动。
  const p = pathname || personalModelConfigPath();
  const doc = loadModelConfig(p);
  if (!doc) return { ok: false, error: `无法读取模型配置：${p}` };
  await refreshModelCatalog().catch(() => { /* 目录拉取失败按缓存/磁盘判定 */ });
  const diag = modelDiagnostics(p);
  const row = diag.models.find(
    (m) => m.providerId === providerId && m.modelId === modelId,
  );
  if (!row || !row.enabled) {
    return {
      ok: false,
      error: `模型 ${providerId}/${modelId} 不在可用清单（不存在、已禁用或 API 未供应）——写入会被 CLI 静默回落，拒绝`,
    };
  }
  const from = diag.selection;
  if (from && from.providerId === providerId && from.modelId === modelId) {
    return { ok: true, from }; // 幂等：已是目标值
  }
  // 原子写
  try {
    const cfg = (doc.config = doc.config && typeof doc.config === "object" ? doc.config : {});
    cfg.defaultModelSelection = { providerId, modelId };
    const tmp = `${p}.tmp-relay`;
    fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", "utf-8");
    fs.renameSync(tmp, p);
  } catch (e) {
    return { ok: false, error: `写入失败：${(e as Error).message}` };
  }
  // 重读校验
  const check = loadModelConfig(p);
  const sel = check?.config?.defaultModelSelection;
  if (!check || sel?.providerId !== providerId || sel?.modelId !== modelId) {
    return { ok: false, error: "写后重读校验失败" };
  }
  // 审计日志（何时、从什么改到什么）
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
      }) + "\n",
      "utf-8",
    );
  } catch {
    /* 审计日志失败不影响切换结果 */
  }
  return { ok: true, from };
}
