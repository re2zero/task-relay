// relay_hub_daemon —— 看板 Hub 守护子进程入口（由 board.hubStart 以 detached 拉起）。
//
// 对齐 python 版双 fork 后的守护体：写注册表（pid + start_ticks 防 pid 复用误判）
// → serve_forever；受控停机（POST /api/stop 或 SIGTERM）→ 清注册表干净退场。
// 守护失败也清注册表，不留僵尸记录。
import fs from "node:fs";
import * as board from "./relay_core/board.js";
function procStartTicksSelf() {
    try {
        const content = fs.readFileSync(`/proc/${process.pid}/stat`, "utf-8");
        const tail = content.slice(content.lastIndexOf(")") + 1).trim().split(/\s+/);
        return Number.parseInt(tail[19], 10);
    }
    catch {
        return null;
    }
}
async function main() {
    // process.argv = [node, 本脚本, port, relayDir, registryPath]
    const [, , portArg, rdirArg, registryArg] = process.argv;
    const port = Number.parseInt(portArg, 10);
    const rdir = rdirArg;
    if (registryArg)
        process.env.RELAY_BOARD_REGISTRY = registryArg;
    const srv = board.makeServer("127.0.0.1", port, rdir);
    srv.on("close", () => {
        // serve 返回 = 受控停机（POST /api/stop）：清注册表干净退场
        board.regRemoveForDaemon();
        process.exit(0);
    });
    process.on("SIGTERM", () => {
        srv.close();
    });
    // 0.13 加固：守护绝不做单点死——漏网异常记 stderr 不退场（退场=看板静默冻结，
    // 只能等下一次 MCP 加载才复活）。HTTP 连接级错误已在 makeServer 逐请求兜底。
    process.on("uncaughtException", (err) => {
        console.error("[hub-daemon] 未捕获异常（继续服务）:", err?.message || err);
    });
    process.on("unhandledRejection", (reason) => {
        console.error("[hub-daemon] 未处理的 Promise 拒绝（继续服务）:", reason);
    });
    // listen 成功再写注册表（2026-12-05 实证：先写后听会在重载下放出「注册表已见、
    // 端口未 bind」窗口，hubStart 就绪误判 → 首个 GET 直接 ECONNREFUSED）；bind 失败
    // 清注册表退场，不落「继续服务」兜底网。
    srv.once("error", (err) => {
        console.error("[hub-daemon] 端口监听失败:", err?.message || err);
        board.regRemoveForDaemon();
        process.exit(1);
    });
    srv.listen(port, "127.0.0.1", () => {
        board.regWriteForDaemon({
            port,
            pid: process.pid,
            start_ticks: procStartTicksSelf(),
        });
    });
}
main().catch((err) => {
    console.error("[hub-daemon] 启动失败:", err?.message || err);
    board.regRemoveForDaemon();
    process.exit(1);
});
