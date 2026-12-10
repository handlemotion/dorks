/**
 * Tier 1 of the brain's tools: cheap tools that run inside the Durable Object, never waking a box (docs/research/pi.md).
 *
 * - `web_fetch`: a URL as Markdown. Workers AI's `toMarkdown` through the `AI` binding; pages that are already text never reach it.
 * - `web_search`: Cloudflare's Web Search API through the same binding, billed to the account's AI Gateway credits. Pi may run a call
 *   again after an eviction cut it off (`replay: "safe"`), and a search run twice is billed twice; completed results are stored.
 * - `browser`: one persistent Chromium on Browser Run (`BROWSER`), driven with CDP from code the model writes, run in Dynamic Workers
 *   (`LOADER`). For pages a fetch cannot read. Never replayed after a cut-off, since its code may have clicked something.
 * - `codemode`: a script in a QuickJS sandbox that calls the other tools, for a small computation or to chain calls without each
 *   result entering the model's context. It runs inline in this object, so a script that computes blocks the object until it ends or
 *   hits its interrupt budget. A `RemoteCodemodeSandbox` in its own Worker avoids that and is the way to deploy it.
 *
 * `BRAIN_WEB` picks the sources. `fake` (the default) answers from fixed pages and results, so a run costs nothing and needs no
 * login: `wrangler dev --local` cannot reach the `AI` binding ("not supported" at startup). `live` uses the bindings, which needs
 * `wrangler dev` without `--local` (a logged-in account), or a deployed Worker.
 */
import { createInlineCodemodeSandbox } from "@earendil-works/pi-codemode/cloudflare";
import type { Extension, ToolRegistration } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { Browser, browserRun } from "agents/browser";
import { browserTool } from "agents/browser/pi";
import type { WebFetchPage, WebFetchSource } from "agents/webfetch";
import { webFetchTool } from "agents/webfetch/pi";
import type { WebSearchSource } from "agents/websearch";
import { webSearchTool } from "agents/websearch/pi";

export type WebMode = "fake" | "live";

/** The pages the fake fetch knows; any other URL gets a page that says so. */
const PAGES: Record<string, { title: string; body: string }> = {
  "https://docs.example.test/pi-brain": {
    title: "Pi brain docs",
    body: "The brain answers from what it knows, looks things up with web tools, and uses a box only when it needs a shell or files.",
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
    return {
      items: [
        { url: "https://docs.example.test/pi-brain", title: "Pi brain docs", description: "How a dork's brain picks tools by task size." },
        { url: "https://docs.example.test/other", title: "Another page", description: "A second result for " + query + "." },
      ],
      metadata: { query, requestId: "fake", latencyMs: 0 },
    };
  },
};

/** What tier 1 gives the registry, and the browser the object's Lifecycle must carry (live only). */
export function tier1(env: Env, mode: WebMode): { extensions: Extension[]; browser?: Browser; names: string[] } {
  const live = mode === "live";
  const tools: ToolRegistration[] = [
    (live ? webFetchTool({ binding: env.AI }) : webFetchTool({ source: fakeFetch })) as ToolRegistration,
    (live ? webSearchTool({ binding: env.AI, provider: "exa" }) : webSearchTool({ source: fakeSearch })) as ToolRegistration,
  ];
  const browser = live ? new Browser({ provider: browserRun(env.BROWSER) }) : undefined;
  if (browser) tools.push(browserTool({ browser, loader: env.LOADER }) as ToolRegistration);
  return {
    browser,
    extensions: [{ name: "web", tools }, createCodemodeExtension({ sandbox: createInlineCodemodeSandbox(), models: false })],
    names: [...tools.map((tool) => tool.name), "codemode"],
  };
}
