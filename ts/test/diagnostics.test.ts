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
      providerOrder: ["prov-a", "prov-b"],
      providerConfigRules: {
        providerRules: [
          { providerId: "prov-a", config: { modelOrder: ["m-1", "m-2"] } },
          { providerId: "prov-b", config: { modelOrder: ["m-3"], personalModelIds: ["m-4"] } },
        ],
      },
      modelConfigRules: {
        providerModelRules: [
          { providerId: "prov-a", modelId: "m-2", config: { enabled: false } },
          { providerId: "prov-b", modelId: "m-4", config: { enabled: true } },
        ],
        manualProviderModelRules: [],
      },
      defaultModelSelection: selection,
    },
  };
}

beforeEach(() => {
  setupProject();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-diag-"));
  process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = path.join(tmpDir, "provider_config.json");
});

afterEach(() => {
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

test("enabled 判定：false 禁用，缺省可用，true 强制", () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-a", modelId: "m-1" }));
  const diag = diagnostics.modelDiagnostics(p);
  const rows = diag.models;
  assert.equal(rows.find((r) => r.providerId === "prov-a" && r.modelId === "m-1")!.enabled, true);
  assert.equal(rows.find((r) => r.providerId === "prov-a" && r.modelId === "m-2")!.enabled, false);
  assert.equal(rows.find((r) => r.providerId === "prov-b" && r.modelId === "m-3")!.enabled, true);
  assert.equal(rows.find((r) => r.providerId === "prov-b" && r.modelId === "m-4")!.enabled, true);
});

test("正常默认模型无警告", () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-a", modelId: "m-1" }));
  const diag = diagnostics.modelDiagnostics(p);
  assert.deepEqual(diag.warnings, []);
  assert.deepEqual(diag.selection, { providerId: "prov-a", modelId: "m-1" });
});

test("禁用默认模型 → 回落警告", () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-a", modelId: "m-2" }));
  const diag = diagnostics.modelDiagnostics(p);
  assert.equal(diag.warnings.length, 1);
  assert.match(diag.warnings[0], /禁用/);
});

test("未知 providerId → 坏值回落警告", () => {
  const p = writeModelConfig(sampleDoc({ providerId: "new-provider", modelId: "x" }));
  const diag = diagnostics.modelDiagnostics(p);
  assert.equal(diag.warnings.length, 1);
  assert.match(diag.warnings[0], /静默回落/);
});

test("未设置 selection → 提示回落", () => {
  const p = writeModelConfig(sampleDoc(null));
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

test("renderModelDiag 输出默认值与可用清单", () => {
  const p = writeModelConfig(sampleDoc({ providerId: "prov-b", modelId: "m-3" }));
  const lines = diagnostics.renderModelDiag(diagnostics.modelDiagnostics(p));
  assert.ok(lines.some((l) => l.includes("prov-b/m-3")));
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

test("doctor 命令在空账本项目可运行（冒烟）", () => {
  // cmdDoctor 只读渲染，不该抛错
  cli.cmdDoctor([], null);
});
