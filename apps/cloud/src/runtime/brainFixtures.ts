/**
 * Fixed sources for the brain's tools (brainTools.ts), so a run costs nothing and needs no login: BRAIN_WEB=fake (the default under
 * `wrangler dev --local`, which cannot reach the AI binding) and the brain evals (apps/pi-brain/evals). The pages and the repository
 * are small and made up; a case that needs another page adds it here.
 */
import type { WebFetchPage, WebFetchSource } from "agents/webfetch";
import type { WebSearchSource } from "agents/websearch";
import type { RepoReader } from "./brainTools";

const PAGES: Record<string, { title: string; body: string }> = {
  "https://nodejs.org/en/about/previous-releases": {
    title: "Node.js Releases",
    body: "Node.js 24.12.0 (Krypton) is the Active LTS release. Node.js 25.4.0 is the Current release. Production applications should only use Active LTS or Maintenance LTS releases.",
  },
  "https://developers.cloudflare.com/agents/harnesses/": {
    title: "Agent harnesses",
    body: "Most people building new agents should start with the Pi harness: durable runs in a Durable Object, steering, and crash recovery. Think and OpenCode are the alternatives; Think suits chat apps, OpenCode suits coding sessions in a container.",
  },
  "https://tablecraft.example/pricing": {
    title: "Tablecraft pricing",
    body: "Free: up to 3 users. Pro: $14 per user per month billed annually, or $16 per user billed monthly. Prices changed on December 1, 2026.",
  },
  "https://example.test/temporal": {
    title: "Temporal for agents",
    body: "Temporal runs agent loops as durable workflows on your own workers. Strong replay guarantees; you operate the cluster, and an idle agent still holds a worker slot.",
  },
};

export const fakeFetch: WebFetchSource = {
  async fetch({ url }) {
    const page = PAGES[url] ?? { title: "Stand-in page", body: "No fixture for " + url + "." };
    const content = "# " + page.title + "\n\n" + page.body + "\n";
    return {
      url,
      finalUrl: url,
      status: 200,
      contentType: "text/markdown",
      via: "markdown-negotiated",
      content,
      totalChars: content.length,
      title: page.title,
      headers: { "content-type": "text/markdown" },
      bytes: content.length,
      redirects: [],
    } satisfies WebFetchPage;
  },
};

export const fakeSearch: WebSearchSource = {
  async search({ query }) {
    const q = query.toLowerCase();
    const items = /tablecraft|pricing/.test(q)
      ? [{ url: "https://tablecraft.example/pricing", title: "Tablecraft pricing", description: "Pro: $14 per user per month billed annually; $16 monthly." }]
      : /node/.test(q)
        ? [{ url: "https://nodejs.org/en/about/previous-releases", title: "Node.js Releases", description: "Node.js 24.12.0 is the Active LTS; 25.4.0 is Current." }]
        : [
            { url: "https://developers.cloudflare.com/agents/harnesses/", title: "Agent harnesses", description: "Start with the Pi harness; Think and OpenCode are alternatives." },
            { url: "https://example.test/temporal", title: "Temporal for agents", description: "Durable workflows on your own workers." },
          ];
    return { items, metadata: { query, requestId: "fake", latencyMs: 0 } };
  },
};

/** acme/shop: a few files, enough for "how does our billing gate work?" and for a handful of asks about one page (the inbox). */
const REPO: Record<string, string> = {
  "README.md": "# shop\n\nThe acme storefront. Billing lives in src/billing.\n",
  "src/billing/gate.ts":
    "// Every checkout passes the billing gate: a plan must be active and the cart under its limit.\nexport function gate(plan: { active: boolean; limit: number }, cart: { total: number }) {\n  if (!plan.active) return { ok: false, reason: 'inactive' };\n  if (cart.total > plan.limit) return { ok: false, reason: 'over_limit' };\n  return { ok: true };\n}\n",
  "src/billing/plans.ts": "export const PLANS = { free: { limit: 100 }, pro: { limit: 10_000 } };\n",
  "src/login/redirect.ts": "export const afterLogin = (next?: string) => next ?? '/';\n",
  "src/inbox/InboxPage.tsx":
    "// The support inbox: the module switcher on top, Open and Done tabs, the helpdesk panel on the right.\nexport function InboxPage() {\n  return (\n    <Page>\n      <ModuleSwitcher />\n      <Tabs tabs={['Open', 'Done']} />\n      <ThreadList unread={unreadCount} />\n      <HelpdeskPanel />\n    </Page>\n  );\n}\n",
  "src/inbox/ModuleSwitcher.tsx": "export const ModuleSwitcher = () => <nav>{['Inbox', 'Orders', 'Billing'].map((m) => <a key={m}>{m}</a>)}</nav>;\n",
};

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/** Answers the GitHub REST paths brainTools reads, for acme/shop only. */
export const fakeRepo: RepoReader = async (repo, path) => {
  if (repo.toLowerCase() !== "acme/shop") return { status: 404, json: { message: "Not Found" } };
  const url = new URL(path, "https://api.github.test");
  const tree = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/git\/trees\//);
  if (tree) return { status: 200, json: { truncated: false, tree: Object.keys(REPO).map((p) => ({ path: p, type: "blob", size: REPO[p]!.length })) } };
  const contents = url.pathname.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/);
  if (contents) {
    const p = decodeURIComponent(contents[1]!);
    const text = REPO[p];
    return text === undefined ? { status: 404, json: { message: "Not Found" } } : { status: 200, json: { type: "file", path: p, size: text.length, encoding: "base64", content: b64(text) } };
  }
  if (url.pathname === "/search/code") {
    const words = (url.searchParams.get("q") ?? "")
      .replace(/repo:\S+/, "")
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    const items = Object.keys(REPO)
      .filter((p) => words.some((w) => p.toLowerCase().includes(w) || REPO[p]!.toLowerCase().includes(w)))
      .map((p) => ({ path: p, html_url: "https://github.com/acme/shop/blob/main/" + p }));
    return { status: 200, json: { total_count: items.length, items } };
  }
  return { status: 404, json: { message: "Not Found" } };
};
