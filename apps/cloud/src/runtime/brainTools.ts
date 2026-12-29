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
 * - Workers: `build_list`, `dork_create`, `dork_list`, `dork_send`, and `worker_share` to mention one inline in a message. A worker is for a change to a repository that ends in a PR, nothing less,
 *   unless the owner asks for one elsewhere: `target` puts it in a build (build_list), on the owner's own computer ('local') or in no project ('none').
 * - PR facts: `pr_status`, a PR as GitHub says it is now (crew.ts, prLive.ts): the only source the dork states PR facts from.
 * - The vault (docs/vault.md): `vault_list`, `vault_use` (the owner's Allow / Deny card, as for a box worker) and `vault_wait`, and
 *   `input_request` / `input_wait` for a value the owner types in (docs/secure-inputs.md). An allowed value is used only in
 *   `secret_fetch`, an HTTPS request the host fills it into and scrubs it from the answer of, so the value never reaches a script or
 *   the model, and only to the hosts its card showed: the item's own site and the hosts the dork named. Any other host is refused.
 * - A computer: `computer_task` hands a task that needs a real desktop to a worker on a box (each has one, the owner watches it in
 *   the Computer tab). The brain has no desktop of its own: a box is already the computer, and starting one per question would
 *   cost a sandbox anyway.
 *
 * Every function is `callers: ["tools"]`, so the model is offered `codemode` alone. The host (brain.ts, or the evals) supplies the
 * sources: the web's (live bindings or fixed pages, brainFixtures.ts), the repository reader, the crew, the artifact store, and the
 * sandbox that runs scripts (`RemoteCodemodeSandbox` on a CodemodeSandbox object in the Worker, codemodeSandbox.ts).
 */
import {
  configure,
  SubmissionSettled,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type Extension,
  type PromptSection,
  type ToolExecutionApi,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode/portable";
import { arr, bool, int, map, obj, oneOf, opt, str } from "@earendil-works/pi-schema";
import type { Context } from "@earendil-works/chord/context";
import type { WebFetchSource, WebFetchToolOptions } from "agents/webfetch";
import { webFetchTool } from "agents/webfetch/pi";
import type { WebSearchSource } from "agents/websearch";
import { webSearchTool } from "agents/websearch/pi";
import { MAX_SECRET_HOSTS, SECRET_REF, scrubSecrets, secretMasks, secretRef } from "@dorks/shared/inputs";
import { siteAllowed } from "./secretSites.ts";
import { DORK_TARGET, MAX_FORWARDED } from "@dorks/shared/crew";
import { REACTIONS } from "@dorks/shared/events";

/** A GitHub REST read (src/github/gate.ts `GateRead`, cut to what is used here). */
export type RepoReader = (repo: string, path: string) => Promise<{ status: number; json: unknown; limitedUntil?: number; timeout?: true }>;

/** The Worker's AI binding, as the web tools take it (so this module needs no Worker types: the evals load it under node). */
type AiBinding = Extract<WebFetchToolOptions, { binding: unknown }>["binding"];

export type CrewTool = "dork_create" | "dork_list" | "dork_send" | "dork_forward" | "message_react" | "pr_status" | "build_list" | "worker_share" | "repo_create" | "connect";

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
  /** Stores a text file for the owner to download (sharedFiles.ts) and resolves the markdown line of its card. `key` as for `crew`. Absent in the evals. */
  shareFile?: (a: { name: string; content: string }, key: string) => Promise<{ markdown: string }>;
  /**
   * The vault (vault.ts) for this dork: list, use (asks the owner on a card; `key` is the call's id, so a rerun asks no second time
   * and waits on the first card) or wait. Resolves the vault's answer; absent in the evals.
   */
  vault?: (action: "list" | "use" | "wait", args: Record<string, unknown>, key: string) => Promise<unknown>;
  /**
   * Secure inputs (inputs.ts) for this dork: request (a form the owner types values into; `key` as for `vault`) or wait. Absent in
   * the evals.
   */
  inputs?: (action: "request" | "wait", args: Record<string, unknown>, key: string) => Promise<unknown>;
  /**
   * The values this dork holds, by reference name (an allowed vault use or input request made them), and the hosts each may go to:
   * read for each secret_fetch, never kept.
   */
  secrets?: () => Promise<{ values: Record<string, string>; hosts: Record<string, string[]> }>;
  /** secret_fetch's network (the Worker's fetch; tests pass their own). */
  fetch?: typeof fetch;
  /** A research run is starting: the brain writes what the dork said so far (its ack), so the owner is not left waiting in silence. */
  onResearch?: () => void;
  /** Durable wall-clock deadline for a research subagent (default RESEARCH_MS). */
  researchTimeoutMs?: number;
  /** Structured lifecycle events for research tasks (start, done, timeout, failed, aborted), for SQLite, logs and Sentry. */
  onResearchEvent?: (event: ResearchEvent) => void;
  sandbox: CodemodeSandboxBase;
};

export type ResearchEvent =
  | {
      phase: "started";
      taskId: string;
      callId: string;
      childId: string;
      goal: string;
      maxTurns: number;
      startedAt: number;
      deadlineAt: number;
    }
  | {
      phase: "settled";
      taskId: string;
      callId: string;
      childId: string;
      goal: string;
      outcome: "done" | "timeout" | "failed" | "aborted";
      why?: string;
      startedAt: number;
      deadlineAt: number;
      endedAt: number;
      durationMs: number;
      turns: number;
      toolCalls: number;
      lastTool?: string;
      partialChars: number;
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
        "Start a worker on a change to a repository that ends in a pull request (a fix, a feature, shipping a doc as a PR). Not for questions, lookups, research or reading code: do those yourself. Small changes to one area go in one worker's message, not a worker each; an ask that belongs to a worker's task goes to it with dork_send. Returns at once; the worker's report arrives later as a message. " +
        "Call build_list first and pass target: the id of the build whose repos hold repo. target 'local' runs it on the owner's own Mac, as them (when build_list says their Dorks desktop app is connected): for anything only that computer can do, such as installing a CLI or running a login, and whenever they ask, with no repo needed; 'none' starts it with no project (leave out repo).",
      parameters: obj({
        repo: opt(str({ description: "owner/name of the repository to change (leave out with target 'none')" })),
        target: opt(str({ description: DORK_TARGET })),
        title: str({ description: "A few words" }),
        message: str({ description: "Your brief: the goal, the boundaries and what done looks like. No implementation steps or design details the owner did not state: those are the worker's call" }),
        role: opt(str({ description: "The kind of task: code, architecture, ui, creative, review, research, computer or specs (default: read from the message)" })),
        model: opt(str({ description: "The model the owner's guide calls for, by name (Opus 5.5) or id (default: picked from the guide)" })),
        effort: opt(str({ description: "low, medium, high or xhigh (default: the guide's effort for the model)" })),
        forward: opt(
          int({
            description: `Hand the worker the owner's own latest message(s) as they wrote them, with their images (1: the latest, at most ${MAX_FORWARDED}). Pass it whenever the task comes from what the owner wrote; message is then your brief beside them, only what their words leave out`,
          }),
        ),
      }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("dork_create"),
    },
    {
      name: "repo_create",
      description:
        "Create a new GitHub repository as the owner, for a project that has none yet; then start a worker in it with dork_create. Outward-facing: call it without confirmed (it creates nothing and returns the card text), ask the owner once in your reply (name, owner, visibility) and end the turn; call it again with the same arguments and confirmed true only after they said yes. Private unless they asked for public. If it returns permission_missing, tell the owner in one short line what the message says to approve in GitHub.",
      parameters: obj({
        name: str({ description: "Repository name" }),
        owner: opt(str({ description: "The owner's GitHub login or an organization's (default: the owner's own login)" })),
        private: opt(bool({ description: "Default true" })),
        description: opt(str({ description: "One line shown on GitHub" })),
        template: opt(str({ description: "owner/name of a template repository to copy" })),
        confirmed: opt(bool({ description: "true only after the owner said yes" })),
      }),
      structuredOutputSchema: OBJECT,
      // Creates a repository once per call id: a rerun after a crash would hit "already exists", which the result explains.
      execute: run("repo_create"),
    },
    {
      name: "connect",
      description:
        "Connect Namespace (Mac workers) or Run Cloud (iOS simulators) for the owner without the credential reaching you: it runs on their own Mac (needs their Dorks desktop app connected, build_list says) and saves straight into Settings › Connections. namespace installs nsc if missing, runs nsc login (the browser opens for them to approve), makes a token and saves it. runcloud opens the Run Cloud dashboard; they paste the API key into Settings › Connections › iOS Simulators. Returns at once with a flow id and where it is. When it waits on them, say so in one short line and end the turn; call it again with flowId to see it finish. Never ask for the token or for commands to be run.",
      parameters: obj({
        provider: opt(oneOf(["namespace", "runcloud"] as const)),
        region: opt(str({ description: "Namespace region: us (default) or eu" })),
        flowId: opt(str({ description: "A flow id connect returned: read it instead of starting one" })),
      }),
      structuredOutputSchema: OBJECT,
      // Starting a flow twice returns the running one; reading one is safe.
      replay: "safe",
      execute: run("connect"),
    },
    {
      name: "build_list",
      description: "Where a worker can run: the builds (machine setups) with their id and the repos each holds, which is the default, and whether the owner's own computer ('local') is connected now.",
      parameters: obj({}),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("build_list"),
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
      name: "worker_share",
      description:
        "The link that names one of your workers in your reply: the user sees its face with its live status and its title inline in your sentence, and opens its chat from there. Returns `markdown`, one link: write it inside the sentence, never on a line of its own. Mention the worker inline in your sentence whenever you write about it.",
      parameters: obj({ id: str({ description: "The worker's id, from dork_create or dork_list" }) }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("worker_share"),
    },
    {
      name: "dork_send",
      description:
        "Send one of your workers a message: it steers its turn, or starts a new one. For an ask that belongs to the task it is on or to code it just changed, while its conversation is short; independent work, or a worker that has run long, gets a new worker. To hand a worker what the owner just wrote, forward it (dork_forward) instead of retyping it here. Do not message a worker the owner is talking to directly in its own chat unless the owner asks you to.",
      parameters: obj({ id: str(), text: str() }),
      structuredOutputSchema: OBJECT,
      execute: run("dork_send"),
    },
    {
      name: "dork_forward",
      description:
        "Forward the owner's own message to one of your workers as they wrote it, with its images, instead of retyping it: the worker reads it as the owner's instruction forwarded by you, and the owner sees \"Forwarded to\" under their message. Use it when a message only needs handing to a worker on that task; then react (message_react) and reply with exactly (pass). Add a note only when the worker needs more than the owner said.",
      parameters: obj({
        id: str({ description: "The worker's id, from dork_create or dork_list" }),
        messages: opt(int({ description: `How many of the owner's latest messages to forward (default 1, at most ${MAX_FORWARDED})` })),
        note: opt(str({ description: "Your short note to the worker, shown apart from the owner's words" })),
      }),
      structuredOutputSchema: OBJECT,
      execute: run("dork_forward"),
    },
    {
      name: "message_react",
      description: `React to the owner's message with one emoji (${REACTIONS.join(" ")}) instead of a text reply: a chip on their bubble, no new message, no notification. Use it when a message needs no answer (ok, thanks, a correction you applied) or you only forwarded it to a worker; then reply with exactly (pass). Reacting again replaces it.`,
      parameters: obj({
        emoji: oneOf([...REACTIONS]),
        message: opt(int({ description: "Which of the owner's messages: 1 their latest (default), 2 the one before" })),
      }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: run("message_react"),
    },
  ];
}

/** How much of an answer secret_fetch returns. */
export const FETCH_WINDOW = 100_000;
const TEXTUAL = /^(text\/|application\/(json|xml|x-www-form-urlencoded|[\w.+-]+\+(json|xml)))/i;

/**
 * The vault and secure inputs, and the one place their values are used: an HTTPS request, only to a host the owner's card showed for
 * every value in it. The references are filled in here (the host side of the script), the request goes out without following
 * redirects (a header never travels to another host), and the answer comes back with every form of every value this dork holds
 * replaced by [redacted].
 */
function vaultTools(host: BrainHost): ToolRegistration[] {
  const vault = host.vault;
  if (!vault) return [];
  const list: ToolRegistration = {
    name: "vault_list",
    description:
      "The team's vault items this dork may ask for (the team's shared ones and the owner's personal ones): name, title, kind, scope, site and the references each gives once allowed. Never a value.",
    parameters: obj({ kind: opt(oneOf(["secret", "login", "card", "note"] as const)) }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args, api) => {
      const r = (await vault("list", {}, api.callId)) as { items?: Array<{ kind: string; refs: string[] }> };
      const kind = (args as { kind?: string }).kind;
      const items = (r.items ?? []).filter((i) => !kind || i.kind === kind).map((i) => ({ ...i, refs: i.refs.map(secretRef) }));
      return result({ items });
    },
  };
  const use: ToolRegistration = {
    name: "vault_use",
    description:
      "Ask the owner to let you use vault items (by name, from vault_list): they get an Allow / Deny card; every use is asked. Waits up to 3 minutes; still pending, call vault_wait with its requestId. Once allowed, use the references it returns only in secret_fetch, and only with the item's own site (vault_list shows it) or a host you name in hosts: the card shows them, and any other host is refused. You never see the values.",
    parameters: obj({
      items: arr(str(), { minItems: 1, maxItems: 8 }),
      reason: str({ description: "One short sentence the owner reads on the card" }),
      hosts: opt(
        arr(str(), {
          maxItems: MAX_SECRET_HOSTS,
          description:
            'Other hosts you will send these values to, besides each item\'s own site, e.g. ["api.stripe.com"]. Each allows its whole site (registrable domain: api.stripe.com allows *.stripe.com; foo.github.io only itself). Required for an item with no site.',
        }),
      ),
    }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args, api) => result(refsOf(await vault("use", args as Record<string, unknown>, api.callId))),
  };
  const wait: ToolRegistration = {
    name: "vault_wait",
    description: "Keep waiting (up to 3 more minutes) for the owner's answer on a vault_use card that was still pending.",
    parameters: obj({ requestId: str() }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args, api) => result(refsOf(await vault("wait", args as Record<string, unknown>, api.callId))),
  };
  const secretFetch: ToolRegistration = {
    name: "secret_fetch",
    description: `An HTTPS request that uses vault values: write their references (from vault_use) in the url, a header or the body, e.g. headers {Authorization: "Bearer {{secret:${"stripe_key"}}}"}. They are filled in outside your script, redirects are not followed (the answer says where it points), and every value comes back as [redacted]. Returns status, contentType and up to ${FETCH_WINDOW} characters of the body.`,
    parameters: obj({
      url: str(),
      method: opt(oneOf(["GET", "POST", "PUT", "PATCH", "DELETE"] as const)),
      headers: opt(map(str())),
      body: opt(str()),
    }),
    structuredOutputSchema: OBJECT,
    execute: async (args) => result(await sendWithSecrets(host, args as SecretRequest)),
  };
  return [list, use, wait, ...inputTools(host), secretFetch];
}

/** input_request / input_wait: a form in the chat the owner types values into, which only secret_fetch can use, and only with `hosts`. */
function inputTools(host: BrainHost): ToolRegistration[] {
  const inputs = host.inputs;
  if (!inputs) return [];
  const field = obj({
    name: str({ description: "What you write in the reference: a letter, then letters, digits or _ (e.g. stripe_key)" }),
    label: str({ description: 'The label the owner sees, e.g. "API key"' }),
    kind: oneOf(["text", "email", "secret", "otp"] as const),
    description: opt(str({ description: 'A few words shown as the placeholder, e.g. "Needs read access"' })),
    url: opt(str({ description: "The https page where the owner gets this value, shown as a link" })),
    optional: opt(bool()),
  });
  return [
    {
      name: "input_request",
      description:
        "Ask the owner for values you need but must not read (an API key, a login, a one-time code) when the vault has none: they get a form in the chat and type them in. Name every host you will send them to in hosts: the form shows them, and secret_fetch refuses any other. Waits up to 3 minutes; still pending, call input_wait with its requestId. Once provided, use the references it returns only in secret_fetch. One request at a time; if the owner dismisses it, do not ask again this turn.",
      parameters: obj({
        title: str({ description: 'A short title naming what you ask for, e.g. "Stripe API key"' }),
        description: opt(str({ description: "One short sentence on what you will use it for" })),
        fields: arr(field, { minItems: 1, maxItems: 8 }),
        hosts: arr(str(), {
          minItems: 1,
          maxItems: MAX_SECRET_HOSTS,
          description: 'The hosts these values go to, e.g. ["api.stripe.com"]. Each allows its whole site (registrable domain: api.stripe.com allows *.stripe.com; foo.github.io only itself).',
        }),
      }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: async (args, api) => result(refsOf(await inputs("request", args as Record<string, unknown>, api.callId))),
    },
    {
      name: "input_wait",
      description: "Keep waiting (up to 3 more minutes) for the owner's answer on an input_request form that was still pending.",
      parameters: obj({ requestId: str() }),
      structuredOutputSchema: OBJECT,
      replay: "safe",
      execute: async (args, api) => result(refsOf(await inputs("wait", args as Record<string, unknown>, api.callId))),
    },
  ];
}

/** A vault or input answer as the script reads it: the references as written in a request. */
function refsOf(r: unknown) {
  const v = (r ?? {}) as { refs?: string[]; status?: string; names?: string[] };
  // The vault answers with names, input requests with references already: each comes back as a reference once.
  const out = { ...v, ...(v.refs ? { refs: v.refs.map((x) => (x.startsWith("{{") ? x : secretRef(x))) } : {}) };
  return v.status === "allowed" || v.status === "provided" ? { ...out, use: "only in secret_fetch, to the hosts the owner's card showed" } : out;
}

type SecretRequest = { url: string; method?: string; headers?: Record<string, string>; body?: string };

export async function sendWithSecrets(host: Pick<BrainHost, "secrets" | "fetch">, req: SecretRequest) {
  const held = (await host.secrets?.()) ?? { values: {}, hosts: {} };
  const values = new Map(Object.entries(held.values));
  const missing = new Set<string>();
  const used = new Set<string>();
  const fill = (s: string) =>
    s.replace(SECRET_REF, (m, n: string) => {
      const v = values.get(n);
      if (v === undefined) missing.add(n);
      else used.add(n);
      return v ?? m;
    });
  const url = fill(req.url);
  const headers = Object.fromEntries(Object.entries(req.headers ?? {}).map(([k, v]) => [k, fill(String(v))]));
  const body = req.body === undefined ? undefined : fill(req.body);
  if (missing.size) throw new Error(`No value for ${[...missing].map(secretRef).join(", ")}: ask the owner for it with vault_use or input_request first.`);
  let target: URL;
  try {
    target = new URL(url);
  } catch {
    throw new Error("url must be an absolute https:// URL");
  }
  if (target.protocol !== "https:") throw new Error("secret_fetch sends values over https only");
  // Only to a site the owner's card showed for every value in the request (secretSites.ts: the same registrable domain, or the
  // exact host when it has none). The host is the one the request really goes to: read after filling in, so a value cannot pick it.
  for (const n of used) {
    const allowed = held.hosts[n] ?? [];
    if (!siteAllowed(target.hostname, allowed))
      throw new Error(
        `${secretRef(n)} may only go to ${allowed.length ? allowed.join(", ") : "no host"}, not ${target.hostname}. To send it there, ask the owner again (vault_use or input_request) naming that host in hosts.`,
      );
  }
  const masks = secretMasks(values);
  const res = await (host.fetch ?? fetch)(target, { method: req.method ?? "GET", headers, body, redirect: "manual" });
  const contentType = res.headers.get("content-type") ?? "";
  const location = res.headers.get("location");
  const raw = !contentType || TEXTUAL.test(contentType) ? scrubSecrets(await res.text(), masks) : null;
  return {
    status: res.status,
    contentType,
    ...(location ? { location: scrubSecrets(location, masks) } : {}),
    ...(raw === null ? { body: "", note: `not text (${contentType}); not returned` } : { body: raw.slice(0, FETCH_WINDOW), ...(raw.length > FETCH_WINDOW ? { truncated: true } : {}) }),
  };
}

/** What a worker started by computer_task is told, before the task itself. */
export const COMPUTER_BRIEF =
  "A computer task from your dork, not a code change: there is no repository and no pull request. Do it on your computer (its " +
  "desktop and Chrome; the owner can watch it in the Computer tab). If it needs a login or a key, look in the vault (vault_list, " +
  "vault_use). Show what you saw with screenshot_share, and finish with a short report of the result.";

function computerTool(host: BrainHost): ToolRegistration {
  return {
    name: "computer_task",
    description:
      "Hand a task that needs a real computer (a desktop app, clicking through a site or a dashboard, a sign-in, a download) to a worker on a box: it does it on its desktop, which the owner can watch, and reports back as a message. Not for a page a fetch or the browser tool can read. Returns at once.",
    parameters: obj({ title: str({ description: "A few words" }), task: str({ description: "What to do and what to report, self-contained" }) }),
    structuredOutputSchema: OBJECT,
    replay: "safe",
    execute: async (args, api) => {
      const { title, task } = args as { title: string; task: string };
      if (!task.trim()) throw new Error("task is required");
      return result({ ...((await host.crew("dork_create", { title, message: `${COMPUTER_BRIEF}\n\nTask: ${task.trim()}` }, api.callId)) as object), computer: true });
    },
  };
}

const RESEARCH_SIGNAL_KEY = "answered";
const MAX_PARTIAL_REPORT = 2_000;

type ResearchCheckpoint = {
  childId: ConversationId;
  startedAt: number;
  deadlineAt: number;
};

type ChildProgress = {
  turns: number;
  toolCalls: number;
  lastTool?: string;
  partialReport: string;
};

const EMPTY_PROGRESS: ChildProgress = { turns: 0, toolCalls: 0, partialReport: "" };

const textOf = (content: unknown) =>
  Array.isArray(content)
    ? content
        .flatMap((b: { type?: string; text?: string }) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : []))
        .join("")
        .trim()
    : "";

type ModelMsg = { role?: string; content?: unknown; toolName?: string; details?: { calls?: { name?: string; status?: string }[] }; isError?: boolean; stopReason?: string };

function lastToolLabel(m: ModelMsg): string | undefined {
  const calls = m.details?.calls;
  const lastNested = Array.isArray(calls) && calls.length ? calls.at(-1) : undefined;
  if (lastNested?.name) return `${lastNested.name}${lastNested.status && lastNested.status !== "ok" ? ` (${lastNested.status})` : ""}`;
  return typeof m.toolName === "string" ? `${m.toolName}${m.isError ? " (error)" : ""}` : undefined;
}

function summarizeEntries(ordered: readonly EntryRecord[]): ChildProgress {
  let turns = 0;
  let toolCalls = 0;
  let lastTool: string | undefined;
  const notes: string[] = [];
  for (const entry of ordered) {
    const m = entry.model?.[0] as ModelMsg | undefined;
    if (!m) continue;
    if (entry.kind === "pi.assistant" && m.role === "assistant") {
      turns++;
      const calls = Array.isArray(m.content) ? (m.content as { type?: string; name?: string }[]).filter((b) => b?.type === "toolCall" && typeof b.name === "string") : [];
      toolCalls += calls.length;
      if (calls.length) lastTool = calls.at(-1)!.name;
      if (m.stopReason !== "aborted" && m.stopReason !== "error") {
        const t = textOf(m.content);
        if (t) notes.push(t);
      }
    } else if (entry.kind === "pi.tool-result" && m.role === "toolResult") {
      lastTool = lastToolLabel(m) ?? lastTool;
    }
  }
  return { turns, toolCalls, ...(lastTool ? { lastTool } : {}), partialReport: notes.join("\n\n").slice(0, MAX_PARTIAL_REPORT) };
}

/** Reads a research child conversation's progress for diagnostics and partial findings on timeout or failure. */
async function inspectChildProgress(api: ToolExecutionApi, childId: ConversationId | undefined, context: Context): Promise<ChildProgress> {
  if (childId === undefined) return EMPTY_PROGRESS;
  try {
    const page = await api.commit((tx) => tx.scanEntries({ conversationId: childId }, 200), context);
    const ordered = [...page.items].sort((a, b) => Number(a.id) - Number(b.id)) as EntryRecord[];
    return summarizeEntries(ordered);
  } catch {
    return EMPTY_PROGRESS;
  }
}

function formatBudget(ms: number) {
  if (ms >= 60_000 && ms % 60_000 === 0) return `${ms / 60_000} minutes`;
  if (ms >= 1_000) return `${Math.round(ms / 1000)}s`;
  return `${ms} ms`;
}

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
          "Format a link as an inline reference (site icon and text, or the GitHub mark and PR/issue number) instead of a bare URL: a PR, a deploy, a doc, a page you recommend. Returns `markdown`, one link: write it inline inside your sentence, never on a line of its own. A page that cannot be read still renders as a plain inline link; `reason` says why.",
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

  const file: ToolRegistration | null = host.shareFile
    ? {
        name: "file_share",
        description:
          "Give the owner a file to download on their Mac, the web or their phone: Markdown, CSV (opens in Excel and Numbers), JSON, any text. Use it when they ask for a file. Returns `markdown`, one line: put it in your reply exactly as written, on a line of its own. A real .xlsx, a PDF or another binary file needs a worker, which has its own file_share.",
        parameters: obj({ name: str({ description: 'The file\'s name with its extension, e.g. "Q4 revenue.csv"' }), content: str({ description: "The whole file, as text" }) }),
        structuredOutputSchema: OBJECT,
        replay: "safe",
        execute: async (args, api) => {
          const { name, content } = args as { name: string; content: string };
          if (!name.trim() || !content) throw new Error("a file needs a name and content");
          return result(await host.shareFile!({ name, content }, api.callId));
        },
      }
    : null;

  const preamble: Extension = { name: "dork", sections: [{ key: "preamble", tag: false, render: () => host.preamble() } satisfies PromptSection] };
  // Filled below: the research tool removes itself, the crew and artifacts from its subagent.
  const own: ToolRegistration[] = [];
  const researchTimeoutMs = host.researchTimeoutMs ?? RESEARCH_MS;
  const resolveChildId = async (api: ToolExecutionApi, checkpoint: ResearchCheckpoint | undefined, context: Context) =>
    checkpoint?.childId ?? (await api.commit(async (tx) => (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0]?.id, context));
  const emitSettled = (
    api: ToolExecutionApi,
    meta: { childId: ConversationId | undefined; goal: string; startedAt: number; deadlineAt: number; endedAt: number },
    outcome: "done" | "timeout" | "failed" | "aborted",
    progress: ChildProgress,
    partialChars: number,
    why?: string,
  ) => {
    host.onResearchEvent?.({
      phase: "settled",
      taskId: String(api.taskId),
      callId: api.callId,
      childId: String(meta.childId ?? ""),
      goal: meta.goal,
      outcome,
      ...(why ? { why } : {}),
      startedAt: meta.startedAt,
      deadlineAt: meta.deadlineAt,
      endedAt: meta.endedAt,
      durationMs: Math.max(0, meta.endedAt - meta.startedAt),
      turns: progress.turns,
      toolCalls: progress.toolCalls,
      ...(progress.lastTool ? { lastTool: progress.lastTool } : {}),
      partialChars,
    });
  };
  const finishResearch = async (goal: string, api: ToolExecutionApi, context: Context, signal: Awaited<ReturnType<ToolExecutionApi["readSignal"]>>, checkpoint: ResearchCheckpoint | undefined) => {
    const childId = await resolveChildId(api, checkpoint, context);
    const startedAt = checkpoint?.startedAt ?? (await api.memo<number>("startedAt", context)) ?? api.now();
    const deadlineAt = checkpoint?.deadlineAt ?? startedAt + researchTimeoutMs;
    const endedAt = api.now();
    const durationMs = Math.max(0, endedAt - startedAt);
    const meta = { childId, goal, startedAt, deadlineAt, endedAt };
    const conversation = childId !== undefined ? await api.conversation(childId, context) : undefined;

    if (signal?.kind === "value") {
      const settled = signal.value as { status: string; answer?: EntryId; reason?: string };
      const progress = await inspectChildProgress(api, childId, context);
      if (settled.status === "done" && settled.answer) {
        const answer = await api.commit((tx) => tx.entry(settled.answer!), context);
        const report = textOf(answer?.model?.[0] && "content" in answer.model[0] ? answer.model[0].content : undefined);
        emitSettled(api, meta, "done", progress, report.length);
        return result({ goal, done: true, report });
      }
      const why = settled.reason ?? settled.status;
      emitSettled(api, meta, "failed", progress, progress.partialReport.length, why);
      return result({
        goal,
        done: false,
        report: progress.partialReport,
        why,
        turns: progress.turns,
        toolCalls: progress.toolCalls,
        ...(progress.lastTool ? { lastTool: progress.lastTool } : {}),
        durationMs,
      });
    }

    // Durable deadline expired: abort the child and return diagnostics plus any partial findings.
    if (conversation) {
      await conversation.abort(context).catch((e: unknown) => console.error("research: abort on timeout failed", e instanceof Error ? e.message : e));
    }
    const progress = await inspectChildProgress(api, childId, context);
    const why = `out of time after ${formatBudget(researchTimeoutMs)} (${progress.turns} turns, ${progress.toolCalls} tool calls${progress.lastTool ? `, last: ${progress.lastTool}` : ""})`;
    emitSettled(api, meta, "timeout", progress, progress.partialReport.length, why);
    return result({
      goal,
      done: false,
      report: progress.partialReport,
      why,
      timedOut: true,
      turns: progress.turns,
      toolCalls: progress.toolCalls,
      ...(progress.lastTool ? { lastTool: progress.lastTool } : {}),
      durationMs,
    });
  };
  const research: ToolRegistration = {
    name: "research",
    description: `A research subagent on one question: it searches, reads pages and repositories with its own scripts, and returns a short report with its sources. Run several with Promise.all to cover a survey. \`turns\`: its tool rounds (default ${RESEARCH_TURNS}, at most ${MAX_RESEARCH_TURNS}); it stops after ${RESEARCH_MS / 60_000} minutes.`,
    parameters: obj({ goal: str({ description: "One self-contained question, with what the report must cover" }), turns: opt(int({ minimum: 1, maximum: MAX_RESEARCH_TURNS })) }),
    structuredOutputSchema: OBJECT,
    // Parks on SubmissionSettled + durable deadline (README "Tools that park"): holds no process while the child runs,
    // survives DO evictions without counting against restartLimit or resetting its deadline, and aborts the child in cancel().
    replay: "safe",
    execute: async (args, api, context: Context) => {
      const { goal, turns } = args as { goal: string; turns?: number };
      const maxTurns = Math.min(MAX_RESEARCH_TURNS, Math.max(1, turns ?? RESEARCH_TURNS));
      const checkpoint = api.checkpoint as ResearchCheckpoint | undefined;
      const signal = await api.readSignal(SubmissionSettled, RESEARCH_SIGNAL_KEY, context);
      if (signal !== undefined || api.wake !== undefined) return finishResearch(goal, api, context, signal, checkpoint);

      host.onResearch?.();
      const startedAt = await api.memo("startedAt", api.now(), context);
      const deadlineAt = startedAt + researchTimeoutMs;
      const childId = await api.commit(async (tx) => {
        const existing = (await tx.scanConversations({ ownerTaskId: api.taskId }, 1)).items[0];
        if (existing) return existing.id;
        const created = await tx.createConversation({ ownership: { kind: "task", taskId: api.taskId } });
        await configure(tx, created.id, {
          extensions: { remove: [preamble] },
          tools: { remove: own },
          instructions: RESEARCHER,
          maxTurns,
        });
        return created.id;
      }, context);
      await api.details({ childId: String(childId), goal: goal.slice(0, 200), startedAt, deadlineAt }, context);
      const conversation = (await api.conversation(childId, context))!;
      await conversation.submit({ type: "input", content: goal, requestId: `research:${api.taskId}`, notify: { taskId: api.taskId, key: RESEARCH_SIGNAL_KEY } }, context);
      host.onResearchEvent?.({
        phase: "started",
        taskId: String(api.taskId),
        callId: api.callId,
        childId: String(childId),
        goal,
        maxTurns,
        startedAt,
        deadlineAt,
      });
      return {
        kind: "sleep",
        checkpoint: { childId, startedAt, deadlineAt } satisfies ResearchCheckpoint,
        signals: [SubmissionSettled.key(RESEARCH_SIGNAL_KEY)],
        until: deadlineAt,
      };
    },
    cancel: async (args, api, context: Context) => {
      const { goal } = args as { goal: string };
      const checkpoint = api.checkpoint as ResearchCheckpoint | undefined;
      const childId = await resolveChildId(api, checkpoint, context);
      const conversation = childId !== undefined ? await api.conversation(childId, context) : undefined;
      if (conversation) {
        await conversation.abort(context).catch((e: unknown) => console.error("research: abort on cancel failed", e instanceof Error ? e.message : e));
      }
      const progress = await inspectChildProgress(api, childId, context);
      const startedAt = checkpoint?.startedAt ?? (await api.memo<number>("startedAt", context)) ?? api.now();
      const deadlineAt = checkpoint?.deadlineAt ?? startedAt + researchTimeoutMs;
      emitSettled(api, { childId, goal, startedAt, deadlineAt, endedAt: api.now() }, "aborted", progress, progress.partialReport.length, "aborted by parent");
    },
  };
  const computer = computerTool(host);
  own.push(research, artifact, ...(link ? [link] : []), ...(file ? [file] : []), ...crew, computer);

  const tools = [...lookups, ...repoTools(host.repo), research, artifact, ...(link ? [link] : []), ...(file ? [file] : []), ...crew, computer, ...vaultTools(host)].map((t) => ({
    ...t,
    callers: ["tools"] as const,
  }));
  return {
    extensions: [preamble, { name: "brain", tools }, createCodemodeExtension({ sandbox: host.sandbox, models: false })],
    names: tools.map((t) => t.name),
  };
}
