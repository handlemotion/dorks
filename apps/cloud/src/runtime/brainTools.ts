/**
 * What a dork's brain (brain.ts) can do in a turn, as one tool: `codemode`. The model writes a script; everything else is a function
 * the script calls (`await tools.web_search({...})`), never a tool of its own. Ramp's browser agent went from 13 tools to one that runs
 * code and more than doubled its eval pass rate (docs/research/dork-product-model-2026.md, "What Ramp's browser agent teaches tier 1"),
 * and a script keeps intermediate results (a page, a file, ten search hits) out of the model's context.
 *
 * The functions, by the curve in that doc (steps 2 to 6):
 * - Lookups: `web_search`, `web_fetch`, and `browser` for a page a fetch cannot read (live only).
 * - Repositories, read-only: `repo_tree`, `repo_read`, `repo_search`, through the org's GitHub App installation and its gate
 *   (src/github/gate.ts). Nothing here writes to a repository.
 * - Research: `research` runs a subagent on one question, a Pi sub-run inside this Durable Object with its own turn and time budget. It
 *   has no session row and no chat; its report returns to the script. A survey runs several with `Promise.all`.
 * - Artifacts: `artifact_save` keeps a document or a table, which the thread shows as a card (brainArtifacts.ts).
 * - Workers: `dork_create`, `dork_list`, `dork_send`. A worker is for a change to a repository that ends in a PR, nothing less.
 * - PR facts: `pr_status`, a PR as GitHub says it is now (crew.ts, prLive.ts): the only source the dork states PR facts from.
 *
 * Every function is `callers: ["tools"]`, so the model is offered `codemode` alone. The host (brain.ts, or the evals) supplies the
 * sources: the web's (live bindings or fixed pages, brainFixtures.ts), the repository reader, the crew, the artifact store, and the
 * sandbox that runs scripts (`RemoteCodemodeSandbox` on a CodemodeSandbox object in the Worker, codemodeSandbox.ts).
 */
import { configure, type Extension, type PromptSection, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode/portable";
import { arr, int, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Context } from "@earendil-works/chord/context";
import type { WebFetchSource, WebFetchToolOptions } from "agents/webfetch";
import { webFetchTool } from "agents/webfetch/pi";
import type { WebSearchSource } from "agents/websearch";
import { webSearchTool } from "agents/websearch/pi";

/** A GitHub REST read (src/github/gate.ts `GateRead`, cut to what is used here). */
export type RepoReader = (repo: string, path: string) => Promise<{ status: number; json: unknown; limitedUntil?: number; timeout?: true }>;

/** The Worker's AI binding, as the web tools take it (so this module needs no Worker types: the evals load it under node). */
type AiBinding = Extract<WebFetchToolOptions, { binding: unknown }>["binding"];

export type CrewTool = "dork_create" | "dork_list" | "dork_send" | "pr_status";

export type BrainHost = {
  /** The dork's standing instructions (brainPrompt.ts), rendered before each request. */
  preamble: () => string;
  /** The web: Workers AI bindings when live, fixed sources otherwise. */
  web: { binding: AiBinding } | { fetch: WebFetchSource; search: WebSearchSource };
  /** `browser` (agents/browser/pi), live only: it needs Browser Run and a Worker loader. */
  browser?: ToolRegistration;
  /** Reads `repo` (owner/name) through the org's GitHub App installation. */
  repo: RepoReader;
  /** The crew's tools (crew.ts crewOp). `key` is the call's id, stable across a rerun, so a rerun starts no second worker. */
  crew: (tool: CrewTool, args: Record<string, unknown>, key: string) => Promise<unknown>;
  /** Keeps an artifact and shows its card in the thread. `key` as for `crew`. */
  saveArtifact: (a: { title: string; kind: "doc" | "table"; content: string }, key: string) => Promise<{ id: string }>;
  /**
   * A link's card (linkCards.ts) for `link_share`, with the markdown line that shows it (`text`: the link's words, default the page's
   * title). Absent (the evals), the function is not offered. Built by the host, so this module stays free of @dorks/shared (pi-brain's evals load it).
   */
  linkCard?: (url: string, text?: string) => Promise<{ markdown: string; title?: string; unfurled: boolean; reason?: string }>;
  /** A research run is starting: the brain writes what the dork said so far (its ack), so the owner is not left waiting in silence. */
  onResearch?: () => void;
  sandbox: CodemodeSandboxBase;
};

/** A research subagent's tool rounds, by default and at most, and its wall-clock budget. */
export const RESEARCH_TURNS = 8;
export const MAX_RESEARCH_TURNS = 16;
export const RESEARCH_MS = 4 * 60_000;
/** How much of a file one `repo_read` returns; `offset` reads on. */
export const READ_WINDOW = 40_000;
const MAX_TREE = 1500;
const MAX_ARTIFACT = 200_000;

const REPO = /^[\w.-]+\/[\w.-]+$/;

const RESEARCHER = [
  "You are a research subagent of a dork. Only the dork reads what you write, never a person, so the texting rules above do not apply to",
  "you. Work on the goal you are given with codemode: web_search, web_fetch, browser, and repo_tree, repo_read and repo_search for a",
  "repository. Read the sources; do not guess. Finish with a report of at most 300 words: the findings first, each with the URL or the",
  "repository path it came from, then what you could not find out.",
].join(" ");

/** A result scripts read as an object (`structuredOutput`) and the model reads as JSON. */
const result = (value: Record<string, unknown>) => ({ output: [{ type: "text" as const, text: JSON.stringify(value) }], structuredOutput: value as never });
const OBJECT = { type: "object" };

function checkRepo(repo: string) {
  if (!REPO.test(repo)) throw new Error("repo must be owner/name, like acme/shop");
  return repo;
}

/** A gate answer as JSON, or the error a script catches. */
async function get(read: RepoReader, repo: string, path: string) {
  const r = await read(repo, path);
  if (r.status === 200) return r.json as Record<string, unknown>;
  if (r.status === 0) throw new Error(r.timeout ? "GitHub did not answer in time" : "GitHub did not answer");
  if (r.limitedUntil) throw new Error("GitHub's hourly budget for this installation is used up; it resets at " + new Date(r.limitedUntil).toISOString());
  if (r.status === 404) throw new Error("Not found in " + repo + " (or the Dorks GitHub App cannot read it): " + path.split("?")[0]);
  const message = (r.json as { message?: unknown } | null)?.message;
  throw new Error("GitHub answered " + r.status + (typeof message === "string" ? ": " + message : ""));
}

const encodePath = (p: string) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/** base64 (GitHub's contents API) to text. */
function decode(b64: string) {
  const bin = atob(b64.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

function repoTools(read: RepoReader): ToolRegistration[] {
  const tree: ToolRegistration = {
    name: "repo_tree",
    description: "The files of a GitHub repository (owner/name) at a ref (default: its default branch), optionally under a directory. Read-only.",
    parameters: obj({ repo: str(), path: opt(str({ description: "A directory to list under, like src/billing" })), ref: opt(str()) }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args) => {
      const { repo, path, ref } = args as { repo: string; path?: string; ref?: string };
      const json = await get(read, checkRepo(repo), `/repos/${repo}/git/trees/${encodeURIComponent(ref || "HEAD")}?recursive=1`);
      const prefix = path ? path.replace(/^\/+|\/+$/g, "") + "/" : "";
      const all = (Array.isArray(json.tree) ? json.tree : []) as { path?: string; type?: string }[];
      const paths = all.flatMap((e) => (e.type === "blob" && typeof e.path === "string" && e.path.startsWith(prefix) ? [e.path] : []));
      return result({ repo, ref: ref || "HEAD", paths: paths.slice(0, MAX_TREE), truncated: paths.length > MAX_TREE || json.truncated === true });
    },
  };
  const readFile: ToolRegistration = {
    name: "repo_read",
    description: `One file of a GitHub repository as text, ${READ_WINDOW} characters at a time (\`offset\` reads on; \`nextOffset\` says where). Read-only.`,
    parameters: obj({ repo: str(), path: str(), ref: opt(str()), offset: opt(int({ minimum: 0 })) }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args) => {
      const { repo, path, ref, offset = 0 } = args as { repo: string; path: string; ref?: string; offset?: number };
      const json = await get(read, checkRepo(repo), `/repos/${repo}/contents/${encodePath(path)}${ref ? "?ref=" + encodeURIComponent(ref) : ""}`);
      if (Array.isArray(json)) throw new Error(path + " is a directory; list it with repo_tree");
      if (json.type !== "file" || typeof json.content !== "string") throw new Error(path + " is not a file this can read (too large, a submodule or a link)");
      const text = decode(json.content);
      const end = offset + READ_WINDOW;
      return result({ repo, path, text: text.slice(offset, end), offset, totalChars: text.length, ...(end < text.length ? { nextOffset: end } : {}) });
    },
  };
  const search: ToolRegistration = {
    name: "repo_search",
    description: "Code search in one GitHub repository (GitHub's code search: words, not regular expressions). Returns the matching files. Read-only.",
    parameters: obj({ repo: str(), query: str() }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args) => {
      const { repo, query } = args as { repo: string; query: string };
      const json = await get(read, checkRepo(repo), `/search/code?q=${encodeURIComponent(query + " repo:" + repo)}&per_page=20`);
      const items = ((Array.isArray(json.items) ? json.items : []) as { path?: string; html_url?: string }[]).map((i) => ({ path: i.path, url: i.html_url }));
      return result({ repo, query, total: typeof json.total_count === "number" ? json.total_count : items.length, items });
    },
  };
  return [tree, readFile, search];
}

const RELAYS = new Set<string>(["dork_list", "dork_get", "dork_read", "dork_wait"]);

function crewTools(host: BrainHost): ToolRegistration[] {
  // Provenance (docs/crew.md, "Grounding"): a live read is evidence; what workers said is a claim to check or attribute.
  const provenance = (tool: CrewTool) => (tool === "pr_status" ? { provenance: "evidence: read live from GitHub now" } : RELAYS.has(tool) ? { provenance: "claims: workers' words, unverified" } : {});
  const run = (tool: CrewTool) => async (args: unknown, api: ToolExecutionApi) => result({ ...((await host.crew(tool, args as Record<string, unknown>, api.callId)) as object), ...provenance(tool) });
  return [
    {
      name: "dork_create",
      description:
        "Start a worker on a change to a repository that ends in a pull request (a fix, a feature, shipping a doc as a PR). Not for questions, lookups, research or reading code: do those yourself. Returns at once; the worker's report arrives later as a message.",
      parameters: obj({
        repo: str({ description: "owner/name of the repository to change" }),
        title: str({ description: "A few words" }),
        message: str({ description: "A self-contained brief: what to change, where, and what done looks like" }),
      }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("dork_create"),
    },
    {
      name: "dork_list",
      description: "Your workers and their state.",
      parameters: obj({}),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("dork_list"),
    },
    {
      name: "pr_status",
      description:
        'Pull requests as GitHub says they are now: for each, state (open, merged, closed), mergeable (clean, conflicting, unknown), ci (passing, failing, pending, none) with every check, review, headSha and fetchedAt. prs: ["#42"], ["acme/shop#42"], a PR URL, or ["open"] for the open PRs of your workers\' repositories and every PR they follow. Call it before you state any PR, CI or merge fact: a worker\'s report is a claim, not a fact.',
      parameters: obj({ prs: arr(str()), repo: opt(str({ description: "owner/name for bare #123 numbers and for open" })) }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("pr_status"),
    },
    {
      name: "dork_send",
      description: "Send one of your workers a message: it steers its turn, or starts a new one.",
      parameters: obj({ id: str(), text: str() }),
      structuredOutputSchema: OBJECT,
      execute: run("dork_send"),
    },
  ];
}

/** Waits for `p` at most `ms`; on time running out, runs `onTimeout` and resolves undefined. */
async function within<T>(p: Promise<T>, ms: number, onTimeout: () => Promise<unknown>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  try {
    const r = await Promise.race([p, late]);
    if (r === undefined) await onTimeout().catch(() => {});
    return r;
  } finally {
    clearTimeout(timer);
  }
}

const textOf = (content: unknown) =>
  Array.isArray(content)
    ? content
        .flatMap((b: { type?: string; text?: string }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : []))
        .join("")
        .trim()
    : "";

/** The tools the evals and the brain register, and the extensions that hold them: `codemode` is the only one the model sees. */
export function brainExtensions(host: BrainHost): { extensions: Extension[]; names: string[] } {
  const web = "binding" in host.web ? host.web : null;
  const fixed = "fetch" in host.web ? host.web : null;
  const lookups = [
    (web ? webFetchTool({ binding: web.binding }) : webFetchTool({ source: fixed!.fetch })) as ToolRegistration,
    (web ? webSearchTool({ binding: web.binding, provider: "exa" }) : webSearchTool({ source: fixed!.search })) as ToolRegistration,
    ...(host.browser ? [host.browser] : []),
  ];
  const crew = crewTools(host);
  const artifact: ToolRegistration = {
    name: "artifact_save",
    description:
      "Keep a document or a table you wrote (Markdown; a table is a Markdown table) as an artifact: the thread shows it as a card the owner opens, and Details › Artifacts lists it. Use it when the owner asks for a write-up, a doc, a report or a table, instead of pasting it into a message.",
    parameters: obj({ title: str({ description: "A few words" }), content: str({ description: "Markdown" }), kind: opt(oneOf(["doc", "table"] as const)) }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args, api) => {
      const { title, content, kind } = args as { title: string; content: string; kind?: "doc" | "table" };
      if (!title.trim() || !content.trim()) throw new Error("an artifact needs a title and content");
      if (content.length > MAX_ARTIFACT) throw new Error(`an artifact is at most ${MAX_ARTIFACT} characters`);
      const { id } = await host.saveArtifact({ title: title.trim().slice(0, 120), kind: kind ?? (/^\s*\|/m.test(content) && !/^#/m.test(content) ? "table" : "doc"), content }, api.callId);
      return result({ id, title, shown: true });
    },
  };

  const link: ToolRegistration | null = host.linkCard
    ? {
        name: "link_share",
        description:
          "Show a link as a card (the page's title, description, image and domain) instead of a bare URL: a PR, a deploy, a doc, a page you recommend. Returns `markdown`, one line: put it in your reply, on a line of its own, where the card should be. A page that cannot be read (private, offline) still shows as a card with its domain; `reason` says why.",
        parameters: obj({ url: str({ description: "An http(s) URL" }), text: opt(str({ description: "The link's words where cards are not shown; default: the page's title" })) }),
        structuredOutputSchema: OBJECT,
        replay: "safe",
        execute: async (args) => {
          const { url, text } = args as { url: string; text?: string };
          const { markdown, title, unfurled, reason } = await host.linkCard!(url, text?.trim() || undefined);
          return result({ markdown, title: title ?? null, unfurled, ...(reason ? { reason } : {}) });
        },
      }
    : null;

  const preamble: Extension = { name: "dork", sections: [{ key: "preamble", tag: false, render: () => host.preamble() } satisfies PromptSection] };
  // Filled below: the research tool removes itself, the crew and artifacts from its subagent.
  const own: ToolRegistration[] = [];
  const research: ToolRegistration = {
    name: "research",
    description: `A research subagent on one question: it searches, reads pages and repositories with its own scripts, and returns a short report with its sources. Run several with Promise.all to cover a survey. \`turns\`: its tool rounds (default ${RESEARCH_TURNS}, at most ${MAX_RESEARCH_TURNS}); it stops after ${RESEARCH_MS / 60_000} minutes.`,
    parameters: obj({ goal: str({ description: "One self-contained question, with what the report must cover" }), turns: opt(int({ minimum: 1, maximum: MAX_RESEARCH_TURNS })) }),
    structuredOutputSchema: OBJECT,
    // A rerun after an eviction finds the same child conversation and submission (README "Abort and Subagents").
    replay: "safe",
    execute: async (args, api, context: Context) => {
      const { goal, turns } = args as { goal: string; turns?: number };
      host.onResearch?.();
      const child = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing) return existing.id;
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        await configure(tx, created.id, {
          extensions: { remove: [preamble] },
          tools: { remove: own },
          instructions: RESEARCHER,
          maxTurns: Math.min(MAX_RESEARCH_TURNS, Math.max(1, turns ?? RESEARCH_TURNS)),
        });
        return created.id;
      }, context);
      const conversation = (await api.conversation(child, context))!;
      const submission = await conversation.submit({ type: "input", content: goal, requestId: `research:${api.taskId}` }, context);
      const settled = await within(submission.wait(context), RESEARCH_MS, () => conversation.abort(context));
      if (!settled) return result({ goal, done: false, report: "", why: `out of time after ${RESEARCH_MS / 60_000} minutes` });
      if (settled.status !== "done" || !("answer" in settled) || !settled.answer) return result({ goal, done: false, report: "", why: (settled as { reason?: string }).reason ?? settled.status });
      const answer = await api.commit((tx) => tx.entry(settled.answer!), context);
      return result({ goal, done: true, report: textOf(answer?.model?.[0] && "content" in answer.model[0] ? answer.model[0].content : undefined) });
    },
  };
  own.push(research, artifact, ...(link ? [link] : []), ...crew);

  const tools = [...lookups, ...repoTools(host.repo), research, artifact, ...(link ? [link] : []), ...crew].map((t) => ({ ...t, callers: ["tools"] as const }));
  return {
    extensions: [preamble, { name: "brain", tools }, createCodemodeExtension({ sandbox: host.sandbox, models: false })],
    names: tools.map((t) => t.name),
  };
}
