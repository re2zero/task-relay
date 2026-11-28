// -*- coding: utf-8 -*-
// pyjson —— 与 python json.dumps(obj, ensure_ascii=False) 逐字对齐的序列化器。
//
// 黄金回放（tests/golden/）锁定的是 Python 输出：分隔符是 (', ', ': ')——
// 冒号与逗号后带空格；JS JSON.stringify 是紧凑形，直接用会全量失配。
// 键序 = 插入序（两语言一致）；非 ASCII 原样输出；字符串转义规则两语言
// 对 \" \\ 与控制字符的处理一致。
//
// 已知边界：Python float 1.0 序列化为 "1.0"、JS 为 "1"——输出路径里出现
// 非整型数字时需以 PyFloat 包装；黄金回放是最终裁判。
export function pyJson(value) {
    if (value === null || value === undefined)
        return "null";
    switch (typeof value) {
        case "boolean":
            return value ? "true" : "false";
        case "number":
            return pyNumber(value);
        case "string":
            return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return "[" + value.map(pyJson).join(", ") + "]";
    }
    if (value instanceof PyFloat) {
        return value.repr;
    }
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return ("{" +
        entries.map(([k, v]) => `${JSON.stringify(k)}: ${pyJson(v)}`).join(", ") +
        "}");
}
function pyNumber(n) {
    if (Number.isInteger(n) && Math.abs(n) < 1e21)
        return String(n);
    return JSON.stringify(n);
}
/** 显式要求 Python 浮点字面量（1.0 形）的包装。 */
export class PyFloat {
    repr;
    constructor(repr) {
        this.repr = repr;
    }
    static of(n) {
        const s = String(n);
        return new PyFloat(s.includes(".") || s.includes("e") ? s : s + ".0");
    }
}
/** python f-string 直接插值布尔会打 "True"/"False"——文本输出一律走这里。 */
export function pyBool(v) {
    return v ? "True" : "False";
}
// --------------------------------------------------------------------------- #
// 缩进形：json.dumps(obj, ensure_ascii=False, indent=N)——state/plan(2)、board(1) #
// --------------------------------------------------------------------------- #
export function pyJsonIndented(value, level = 0, unit = "  ") {
    const pad = unit.repeat(level);
    const padIn = unit.repeat(level + 1);
    if (Array.isArray(value)) {
        if (value.length === 0)
            return "[]";
        const items = value.map((v) => padIn + pyJsonIndented(v, level + 1)).join(",\n");
        return "[\n" + items + "\n" + pad + "]";
    }
    if (value && typeof value === "object") {
        const entries = Object.entries(value).filter(([, v]) => v !== undefined);
        if (entries.length === 0)
            return "{}";
        const items = entries
            .map(([k, v]) => padIn + JSON.stringify(k) + ": " + pyJsonIndented(v, level + 1))
            .join(",\n");
        return "{\n" + items + "\n" + pad + "}";
    }
    return pyJson(value);
}
