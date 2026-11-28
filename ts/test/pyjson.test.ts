// pyjson —— 与 python json.dumps(ensure_ascii=False) 逐字对齐（黄金回放的基石）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { pyJson, PyFloat } from "../src/relay_core/pyjson.js";

test("分隔符与 python 一致（冒号/逗号后带空格）", () => {
  assert.equal(
    pyJson({ decision: "block", reason: "强制推送（宪法禁区）" }),
    '{"decision": "block", "reason": "强制推送（宪法禁区）"}',
  );
});

test("嵌套结构与黄金样本形状一致", () => {
  assert.equal(
    pyJson({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: "第一行\n第二行",
      },
    }),
    '{"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": "第一行\\n第二行"}}',
  );
});

test("空容器与标量", () => {
  assert.equal(pyJson({}), "{}");
  assert.equal(pyJson([]), "[]");
  assert.equal(pyJson(null), "null");
  assert.equal(pyJson(3), "3");
  assert.equal(pyJson(true), "true");
});

test("undefined 字段不输出（python dict 无此概念）", () => {
  assert.equal(pyJson({ a: 1, b: undefined }), '{"a": 1}');
});

test("PyFloat 对齐 python 浮点字面量", () => {
  assert.equal(pyJson(PyFloat.of(1)), "1.0");
  assert.equal(pyJson(PyFloat.of(0.5)), "0.5");
});

test("字符串转义与 JSON.stringify 一致", () => {
  assert.equal(pyJson({ k: '引号"与反斜\\与\t制表' }), '{"k": "引号\\"与反斜\\\\与\\t制表"}');
});
