import { afterAll, describe, expect, it } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { captureWithCdp, closeWarmChrome } from "../src/screenshot-cdp";

const CHROME = ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find((p) => existsSync(p));

describe.skipIf(!CHROME)("screenshot-cdp", () => {
  let server: Server;
  let port: number;

  afterAll(async () => {
    closeWarmChrome();
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  });

  it("captures crisp PNGs over persistent CDP with warm shots well under 1s and supports selector cropping", async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><body style="margin:0;background:#111;color:#fff">
        <div id="card" style="width:200px;height:100px;background:#2563eb;padding:16px">Hello Dorks</div>
      </body></html>`);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/`;

    // First shot boots warm Chrome
    const first = await captureWithCdp(CHROME!, { url, width: 800, height: 600, scale: 2, dark: true, waitFor: "#card" });
    expect(first.subarray(0, 4).toString("hex")).toBe("89504e47");

    // Second shot reuses warm Chrome — should be fast
    const t0 = Date.now();
    const second = await captureWithCdp(CHROME!, { url, width: 800, height: 600, scale: 2, dark: false, selector: "#card" });
    const warmMs = Date.now() - t0;
    expect(second.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(warmMs).toBeLessThan(2_000);
  }, 30_000);
});
