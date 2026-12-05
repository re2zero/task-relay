// 0.13 专项：模型链路诊断（doctor/看板模型接口共用事实源）+ relay 段配置。
// CLI -p 死读个人 provider 配置（2026-12-05 实证），诊断围绕该文件做。
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as diagnostics from "../src/relay_core/diagnostics.js";
import * as cli from "../src/relay_core/cli.js";
import { setupProject } from "./helpers.js";

let tmpDir: string;

function writeModelConfig(doc: unknown): string {
  const p = path.join(tmpDir, "provider_config.json");
  fs.writeFileSync(p, JSON.stringify(doc, null, 2), "utf-8");
  return p;
}

function sampleDoc(selection: unknown): Record<string, unknown> {
  return {
    schemaVersion: 1,
    config: {
      providerOrder: ["prov-a", "prov-b", "prov-c", "prov-c-2"],
      providerConfigRules: {
        providerRules: [
          // account 类（无 key）：磁盘规则展示
          { providerId: "prov-a", config: { modelOrder: ["m-1", "m-2"] } },
          { providerId: "prov-b", config: { modelOrder: ["m-3"], personalModelIds: ["m-4"] } },
          // 自定义类（有 key+api）：API 目录过滤
          {
            providerId: "prov-c",
            config: {
              modelOrder: ["m-5", "m-6"],
              api: { type: "openai-chat-completions", baseUrl: "https://api.example/v1" },
              access: { type: "api-key", apiKey: "k-1" },
            },
          },
          // 同 key 新实例（无 api 块 → 继承端点；去重保末位）
          {
            providerId: "prov-c-2",
            config: {
              modelOrder: ["m-5", "m-6", "m-7"],
              access: { type: "api-key", apiKey: "k-1" },
            },
          },
        ],
      },
      modelConfigRules: {
        providerModelRules: [
          { providerId: "prov-a", modelId: "m-2", config: { enabled: false } },
          { providerId: "prov-b", modelId: "m-4", config: { enabled: true } },
          { providerId: "prov-c", modelId: "m-5", config: { enabled: false } },
        ],
        manualProviderModelRules: [],
      },
      defaultModelSelection: selection,
    },
  };
}

function stubCatalogFetcher(): void {
  diagnostics.setCatalogFetcher(async (url) => {
    if (String(url).includes("api.example")) {
      return {
        ok: true, status: 200,
        json: async () => ({ data: [{ id: "m-5" }, { id: "m-6" }, { id: "m-9" }] }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

beforeEach(() => {
  setupProject();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-diag-"));
  process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = path.join(tmpDir, "provider_config.json");
  diagnostics.resetCatalogCacheForTest();
  stubCatalogFetcher();
});

afterEach(() => {
  diagnostics.setCatalogFetcher(null);
  delete process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("personalModelConfigPath 优先 env", () => {
  assert.equal(
    diagnostics.personalModelConfigPath(),
    path.join(tmpDir, "provider_config.json"),
  );
});

test("loadModelConfig：缺失/损坏 → null", () => {
  assert.equal(diagnostics.loadModelConfig(path.join(tmpDir, "nope.json")), null);
  const bad = path.join(tmpDir, "bad.json");
  fs.writeFileSync(bad, "{broken", "utf-8");
  assert.equal(diagnostics.loadModelConfig(bad), null);
});

test("可用清单：API 供应 ∩ 目录 − 显式禁用（仅 false 禁用；无规则/true 可用）", async () => {
  const p = writeModelConfig(sampleDoc(null));
  await diagnostics.refreshModelCatalog();
  const rows = diagnostics.modelDiagnostics(p).models;
  const at = (pid: string, mid: string) =>
    rows.find((r) => r.providerId === pid && r.modelId === mid);
  // account 类：磁盘规则
  assert.equal(at("prov-a", "m-1")!.enabled, true); // 无规则 = 默认可用
  assert.equal(at("prov-a", "m-2"), undefined);     // false = 不列
  assert.equal(at("prov-b", "m-3")!.enabled, true);
  assert.equal(at("prov-b", "m-4")!.enabled, true);
  // API 组：只列 API 供应的；归属末位未禁用成员（prov-c/m-5 禁用 → prov-c-2 承接）
  assert.equal(at("prov-c-2", "m-5")!.enabled, true);
  assert.equal(at("prov-c-2", "m-6")!.enabled, true);
  assert.equal(at("prov-c", "m-5"), undefined);
  assert.equal(at("prov-c-2", "m-7"), undefined); // API 未供应
  assert.equal(rows.find((r) => r.modelId === "m-9"), undefined); // 供应但目录外 → 不列
});

test("正常默认模型（无规则 account 型号）无警告", async () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-a", modelId: "m-1" }));
  await diagnostics.refreshModelCatalog();
  const diag = diagnostics.modelDiagnostics(p);
  assert.deepEqual(diag.warnings, []);
  assert.deepEqual(diag.selection, { providerId: "prov-a", modelId: "m-1" });
});

test("显式禁用默认模型 → 回落警告", async () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-a", modelId: "m-2" }));
  await diagnostics.refreshModelCatalog();
  const diag = diagnostics.modelDiagnostics(p);
  assert.equal(diag.warnings.length, 1);
  assert.match(diag.warnings[0], /不在可用清单/);
});

test("目录拉取失败 → 整组不列 + 警告", async () => {
  const p = writeModelConfig(sampleDoc(null));
  diagnostics.setCatalogFetcher(async () => ({ ok: false, status: 500, json: async () => ({}) }));
  diagnostics.resetCatalogCacheForTest();
  await diagnostics.refreshModelCatalog();
  const diag = diagnostics.modelDiagnostics(p);
  assert.equal(diag.models.some((r) => r.providerId.startsWith("prov-c")), false);
  assert.ok(diag.warnings.some((w) => /目录不可知/.test(w)));
});

test("未知 providerId → 坏值回落警告", async () => {
  const p = writeModelConfig(sampleDoc({ providerId: "new-provider", modelId: "x" }));
  await diagnostics.refreshModelCatalog();
  const diag = diagnostics.modelDiagnostics(p);
  assert.equal(diag.warnings.length, 1);
  assert.match(diag.warnings[0], /静默回落/);
});

test("未设置 selection → 提示回落", async () => {
  const p = writeModelConfig(sampleDoc(null));
  await diagnostics.refreshModelCatalog();
  const diag = diagnostics.modelDiagnostics(p);
  assert.equal(diag.selection, null);
  assert.match(diag.warnings[0], /defaultModelSelection/);
});

test("配置缺失 → exists=false + 警告", () => {
  const diag = diagnostics.modelDiagnostics(path.join(tmpDir, "nope.json"));
  assert.equal(diag.exists, false);
  assert.equal(diag.models.length, 0);
  assert.match(diag.warnings[0], /无法读取/);
});

test("renderModelDiag 输出默认值与可用清单", async () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-b", modelId: "m-4" }));
  await diagnostics.refreshModelCatalog();
  const lines = diagnostics.renderModelDiag(diagnostics.modelDiagnostics(p));
  assert.ok(lines.some((l) => l.includes("prov-b/m-4")));
  assert.ok(lines.some((l) => l.includes("可用模型")));
});

// --------------------------------------------------------------------------- #
// relay.next_task_mode（T5 接入行为的配置读取）
// --------------------------------------------------------------------------- #

import { writeRelayFile } from "./helpers.js";

test("nextTaskMode 缺省 headless，显式 local 生效", () => {
  assert.equal(cli.nextTaskMode({}), "headless");
  assert.equal(cli.nextTaskMode({ relay: { next_task_mode: "local" } }), "local");
  assert.equal(cli.nextTaskMode({ relay: { next_task_mode: "headless" } }), "headless");
  assert.equal(cli.nextTaskMode({ relay: "garbage" }), "headless");
});

test("selectModel：禁用/未供应拒绝，无规则与可用模型可切", async () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-a", modelId: "m-1" }));
  const off = await diagnostics.selectModel("prov-a", "m-2", p); // 显式禁用
  assert.equal(off.ok, false);
  assert.match(off.error!, /不在可用清单/);
  const unserved = await diagnostics.selectModel("prov-c-2", "m-7", p); // API 未供应
  assert.equal(unserved.ok, false);
  const idem = await diagnostics.selectModel("prov-a", "m-1", p); // 幂等：已是目标值
  assert.equal(idem.ok, true);
  const good = await diagnostics.selectModel("prov-b", "m-3", p); // 真实写入
  assert.equal(good.ok, true);
  const after = JSON.parse(fs.readFileSync(p, "utf-8"));
  assert.deepEqual(after.config.defaultModelSelection, { providerId: "prov-b", modelId: "m-3" });
});

test("doctor 命令在空账本项目可运行（冒烟）", async () => {
  // cmdDoctor 只读渲染，不该抛错
  await cli.cmdDoctor([], null);
});
