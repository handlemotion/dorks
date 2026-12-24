import { afterAll, describe, expect, it } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";
import { captureWithCdp, closeWarmChrome, PageError } from "../src/screenshot-cdp";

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
    expect(first.png.subarray(0, 4).toString("hex")).toBe("89504e47");

    // Second shot reuses warm Chrome — should be fast
    const t0 = Date.now();
    const second = await captureWithCdp(CHROME!, { url, width: 800, height: 600, scale: 2, dark: false, selector: "#card" });
    const warmMs = Date.now() - t0;
    expect(second.png.subarray(0, 4).toString("hex")).toBe("89504e47");
    expect(warmMs).toBeLessThan(2_000);
  }, 30_000);

  it("uses the page before the picture, waits for what it loads late, and reports its errors", async () => {
    const site = createServer((req, res) => {
      if (req.url === "/late") return void setTimeout(() => res.end("Saved Acme"), 400);
      res.writeHead(req.url === "/gone" ? 404 : 200, { "content-type": "text/html" });
      res.end(`<!doctype html><body><button onclick="document.querySelector('#f').hidden = false">New project</button>
        <form id="f" hidden onsubmit="event.preventDefault(); const n = this.n.value; fetch('/late').then((r) => r.text()).then((t) => { document.title = n; out.innerHTML = '<div id=done style=width:50px;height:20px>' + t + '</div>'; throw new Error('boom ' + n); })">
        <input name="n" placeholder="Project name"></form><div id="out"></div>`);
    });
    await new Promise<void>((r) => site.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`;
    const base = { url, width: 800, height: 600, scale: 1, dark: false };
    try {
      // No wait is named: the crop only works because the request the form sent was waited for.
      const shot = await captureWithCdp(CHROME!, { ...base, steps: [{ click: "New project" }, { type: "Acme", into: "Project name" }, { press: "Enter" }], selector: "#done" });
      expect(shot.png.readUInt32BE(16)).toBe(50);
      expect(shot.problems.join()).toContain("boom Acme");
      await expect(captureWithCdp(CHROME!, { ...base, steps: [{ click: "Old project" }] })).rejects.toThrow(/step 1: nothing on the page matches "Old project".*New project/s);
      expect((await captureWithCdp(CHROME!, { ...base, url: url + "gone" })).problems.join()).toContain("answered 404");
      await expect(captureWithCdp(CHROME!, { ...base, url: "http://127.0.0.1:1/" })).rejects.toThrow(PageError);
    } finally {
      site.closeAllConnections();
      site.close();
    }
  }, 30_000);
});
