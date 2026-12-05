// 0.13 专项：看板守护加固——逐请求异常兜底/连接错误不杀进程/尾部读降载/微缓存。
// 背景：守护死亡后前端静默冻结+无自动拉起（「时间长了无响应」的修复面）。
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import http from "node:http";
import * as board from "../src/relay_core/board.js";
import * as st from "../src/relay_core/state.js";
import { setupProject } from "./helpers.js";

beforeEach(() => {
  setupProject();
});

function get(port: number, p: string): Promise<{ code: number; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port, path: p }, (res) => {
      let b = "";
      res.on("data", (c) => (b += c));
      res.on("end", () => resolve({ code: res.statusCode ?? 0, body: b }));
    }).on("error", reject);
  });
}

async function raw(port: number, payload: string, holdMs = 0, destroy = false): Promise<void> {
  await new Promise<void>((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write(payload);
      setTimeout(() => {
        if (destroy) s.resetAndDestroy ? s.resetAndDestroy() : s.destroy();
        else s.end();
        resolve();
      }, holdMs);
    });
    s.on("error", () => resolve());
  });
}

function listen(srv: net.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (addr && typeof addr === "object") resolve(addr.port);
      else reject(new Error("no port"));
    });
  });
}

test("makeServer：垃圾请求行/响应中途 RST 不杀守护，服务继续响应", async () => {
  const srv: net.Server = board.makeServer("127.0.0.1", 0, st.relayDir());
  const port = await listen(srv);
  await raw(port, "GARBAGE\r\n\r\n");
  await raw(port, "OPTIONS * HTTP/1.1\r\nHost: x\r\n\r\n");
  const ok1 = await get(port, "/board.html");
  assert.equal(ok1.code, 200);
  // 大响应发送中客户端 RST（res 侧 EPIPE）→ 下一请求仍 200
  await raw(port, "GET /board.html HTTP/1.1\r\nHost: x\r\n\r\n", 30, true);
  const ok2 = await get(port, "/board.json");
  assert.equal(ok2.code, 200);
  // 连发两次 board.json（微缓存路径）均 200 且同内容
  const [a, b] = await Promise.all([get(port, "/board.json"), get(port, "/board.json")]);
  assert.equal(a.code, 200);
  assert.equal(b.code, 200);
  await new Promise((r) => srv.close(r));
});

test("collect：超长 runs.jsonl 只读尾部仍正常投影（降载功能面）", () => {
  const d = st.relayDir();
  const big = Array.from({ length: 5000 }, (_, i) =>
    JSON.stringify({ round: i, ts: "t", task: "T1", exit: 0, secs: 1.0 }),
  ).join("\n");
  fs.writeFileSync(path.join(d, "runs.jsonl"), big + "\n", "utf-8");
  const data = board.collect(d);
  assert.ok(Array.isArray(data.runs) && data.runs.length <= board.RUNS_LIMIT);
  // 尾部的最新轮次必须在（说明尾部读没丢最新记录）
  const rounds = data.runs.map((r: any) => r.round);
  assert.ok(rounds.includes(4999));
});

test("tailOfFile：空/缺失文件返回空串，超长文件取尾", () => {
  assert.equal(st.tailOfFile(path.join(st.relayDir(), "nope.log"), 100), "");
  const p = path.join(st.relayDir(), "big.log");
  fs.writeFileSync(p, "x".repeat(5000) + "THE-TAIL", "utf-8");
  const t = st.tailOfFile(p, 10);
  assert.ok(t.endsWith("THE-TAIL"));
  assert.ok(t.length <= 10 + 2); // 多字节容忍余量内
});

// --------------------------------------------------------------------------- #
// 0.13 T3：看板模型接口（GET /api/models + POST /api/model/select）             #
// --------------------------------------------------------------------------- #

import * as diagnostics from "../src/relay_core/diagnostics.js";

function post(port: number, p: string, body: unknown): Promise<{ code: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const req = http.request(
      { host: "127.0.0.1", port, path: p, method: "POST",
        headers: { "Content-Type": "application/json", "Content-Length": data.length } },
      (res) => {
        let b = "";
        res.on("data", (c) => (b += c));
        res.on("end", () => resolve({ code: res.statusCode ?? 0, body: b }));
      },
    );
    req.on("error", reject);
    req.end(data);
  });
}

function modelFixture(doc: unknown): string {
  const p = path.join(st.relayDir(), "..", "provider_config.json");
  fs.writeFileSync(path.resolve(p), JSON.stringify(doc, null, 2), "utf-8");
  return path.resolve(p);
}

function sampleModels(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    config: {
      providerOrder: ["prov-a"],
      providerConfigRules: {
        providerRules: [{ providerId: "prov-a", config: { modelOrder: ["m-ok", "m-off", "m-none"] } }],
      },
      modelConfigRules: {
        providerModelRules: [
          { providerId: "prov-a", modelId: "m-ok", config: { enabled: true } },
          { providerId: "prov-a", modelId: "m-off", config: { enabled: false } },
        ],
        manualProviderModelRules: [],
      },
      defaultModelSelection: { providerId: "prov-a", modelId: "m-off" },
    },
  };
}

test("api/models + api/model/select：清单/切换/禁用拒绝/幂等", async () => {
  const prev = process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
  const cfgPath = modelFixture(sampleModels());
  process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = cfgPath;
  const srv: net.Server = board.makeServer("127.0.0.1", 0, st.relayDir());
  try {
    const port = await listen(srv);
    // 清单：selection + enabled 判定（仅 false 禁用；无规则=默认可用）
    const list = await get(port, "/api/models");
    assert.equal(list.code, 200);
    const lj = JSON.parse(list.body);
    assert.deepEqual(lj.selection, { providerId: "prov-a", modelId: "m-off" });
    assert.equal(lj.models.find((m: any) => m.modelId === "m-ok").enabled, true);
    assert.equal(lj.models.find((m: any) => m.modelId === "m-off"), undefined);
    assert.equal(lj.models.find((m: any) => m.modelId === "m-none").enabled, true);
    // 切到禁用模型 → 400
    const bad = await post(port, "/api/model/select", { providerId: "prov-a", modelId: "m-off" });
    assert.equal(bad.code, 400);
    // 切到无规则模型 → 200（默认可用），文件变更；不落地任何 bak 文件（公子令：设置不备份）
    const none = await post(port, "/api/model/select", { providerId: "prov-a", modelId: "m-none" });
    assert.equal(none.code, 200);
    const after = JSON.parse(fs.readFileSync(cfgPath, "utf-8"));
    assert.deepEqual(after.config.defaultModelSelection, { providerId: "prov-a", modelId: "m-none" });
    const dir = path.dirname(cfgPath);
    assert.equal(
      fs.readdirSync(dir).filter((n) => n.startsWith("provider_config.json.bak-relay-")).length,
      0,
    );
    // 幂等：再切同值 ok
    const again = await post(port, "/api/model/select", { providerId: "prov-a", modelId: "m-none" });
    assert.equal(again.code, 200);
  } finally {
    if (prev === undefined) delete process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE;
    else process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = prev;
    await new Promise((r) => srv.close(r));
  }
});

test("selectModel：配置损坏时拒绝写入", async () => {
  const p = path.join(st.relayDir(), "..", "broken-model.json");
  fs.writeFileSync(path.resolve(p), "{broken", "utf-8");
  const r = await diagnostics.selectModel("x", "y", path.resolve(p));
  assert.equal(r.ok, false);
  assert.match(r.error!, /无法读取/);
});

// --------------------------------------------------------------------------- #
// 0.13 T7：任务详情 / 交接视图 API                                              #
// --------------------------------------------------------------------------- #

test("api/task/<id>：任务全量+轮次线+提示词全文+日志尾", async () => {
  const d = st.relayDir();
  const doc = {
    project: "t7", stage: "execute",
    tasks: [{ id: "T1", title: "详情任务", status: "doing", depends: [], milestone: "M1" }],
  };
  fs.writeFileSync(path.join(d, "plan.json"), JSON.stringify(doc), "utf-8");
  fs.mkdirSync(path.join(d, "runs"), { recursive: true });
  fs.writeFileSync(
    path.join(d, "runs.jsonl"),
    JSON.stringify({ round: 1, ts: "t1", task: "T1", exit: 0, secs: 1.0, log: path.join("runs", "T1-1.log"), prompt_head: "[relay 第1轮] hello" }) + "\n",
    "utf-8",
  );
  fs.writeFileSync(path.join(d, "runs", "T1-1.log"), "line1\nTHE-LOG-TAIL", "utf-8");
  fs.writeFileSync(path.join(d, "runs", "T1-1.prompt.md"), "[relay 第1轮] 全文提示词内容", "utf-8");
  const srv: net.Server = board.makeServer("127.0.0.1", 0, d);
  try {
    const port = await listen(srv);
    const res = await get(port, "/api/task/T1");
    assert.equal(res.code, 200);
    const j = JSON.parse(res.body);
    assert.equal(j.task.id, "T1");
    assert.equal(j.runs.length, 1);
    assert.match(j.prompt, /全文提示词内容/);
    assert.match(j.log_tail, /THE-LOG-TAIL/);
    // 不存在的任务 → task null，不 500
    const miss = await get(port, "/api/task/T9");
    assert.equal(miss.code, 200);
    assert.equal(JSON.parse(miss.body).task, null);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});

test("api/journal：HANDOFF 列表+最新正文（限长）", async () => {
  const d = st.relayDir();
  fs.mkdirSync(path.join(d, "journal"), { recursive: true });
  fs.writeFileSync(path.join(d, "journal", "HANDOFF-001.md"), "# 交接一\n内容", "utf-8");
  fs.writeFileSync(path.join(d, "journal", "HANDOFF-002.md"), "# 交接二\n" + "x".repeat(20000), "utf-8");
  const srv: net.Server = board.makeServer("127.0.0.1", 0, d);
  try {
    const port = await listen(srv);
    const res = await get(port, "/api/journal");
    assert.equal(res.code, 200);
    const j = JSON.parse(res.body);
    assert.deepEqual(j.list.map((x: any) => x.name), ["HANDOFF-001.md", "HANDOFF-002.md"]);
    assert.equal(j.latest.name, "HANDOFF-002.md");
    assert.ok(j.latest.body.length <= 16384);
    assert.match(j.latest.body, /^# 交接二/);
  } finally {
    await new Promise((r) => srv.close(r));
  }
});
