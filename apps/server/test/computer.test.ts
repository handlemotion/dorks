import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vite-plus/test";
import { endComputer, INSTALL_HINT, runComputer } from "../src/services/computer";

// Computer use (services/computer.ts): one Cua Driver MCP connection per session, its screenshots handed back. A stand-in driver speaks
// the same newline-delimited JSON-RPC; its counter lives in the process, so it shows whether two calls shared a connection.
const dir = mkdtempSync(join(tmpdir(), "dorks-cua-"));
const bin = join(dir, "cua-driver");
writeFileSync(
  bin,
  `#!/usr/bin/env node
let n = 0, buf = "";
const say = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
process.stdin.setEncoding("utf8").on("data", (d) => {
  buf += d;
  for (let i; (i = buf.indexOf("\\n")) >= 0; ) {
    const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.id === undefined) continue;
    if (m.method === "initialize") say({ id: m.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "fake" } } });
    else if (m.method === "tools/list") say({ id: m.id, result: { tools: [{ name: "count", description: "Counts. Per connection.", inputSchema: {} }] } });
    else if (m.params.name === "count") say({ id: m.id, result: { content: [{ type: "image", data: "aW1n", mimeType: "image/png" }, { type: "text", text: "n=" + ++n + " by=" + m.params.arguments.by }] } });
    else say({ id: m.id, result: { content: [{ type: "text", text: "no such tool" }], isError: true } });
  }
});
`,
);
chmodSync(bin, 0o755);

describe("computer use", () => {
  afterAll(() => ["a", "b"].forEach(endComputer));

  it("keeps one connection per session and hands back screenshots", async () => {
    const first = await runComputer("a", 'count {"by":1}', 5_000, bin);
    expect(first).toMatchObject({ ok: true, output: "n=1 by=1", images: [{ data: "aW1n", mimeType: "image/png" }] });
    expect((await runComputer("a", "count", 5_000, bin)).output).toBe("n=2 by=undefined");
    expect((await runComputer("b", "count", 5_000, bin)).output).toBe("n=1 by=undefined");
    expect((await runComputer("a", "list_tools", 5_000, bin)).output).toBe("count: Counts.");
  });

  it("reports a refused call and a missing driver", async () => {
    expect(await runComputer("a", "nope", 5_000, bin)).toMatchObject({ ok: false, error: "no such tool" });
    expect(await runComputer("a", "count", 5_000, null)).toMatchObject({ ok: false });
    if (process.platform === "darwin") expect((await runComputer("a", "count", 5_000, null)).error).toBe(INSTALL_HINT);
  });
});
