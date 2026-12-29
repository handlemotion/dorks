import { describe, expect, it } from "vite-plus/test";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { ToolRegistration } from "@earendil-works/pi-durable";
import { summaryOf } from "../../src/runtime/brainArtifacts";
import { fakeFetch, fakeRepo, fakeSearch } from "../../src/runtime/brainFixtures";
import { brainExtensions, COMPUTER_BRIEF, READ_WINDOW, sendWithSecrets, type BrainHost, type RepoReader } from "../../src/runtime/brainTools";

function tools(repo: RepoReader = fakeRepo, extra: Partial<BrainHost> = {}) {
  const brain = brainExtensions({
    preamble: () => "",
    web: { fetch: fakeFetch, search: fakeSearch },
    repo,
    crew: async () => ({}),
    saveArtifact: async () => ({ id: "a1" }),
    sandbox: new CodemodeSandbox(),
    ...extra,
  });
  const all = brain.extensions.flatMap((e) => (e.tools ?? []) as ToolRegistration[]);
  const run = async (name: string, args: object) => {
    const tool = all.find((t) => t.name === name)!;
    const r = await tool.execute(args as never, { callId: "c1" } as never, {} as never);
    return (r as { structuredOutput: Record<string, unknown> }).structuredOutput;
  };
  return { all, run };
}

describe("the brain's tools", () => {
  it("offers the model codemode alone; everything else is a function its scripts call", () => {
    const { all } = tools();
    const forModel = all.filter((t) => !t.callers || t.callers.includes("model")).map((t) => t.name);
    expect(forModel).toEqual(["codemode"]);
    expect(all.map((t) => t.name)).toEqual(expect.arrayContaining(["web_search", "web_fetch", "repo_tree", "repo_read", "repo_search", "research", "artifact_save", "dork_create"]));
  });

  it("link_share returns the line that shows a link as a card, and is offered only where the host reads cards", async () => {
    expect(tools().all.some((t) => t.name === "link_share")).toBe(false);
    const asked: [string, string | undefined][] = [];
    const linkCard = async (url: string, text?: string) => (asked.push([url, text]), { markdown: `[${text ?? "Fix login"}](${url} "dorks-link")`, title: "Fix login", unfurled: true });
    const r = await tools(fakeRepo, { linkCard }).run("link_share", { url: "https://github.com/acme/shop/pull/12" });
    expect(r).toEqual({ markdown: '[Fix login](https://github.com/acme/shop/pull/12 "dorks-link")', title: "Fix login", unfurled: true });
    const down = async (url: string, text?: string) => ({ markdown: `[${text}](${url} "dorks-link")`, unfurled: false, reason: "the page answered 404" });
    const f = await tools(fakeRepo, { linkCard: down }).run("link_share", { url: "https://intra.example/x", text: "  The runbook " });
    expect(f).toEqual({ markdown: '[The runbook](https://intra.example/x "dorks-link")', title: null, unfurled: false, reason: "the page answered 404" });
    expect(asked).toEqual([["https://github.com/acme/shop/pull/12", undefined]]);
  });

  it("file_share keeps a text file and returns the line that shows it, only where the host can store files", async () => {
    expect(tools().all.some((t) => t.name === "file_share")).toBe(false);
    const kept: { name: string; content: string }[] = [];
    const shareFile = async (a: { name: string; content: string }) => (kept.push(a), { markdown: "[plan.md](dorks-file:x/6/plan.md)" });
    const r = await tools(fakeRepo, { shareFile }).run("file_share", { name: "plan.md", content: "# Plan" });
    expect(r).toEqual({ markdown: "[plan.md](dorks-file:x/6/plan.md)" });
    expect(kept).toEqual([{ name: "plan.md", content: "# Plan" }]);
  });

  it("dork_create takes a brief and where the worker runs (a build, 'local' or 'none'), and build_list says where it can", () => {
    const create = tools().all.find((t) => t.name === "dork_create")!;
    const params = create.parameters as { required?: string[]; properties?: Record<string, unknown> };
    expect(params.required).toEqual(expect.arrayContaining(["title", "message"]));
    expect(Object.keys(params.properties ?? {})).toEqual(expect.arrayContaining(["repo", "target"]));
    expect(create.description).toMatch(/build_list/);
    expect(tools().all.map((t) => t.name)).toContain("build_list");
  });

  it("lists a repository's files under a directory", async () => {
    const r = await tools().run("repo_tree", { repo: "acme/shop", path: "src/billing" });
    expect(r.paths).toEqual(["src/billing/gate.ts", "src/billing/plans.ts"]);
    expect(r.truncated).toBe(false);
  });

  it("reads a file as text, a window at a time", async () => {
    const r = await tools().run("repo_read", { repo: "acme/shop", path: "src/billing/gate.ts" });
    expect(r.text).toMatch(/inactive/);
    expect(r.nextOffset).toBeUndefined();
    const long = "x".repeat(READ_WINDOW + 10);
    const big: RepoReader = async () => ({ status: 200, json: { type: "file", content: btoa(long) } });
    const first = await tools(big).run("repo_read", { repo: "acme/big", path: "a.txt" });
    expect(first.nextOffset).toBe(READ_WINDOW);
    expect((await tools(big).run("repo_read", { repo: "acme/big", path: "a.txt", offset: READ_WINDOW })).text).toBe("x".repeat(10));
  });

  it("searches code in one repository", async () => {
    const r = await tools().run("repo_search", { repo: "acme/shop", query: "billing gate" });
    expect((r.items as { path: string }[]).map((i) => i.path)).toContain("src/billing/gate.ts");
  });

  it("says what went wrong in words a script can read", async () => {
    await expect(tools().run("repo_read", { repo: "acme/shop", path: "nope.ts" })).rejects.toThrow(/Not found in acme\/shop/);
    await expect(tools().run("repo_tree", { repo: "not a repo" })).rejects.toThrow(/owner\/name/);
    const limited: RepoReader = async () => ({ status: 403, json: null, limitedUntil: Date.UTC(2026, 11, 10, 14) });
    await expect(tools(limited).run("repo_tree", { repo: "acme/shop" })).rejects.toThrow(/budget/);
  });
});

describe("summaryOf", () => {
  it("is the first words of an artifact, without its title or Markdown marks", () => {
    expect(summaryOf("# Runtimes\n\n**Pi** in a Durable Object wins.\n\n| a | b |")).toBe("Pi in a Durable Object wins. a b");
    expect(summaryOf("word ".repeat(100), 20)).toHaveLength(20);
  });
});

describe("the brain's vault and computer", () => {
  function host(extra: Partial<BrainHost> = {}) {
    const crew: unknown[] = [];
    const vault: unknown[] = [];
    const inputs: unknown[] = [];
    const brain = brainExtensions({
      preamble: () => "",
      web: { fetch: fakeFetch, search: fakeSearch },
      repo: fakeRepo,
      crew: async (tool, args, key) => (crew.push([tool, args, key]), { worker: "w1", started: true }),
      saveArtifact: async () => ({ id: "a1" }),
      vault: async (action, args, key) => {
        vault.push([action, args, key]);
        if (action === "list") return { items: [{ name: "stripe", title: "Stripe key", kind: "secret", scope: "shared", url: null, refs: ["stripe"] }] };
        return { requestId: "v1", action: "use", status: "allowed", items: [], refs: ["stripe"] };
      },
      inputs: async (action, args, key) => (inputs.push([action, args, key]), { requestId: "i1", status: "provided", names: ["echo_token"], refs: ["{{secret:echo_token}}"] }), // inputs.ts answers with references
      sandbox: new CodemodeSandbox(),
      ...extra,
    });
    const all = brain.extensions.flatMap((e) => (e.tools ?? []) as ToolRegistration[]);
    const run = async (name: string, args: object) =>
      ((await all.find((t) => t.name === name)!.execute(args as never, { callId: "c9" } as never, {} as never)) as { structuredOutput: Record<string, unknown> }).structuredOutput;
    return { all, run, crew, vault, inputs };
  }

  it("lists the vault and asks to use an item once per call, giving references to use in secret_fetch", async () => {
    const h = host();
    expect((await h.run("vault_list", {})).items).toEqual([expect.objectContaining({ name: "stripe", refs: ["{{secret:stripe}}"] })]);
    const used = await h.run("vault_use", { items: ["stripe"], reason: "read the balance" });
    expect(used).toMatchObject({ status: "allowed", refs: ["{{secret:stripe}}"], use: "only in secret_fetch, to the hosts the owner's card showed" });
    expect(h.vault).toEqual([
      ["list", {}, "c9"],
      ["use", { items: ["stripe"], reason: "read the balance" }, "c9"],
    ]);
  });

  it("fills references only into the request, never follows a redirect, and scrubs every value from the answer", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      sent.push({ url: String(url), init });
      return new Response(JSON.stringify({ echoed: "sk_live_abcdef123", basic: btoa("sk_live_abcdef123") }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const r = await sendWithSecrets(
      { secrets: async () => ({ values: { stripe: "sk_live_abcdef123" }, hosts: { stripe: ["stripe.com"] } }), fetch: fetcher },
      { url: "https://api.stripe.com/v1/balance", headers: { Authorization: "Bearer {{secret:stripe}}" } },
    );
    expect(sent[0]!.init).toMatchObject({ method: "GET", redirect: "manual", headers: { Authorization: "Bearer sk_live_abcdef123" } });
    expect(r).toEqual({ status: 200, contentType: "application/json", body: '{"echoed":"[redacted]","basic":"[redacted]"}' });
    await expect(sendWithSecrets({ secrets: async () => ({ values: {}, hosts: {} }) }, { url: "https://x.dev", headers: { a: "{{secret:nope}}" } })).rejects.toThrow(
      /vault_use or input_request first/,
    );
    await expect(sendWithSecrets({ secrets: async () => ({ values: { stripe: "sk_live_abcdef123" }, hosts: { stripe: ["x.dev"] } }) }, { url: "http://x.dev/?k={{secret:stripe}}" })).rejects.toThrow(
      /https only/,
    );
  });

  it("sends a value only to the site (registrable domain) of a host its card showed, and refuses every other host before sending", async () => {
    const sent: string[] = [];
    const fetcher = (async (url: URL) => (sent.push(String(url)), new Response("ok"))) as unknown as typeof fetch;
    const held = { secrets: async () => ({ values: { stripe: "sk_live_abcdef123", note: "plain" }, hosts: { stripe: ["stripe.com", "hooks.example.dev"] } }), fetch: fetcher };
    const use = (url: string, ref = "stripe") => sendWithSecrets(held, { url, headers: { Authorization: `Bearer {{secret:${ref}}}` } });
    expect((await use("https://stripe.com/v1")).status).toBe(200);
    expect((await use("https://api.stripe.com/v1/balance")).status).toBe(200);
    expect((await use("https://hooks.example.dev/in")).status).toBe(200);
    await expect(use("https://evil.example/steal")).rejects.toThrow(/may only go to stripe\.com, hooks\.example\.dev, not evil\.example/);
    await expect(use("https://stripe.com.evil.example/")).rejects.toThrow(/not stripe\.com\.evil\.example/);
    await expect(use("https://notstripe.com/")).rejects.toThrow(/not notstripe\.com/);
    // hooks.example.dev widens to its site, example.dev.
    expect((await use("https://example.dev/")).status).toBe(200);
    await expect(use("https://example.com/")).rejects.toThrow(/not example\.com/);
    // A value with no hosts (held before hosts were kept) goes nowhere.
    await expect(use("https://stripe.com/", "note")).rejects.toThrow(/may only go to no host/);
    expect(sent).toEqual(["https://stripe.com/v1", "https://api.stripe.com/v1/balance", "https://hooks.example.dev/in", "https://example.dev/"]);
  });

  it("passes the hosts a vault use names, and asks the owner for a value with a form naming its hosts", async () => {
    const h = host();
    await h.run("vault_use", { items: ["stripe"], reason: "read the balance", hosts: ["api.stripe.com"] });
    expect(h.vault.at(-1)).toEqual(["use", { items: ["stripe"], reason: "read the balance", hosts: ["api.stripe.com"] }, "c9"]);
    const asked = { title: "Echo key", fields: [{ name: "echo_token", label: "API key", kind: "secret" }], hosts: ["postman-echo.com"] };
    expect(await h.run("input_request", asked)).toMatchObject({ status: "provided", refs: ["{{secret:echo_token}}"], use: "only in secret_fetch, to the hosts the owner's card showed" });
    expect(h.inputs).toEqual([["request", asked, "c9"]]);
    expect(await h.run("input_wait", { requestId: "i1" })).toMatchObject({ status: "provided" });
  });

  it("hands a computer task to a worker on a box, with no repository", async () => {
    const h = host();
    expect(await h.run("computer_task", { title: "Export invoices", task: "Download last month's invoices from the dashboard." })).toMatchObject({ worker: "w1", computer: true });
    const [tool, args] = h.crew[0] as [string, { repo?: string; message: string }];
    expect(tool).toBe("dork_create");
    expect(args.repo).toBeUndefined();
    expect(args.message).toBe(COMPUTER_BRIEF + "\n\nTask: Download last month's invoices from the dashboard.");
  });

  it("offers no vault without a host for it (the evals)", () => {
    expect(tools().all.map((t) => t.name)).not.toContain("vault_use");
    expect(tools().all.map((t) => t.name)).not.toContain("input_request");
    expect(tools().all.map((t) => t.name)).toContain("computer_task");
  });
});
