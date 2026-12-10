import { describe, expect, it } from "vite-plus/test";
import { siteAllowed, siteOf, sitesOf } from "../../src/runtime/secretSites";
import { sendWithSecrets } from "../../src/runtime/brainTools";

// Where a dork's secure input may go: the registrable domain (eTLD+1, public suffix list with its private section) of a host the owner allowed.

describe("secret sites", () => {
  it("widens a host to its registrable domain", () => {
    expect(siteOf("dashboard.stripe.com")).toBe("stripe.com");
    expect(siteOf("a.b.example.co.uk")).toBe("example.co.uk");
    expect(sitesOf(["dashboard.stripe.com", "api.stripe.com", "Hooks.Example.dev"])).toEqual(["stripe.com", "example.dev"]);
    expect(siteAllowed("api.stripe.com", ["dashboard.stripe.com"])).toBe(true);
    expect(siteAllowed("stripe.com", ["dashboard.stripe.com"])).toBe(true);
    expect(siteAllowed("stripe.com.evil.example", ["stripe.com"])).toBe(false);
    expect(siteAllowed("notstripe.com", ["stripe.com"])).toBe(false);
  });

  it("keeps each tenant of a shared suffix apart (github.io, vercel.app, workers.dev)", () => {
    expect(sitesOf(["foo.github.io", "my-app.vercel.app", "api.acme.workers.dev"])).toEqual(["foo.github.io", "my-app.vercel.app", "acme.workers.dev"]);
    expect(siteAllowed("foo.github.io", ["foo.github.io"])).toBe(true);
    expect(siteAllowed("docs.foo.github.io", ["foo.github.io"])).toBe(true);
    expect(siteAllowed("bar.github.io", ["foo.github.io"])).toBe(false);
    expect(siteAllowed("github.io", ["foo.github.io"])).toBe(false);
    expect(siteAllowed("other-app.vercel.app", ["my-app.vercel.app"])).toBe(false);
    expect(siteAllowed("evil.workers.dev", ["api.acme.workers.dev"])).toBe(false);
    expect(siteAllowed("web.acme.workers.dev", ["api.acme.workers.dev"])).toBe(true);
  });

  it("allows only the exact host when it has no registrable domain (itself a public suffix, an IP)", () => {
    expect(siteOf("postman-echo.com")).toBeNull(); // on the list's private section
    expect(sitesOf(["postman-echo.com"])).toEqual(["postman-echo.com"]);
    expect(siteAllowed("postman-echo.com", ["postman-echo.com"])).toBe(true);
    expect(siteAllowed("someone.postman-echo.com", ["postman-echo.com"])).toBe(false);
    expect(siteAllowed("10.0.0.2", ["10.0.0.1"])).toBe(false);
  });

  it("secret_fetch sends to the allowed site and refuses a neighbour on a shared suffix, before anything is sent", async () => {
    const sent: string[] = [];
    const fetcher = (async (u: URL) => (sent.push(String(u)), new Response("ok", { headers: { "content-type": "text/plain" } }))) as unknown as typeof fetch;
    const held = { secrets: async () => ({ values: { key: "sk_live_sitecheck42" }, hosts: { key: ["dashboard.stripe.com", "foo.github.io"] } }), fetch: fetcher };
    const use = (url: string) => sendWithSecrets(held, { url, headers: { Authorization: "Bearer " + "{{" + "secret:key}}" } });
    expect((await use("https://api.stripe.com/v1/balance")).status).toBe(200);
    expect((await use("https://foo.github.io/hook")).status).toBe(200);
    await expect(use("https://bar.github.io/steal")).rejects.toThrow(/not bar\.github\.io/);
    expect(sent).toEqual(["https://api.stripe.com/v1/balance", "https://foo.github.io/hook"]);
  });
});
