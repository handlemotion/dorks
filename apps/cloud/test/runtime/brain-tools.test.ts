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

  it("dork_create needs a repository: a worker is for a change with a PR", () => {
    const create = tools().all.find((t) => t.name === "dork_create")!;
    expect((create.parameters as { required?: string[] }).required).toEqual(expect.arrayContaining(["repo", "title", "message"]));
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
      sandbox: new CodemodeSandbox(),
      ...extra,
    });
    const all = brain.extensions.flatMap((e) => (e.tools ?? []) as ToolRegistration[]);
    const run = async (name: string, args: object) =>
      ((await all.find((t) => t.name === name)!.execute(args as never, { callId: "c9" } as never, {} as never)) as { structuredOutput: Record<string, unknown> }).structuredOutput;
    return { all, run, crew, vault };
  }

  it("lists the vault and asks to use an item once per call, giving references to use in secret_fetch", async () => {
    const h = host();
    expect((await h.run("vault_list", {})).items).toEqual([expect.objectContaining({ name: "stripe", refs: ["{{secret:stripe}}"] })]);
    const used = await h.run("vault_use", { items: ["stripe"], reason: "read the balance" });
    expect(used).toMatchObject({ status: "allowed", refs: ["{{secret:stripe}}"], use: "only in secret_fetch" });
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
      { secrets: async () => ({ stripe: "sk_live_abcdef123" }), fetch: fetcher },
      { url: "https://api.stripe.com/v1/balance", headers: { Authorization: "Bearer {{secret:stripe}}" } },
    );
    expect(sent[0]!.init).toMatchObject({ method: "GET", redirect: "manual", headers: { Authorization: "Bearer sk_live_abcdef123" } });
    expect(r).toEqual({ status: 200, contentType: "application/json", body: '{"echoed":"[redacted]","basic":"[redacted]"}' });
    await expect(sendWithSecrets({ secrets: async () => ({}) }, { url: "https://x.dev", headers: { a: "{{secret:nope}}" } })).rejects.toThrow(/vault_use first/);
    await expect(sendWithSecrets({ secrets: async () => ({ stripe: "sk_live_abcdef123" }) }, { url: "http://x.dev/?k={{secret:stripe}}" })).rejects.toThrow(/https only/);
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
    expect(tools().all.map((t) => t.name)).toContain("computer_task");
  });
});
