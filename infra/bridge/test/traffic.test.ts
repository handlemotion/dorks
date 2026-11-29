import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { importTraffic, scanForPersonal, trafficLoad } from "../src/traffic";
import { loadScripts } from "../src/verification";
import { tmp } from "./helpers";

const LOG = [
  '10.1.2.3 - - [28/Nov/2026:10:00:00 +0000] "GET /api/items/7?page=2&token=abc123secretXYZ HTTP/1.1" 200 512 "-" "Mozilla"',
  '10.1.2.3 - - [28/Nov/2026:10:00:01 +0000] "GET /api/items/8 HTTP/1.1" 200 512',
  '10.1.2.3 - - [28/Nov/2026:10:00:01 +0000] "GET /api/items/7?page=2 HTTP/1.1" 200 512',
  '10.1.2.4 - - [28/Nov/2026:10:00:02 +0000] "GET /api/items HTTP/1.1" 200 2048',
  '10.1.2.4 - - [28/Nov/2026:10:00:03 +0000] "GET /users/jane.doe%40acme.com/profile HTTP/1.1" 200 90',
  '10.1.2.4 - - [28/Nov/2026:10:00:03 +0000] "GET /reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N HTTP/1.1" 200 90',
  '10.1.2.4 - - [28/Nov/2026:10:00:04 +0000] "POST /api/items HTTP/1.1" 201 10',
  '10.1.2.4 - - [28/Nov/2026:10:00:05 +0000] "GET /assets/app.js HTTP/1.1" 200 99999',
  '10.1.2.4 - - [28/Nov/2026:10:00:06 +0000] "GET /search?q=jane+doe&email=x%40y.com&sort=new HTTP/1.1" 200 10',
  '10.1.2.4 - - [28/Nov/2026:10:00:07 +0000] "GET /api/broken HTTP/1.1" 500 10',
].join("\n");

describe("production traffic as a sanitized load", () => {
  it("keeps read routes weighted by share, drops personal paths, writes and errors, and strips sensitive parameters", () => {
    const r = trafficLoad(LOG);
    expect(r.stats.format).toBe("access log");
    // /api/items/:id served 3 of the 5 kept requests (the token stripped, two are the same path), so it gets the most weight.
    expect(r.requests).toEqual([
      { path: "/api/items/7?page=2", route: "/api/items/:id", weight: 50 },
      { path: "/api/items/8", route: "/api/items/:id", weight: 50 },
      { path: "/api/items", weight: 33.3 },
      { path: "/search?sort=new", weight: 33.3 },
    ]);
    expect(r.stats.dropped).toMatchObject({ "personal data in the path": 1, "a token in the path": 1, "static file": 1, "server errors in production": 1 });
    expect(Object.keys(r.stats.dropped).some((k) => k.startsWith("writes"))).toBe(true);
    expect(r.stats.strippedParams).toBe(3); // token, q, email
    expect(JSON.stringify(r.requests)).not.toMatch(/jane|acme|eyJ|abc123|token/);
  });

  it("reads a HAR and a Sentry export, where the transaction name is the route", () => {
    const har = JSON.stringify({
      log: { entries: [{ request: { method: "GET", url: "https://shop.example/api/orders/42?x=1", headers: [{ name: "Authorization", value: "Bearer s3cr3t" }] }, response: { status: 200 } }] },
    });
    expect(trafficLoad(har).requests).toEqual([{ path: "/api/orders/42?x=1", route: "/api/orders/:id", weight: 100 }]);
    const sentry = JSON.stringify({
      data: [
        { transaction: "GET /customers/:customerId", "http.url": "https://x/customers/9", "count()": 30 },
        { transaction: "GET /customers/:customerId", "count()": 5 },
      ],
    });
    const s = trafficLoad(sentry);
    expect(s.requests).toEqual([{ path: "/customers/9", route: "/customers/:customerId", weight: 100 }]);
    expect(s.stats.dropped["a route with no concrete path (add a sample path for it)"]).toBe(5);
  });

  it("finds what is left that is personal, and refuses a raw export inside the repository", () => {
    expect(scanForPersonal('{"path":"/a?to=ann@example.com"}')).toMatch(/email/);
    expect(scanForPersonal("4242424242424242")).toMatch(/card/);
    expect(scanForPersonal("sk_live_abcdefgh12345678")).toMatch(/key/);
    expect(scanForPersonal('[{"path":"/api/items/7","weight":3}]')).toBeNull();
    const repo = tmp();
    writeFileSync(join(repo, "access.log"), LOG);
    expect(() => importTraffic({ file: "access.log", dir: repo })).toThrow(/inside the repository/);
  });

  it("writes .dorks/load/traffic.json, which the run loads by itself", async () => {
    const repo = tmp();
    const outside = tmp();
    mkdirSync(join(repo, ".dorks"), { recursive: true });
    writeFileSync(join(outside, "access.log"), LOG);
    expect(importTraffic({ file: join(outside, "access.log"), dir: repo })).toMatch(/Wrote \.dorks\/load\/traffic\.json: 4 requests over 3 routes/);
    expect(readFileSync(join(repo, ".dorks/load/traffic.json"), "utf8")).not.toContain(outside); // the file's name only, never its path
    const [script] = await loadScripts(repo, [], [], false);
    expect(script!.requests!.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /api/items/7?page=2", "GET /api/items/8", "GET /api/items", "GET /search?sort=new"]);
  });
});
