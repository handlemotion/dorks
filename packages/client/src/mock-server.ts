// An in-memory stand-in for apps/server's UI listener, implementing the contract in docs/architecture.md: the REST routes, the
// `/api/live` SSE invalidation stream and a scripted fake agent. It lets the web app and the e2e run with no real server, and it
// is what this package's own tests talk to. Node-only, and it imports nothing at runtime so `node src/mock-cli.ts` works as is.
import { createHash, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type {
  AgentModelChoice,
  BuildView,
  ChatRun,
  MachineType,
  ClientEvent,
  CommentAnchor,
  CommentView,
  DraftChanges,
  McpServerView,
  PullRequestView,
  RunStep,
  RunView,
  ShipStage,
  ShipView,
  SkillCandidate,
  SkillView,
  VaultField,
  VaultItemView,
  VaultKind,
  VaultScope,
} from "@dorks/shared";
import {
  claudeModelError,
  DEFAULT_CLAUDE_MODEL,
  freeVaultName,
  MACHINE_TYPES,
  MAX_DORKS,
  primaryDork,
  inputSaveChoice,
  ARTIFACT_TOOL,
  CARD_TOOL,
  QUESTION_TOOL,
  questionNotification,
  SILENT_REPLY,
  questionSubmission,
  VAULT_TEMPLATES,
  vaultKind,
  vaultNameFrom,
  vaultRefs,
  vaultScope,
  titleFromMessage,
  workerAttachmentMarkdown,
} from "@dorks/shared";
import type { Attention, Dork, DorkMachine, Me, PhoneStatus, Settings, SnapshotStatus, Usage, VerificationView } from "./types.ts";
import { defaultRoster, parseRoster, pickModel, RosterError, rosterView, type Roster, type RosterConnections, type RosterRole } from "@dorks/shared/roster";
import { freshDorkName } from "@dorks/shared/dorkVoice";
import { turnDiedMessage, turnRecoveredMessage, type TurnDeath } from "@dorks/shared";
import type { DictationSettings } from "@dorks/shared/dictation";
import { mockAutomations } from "./mock-automations.ts";
import { mockCloud, mockVerificationAllowance, type MockCloudPlace, type MockOrgRuntime, type MockVerificationUsage } from "./mock-cloud.ts";

/** A 200-character word and a URL with no spaces, for the mock's "worst case" turn (worstCase). */
const WORST_WORD = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(5).slice(0, 200);
const WORST_URL = `https://example.com/${"really-long-path-segment/".repeat(6)}?token=${"0123456789abcdef".repeat(8)}#${"L".repeat(40)}`;
/** The "worst case" turn's answer: a long word, a bare URL, a wide table, a long code line and an image, each its own bubble or row. */
const WORST_CASE_ANSWER = [
  `A word with no breaks: ${WORST_WORD}`,
  `A link with no spaces: ${WORST_URL} and \`inline/${WORST_WORD}/code\``,
  `| Repository | Pull request | Status | Checks | Deploy | Note |\n| --- | --- | --- | --- | --- | --- |\n| handlemotion-enterprise-platform/an-extremely-long-repository-name | #123456 Give every chat a controlled content width | Open | 42 passed, 0 failed | production | ${WORST_WORD} |\n| octocat/hello-world | #1 Fix the flaky login test | Merged | 3 passed | preview | short |`,
  `\`\`\`ts\nexport const url = "${WORST_URL}" // ${WORST_WORD}\n\`\`\``,
  `A link card: [${WORST_WORD}](${WORST_URL} "dorks-link")`,
  "![A wide picture](/favicon.png)",
].join("\n\n---\n\n");
/** The "worst case" answer for a prompt that asks for it, else `answer`. */
const worstCaseOr = (prompt: string, answer: string) => (/\bworst case\b/i.test(prompt) ? WORST_CASE_ANSWER : answer);

/**
 * Link cards as the Worker read them from these pages (GET /api/links); the mock serves them for the "links" turn. Their pictures are
 * chat images (`imageId`) the mock fetches from MOCK_LINK_IMAGES the first time a card is asked for, as the Worker keeps them.
 */
const MOCK_LINK_CARDS: Record<string, { url: string; domain: string; title: string; description: string; imageId: string; siteName?: string; unfurled: true }> = {
  "https://github.com/octocat/Hello-World/pull/1": {
    url: "https://github.com/octocat/Hello-World/pull/1",
    domain: "github.com",
    title: "Edited README via GitHub by unoju · Pull Request #1 · octocat/Hello-World",
    description: "My first repository on GitHub! Contribute to octocat/Hello-World development by creating an account on GitHub.",
    imageId: "11111111111111111111111111111111",
    siteName: "GitHub",
    unfurled: true,
  },
  "https://developers.cloudflare.com/workers/": {
    url: "https://developers.cloudflare.com/workers/",
    domain: "developers.cloudflare.com",
    title: "Cloudflare Workers",
    description: "Build and deploy serverless applications across Cloudflare's global network with Workers.",
    imageId: "22222222222222222222222222222222",
    siteName: "Cloudflare Docs",
    unfurled: true,
  },
};
/** Stand-ins for screenshots of different shapes (a desktop page, a phone, a square crop, a wide banner), as inline SVG. */
const mockShot = (alt: string, w: number, h: number, fill: string) => ({
  alt,
  src: `data:image/svg+xml;base64,${Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${fill}"/><rect x="${w * 0.08}" y="${h * 0.08}" width="${w * 0.84}" height="${h * 0.12}" rx="12" fill="#fff" opacity=".85"/><rect x="${w * 0.08}" y="${h * 0.28}" width="${w * 0.5}" height="${h * 0.56}" rx="12" fill="#fff" opacity=".55"/><text x="${w / 2}" y="${h * 0.17}" font-family="sans-serif" font-size="${Math.round(Math.min(w, h) * 0.07)}" text-anchor="middle" fill="#111">${alt}</text></svg>`,
  ).toString("base64")}`,
});
const MOCK_SHOTS = [
  mockShot("Invoices", 1440, 900, "#c7d2fe"),
  mockShot("Phone", 390, 844, "#fde68a"),
  mockShot("Totals", 800, 800, "#bbf7d0"),
  mockShot("Banner", 1600, 500, "#fecaca"),
  mockShot("Settings", 1440, 900, "#e9d5ff"),
];
/**
 * Site icons as the Worker keeps them (a link card's `iconId`): the front page of each of these sites answers with one, which an
 * inline reference to any of its pages shows. Fetched once from the site; offline, a drawn letter stands in.
 */
const MOCK_SITE_ICONS: Record<string, { iconId: string; src: string; fill: string }> = {
  "https://www.postgresql.org/": { iconId: "33333333333333333333333333333333", src: "https://www.postgresql.org/favicon.ico", fill: "#336791" },
  "https://developers.cloudflare.com/": { iconId: "44444444444444444444444444444444", src: "https://developers.cloudflare.com/favicon.png", fill: "#f6821f" },
  "https://playwright.dev/": { iconId: "55555555555555555555555555555555", src: "https://playwright.dev/img/playwright-logo.svg", fill: "#2ead33" },
};
const mockLetterIcon = (url: string, fill: string) =>
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${fill}"/><text x="16" y="23" font-family="system-ui,sans-serif" font-size="20" font-weight="600" text-anchor="middle" fill="#fff">${new URL(url).hostname.replace(/^www\./, "")[0]!.toUpperCase()}</text></svg>`,
  );
const MOCK_LINK_IMAGES: Record<string, string> = {
  "11111111111111111111111111111111": "https://opengraph.githubassets.com/c697728ff9e7afc375e1482d964237df803fbfde94ca518b2cf38891ea4821de/octocat/Hello-World/pull/1",
  "22222222222222222222222222222222": "https://developers.cloudflare.com/workers/og.png?v=ca5b365c81297410",
};
/**
 * The answer to a prompt that asks for "links": the PR and docs as link cards, and a private page whose card is the fallback one; else
 * `otherwise`'s. "only the link": a message that is nothing but a card. "inline link": a card's link inside a sentence.
 * "references": a sentence that names a worker (`worker`, its worker_share link), a pull request and an ordinary link inline.
 */
/** A dork's answer about its workers: "references" names one with its pull request and a link, "workers" names them all; else nothing. */
const mockCrewAnswer = (prompt: string, crew: { id: string; title: string; prUrl?: string }[]) => {
  const opened = crew.find((w) => w.prUrl) ?? crew[0];
  if (/\breferences\b/i.test(prompt)) return mockReferencesAnswer(opened && { link: workerAttachmentMarkdown(opened.id, opened.title), pr: opened.prUrl });
  if (crew.length && /\bworkers\b/i.test(prompt)) return `Here's where they are: ${crew.map((w) => workerAttachmentMarkdown(w.id, w.title)).join(" and ")} are both still at it.`;
  return undefined;
};
export const mockReferencesAnswer = (worker?: { link: string; pr?: string }) => {
  const pr = worker?.pr ?? "https://github.com/acme/demo/pull/981";
  const number = /\/pull\/(\d+)/.exec(pr)?.[1];
  return `${worker ? `${worker.link} opened` : "I opened"} [#${number}](${pr}) for the invoices table, following the [Postgres guide to altering tables](https://www.postgresql.org/docs/current/ddl-alter.html). The same pattern is in vercel/next.js: https://github.com/vercel/next.js/pull/58000.`;
};
const MOCK_PR_LINK = "https://github.com/octocat/Hello-World/pull/1";
const mockLinksAnswer = (prompt: string, otherwise: () => string) =>
  /\bonly the link\b/i.test(prompt)
    ? `[Pull request #1](${MOCK_PR_LINK} "dorks-link")`
    : /\bmessy attachments\b/i.test(prompt)
      ? [
          `[Pull request #1](${MOCK_PR_LINK} "dorks-link")`,
          "",
          "- Same-edge hosting: `apps/site` builds `@dorks/web` into `/_webapp/` and serves `/app`.",
          "- Web parity & remote control: added `webCors`, direct cookie-auth mode, and clean `/<orgslug>` routing.",
          "- Verified: unit tests pass and live cookie auth works against `cloud` (8787).",
          "",
          `![Sign in to Dorks](${MOCK_SHOTS[0]!.src}) Preview: [box-node-ef7070a8ea88b1f3.on.boat.dev](https://box-node-ef7070a8ea88b1f3.on.boat.dev)`,
        ].join("\n")
      : /\bfollowup duplicate link\b/i.test(prompt)
        ? `No action needed — the new comment on PR #1 is only a usage-limit notice.\n\n[Pull request #1](${MOCK_PR_LINK} "dorks-link")`
        : /\bwrapped shared links\b/i.test(prompt)
          ? [
              `- Once PR #1 merges and cuts the next release, the app will connect normally.`,
              ``,
              `[Pull request #1](${MOCK_PR_LINK} "dorks-link")No action needed on PR #1 — automated Codex usage-limit notice. Waiting on CI.`,
              ``,
              `[Pull request #1](${MOCK_PR_LINK} "dorks-link")\nFollowed by text on the next line.`,
              ``,
              `PR #1 is merged. Waiting on CI.\n[Pull request #1](${MOCK_PR_LINK} "dorks-link")`,
              ``,
              `I opened [pull request #1](${MOCK_PR_LINK} "dorks-link") for the checkout fix.`,
            ].join("\n")
          : /\binline link\b/i.test(prompt)
            ? `I opened [pull request #1](${MOCK_PR_LINK} "dorks-link") for the checkout fix. CI is running, and I'll merge it once it's green.`
            : /\blinks\b/i.test(prompt)
              ? `The checkout fix is up for review and deployed to staging.\n\n${Object.values(MOCK_LINK_CARDS)
                  .map((c) => `[${c.title}](${c.url} "dorks-link")`)
                  .join("\n\n")}\n\n[Staging checkout](https://staging.acme.internal/checkout "dorks-link")\n\nStaging is behind the VPN, so its card shows the address only.`
              : otherwise();
const mockFallbackCard = (url: string) => {
  try {
    return { url, domain: new URL(url).hostname.replace(/^www\./, ""), unfurled: false };
  } catch {
    return { url, domain: url, unfurled: false };
  }
};

/**
 * What a dork says back to an ask it handles itself, as a person texting would: a short answer about what was asked, matched on its
 * topic, else one of a few general replies, so a thread of asks never reads as the same line over and over.
 */
const NERD_REPLIES: [RegExp, string[]][] = [
  [
    /\bwalk me through\b/i,
    [
      "Here's the plan for the billing launch, start to finish.\n\nFirst, the invoices table: it's merged and backfilled, and every account from before March has its history migrated. Totals match the old ledger to the cent on the 40 accounts I spot-checked.\n\nSecond, the billing API. Two of three endpoints are live behind the flag: list invoices and fetch one. Refunds is next; it needs the currency rounding fix first, which a worker has open as a PR and should land today.\n\nThird, the rollout. We turn the flag on for the team account Monday, watch errors and p95 for a day, then go to 10% of workspaces Tuesday and everyone Thursday if nothing moves.\n\nRisks: the refunds endpoint slipping past Tuesday, and the old ledger's rounding on a handful of yen accounts, which I'll list for you before Monday.\n\nI'll post a short update here each evening until it's out.",
    ],
  ],
  [/\breview(ed|er|ers)?\b/i, ["Maya reviewed it yesterday and approved, with one nit on the migration name.", "Nobody yet. I've asked Sam, who wrote the table code."]],
  [
    /\b(deploy|logs?)\b/i,
    ["The last deploy went out at 14:02 and the logs are clean. One retry on the billing worker, nothing failed.", "Logs look fine: no errors since this morning's deploy, p95 steady at 180 ms."],
  ],
  [
    /\b(friday|left|deadline|before)\b/i,
    ["Two things: the invoices migration needs review, and the billing API still has a failing test. Both are on track.", "Just the billing API. The invoices table is done and merged."],
  ],
  [
    /\b(summar(y|ise|ize)|yesterday|recap)\b/i,
    ["Invoices table merged.\n---\nBilling API half wired, one test failing.\n---\nNo incidents.", "Shipped the invoices table, started the billing API, fixed the flaky login test."],
  ],
  [/\b(invoice|invoices|billing)\b/i, ["The invoices table is in. The billing API reads from it now, and the totals match.", "Billing API: two of three endpoints wired. The refunds one is next."]],
  [
    /\b(test|tests|flaky|ci)\b/i,
    ["CI is green on main. The flaky login test passed five runs in a row after the fix.", "One failing test, in the billing API: the currency rounding. A worker is on it."],
  ],
  [/\b(release|ship|version)\b/i, ["The release is cut: 2.4.0, with the invoices table and the login fix. Notes are drafted.", "Nothing blocking the release. I'll ping you when it's out."]],
  [
    /\b(reconnect|offline|pause)\b/i,
    ["The reconnect now waits for the handshake before it sends what was queued, so nothing is lost across a pause.", "It retries with a backoff up to 30 s, and keeps your messages until it's back."],
  ],
];
const NERD_GENERAL = [
  "Sure, I'll keep an eye on it and tell you if anything changes.",
  "Done. Anything else?",
  "Good question. Short answer: yes, and it's already in progress.",
  "Noted. I'll check back on it this afternoon.",
  "I looked: all fine for now.",
];
const NERD_ACKS = ["On it.", "Looking now.", "Checking.", "One sec.", "Sure."];
export const nerdReply = (prompt: string, turn: number) => {
  const picks = NERD_REPLIES.find(([re]) => re.test(prompt))?.[1] ?? NERD_GENERAL;
  return picks[turn % picks.length];
};
export const nerdAck = (turn: number) => NERD_ACKS[turn % NERD_ACKS.length];

/** A new session's mode (docs/modes.md) from its body: `mode`, or the older `kind: "coordinator"` for a nerd; code by default. */
const modeOf = (body: Record<string, unknown>): "code" | "nerd" | undefined =>
  body.mode === undefined || body.mode === null ? (body.kind === "coordinator" ? "nerd" : "code") : body.mode === "code" || body.mode === "nerd" ? body.mode : undefined;

const SNAPSHOT_STEPS = [
  ["prepare", "Cleaning up earlier builds"],
  ["create", "Creating a build sandbox"],
  ["start", "Waiting for the sandbox to start"],
  ["upload", "Uploading the bridge and installer"],
  ["install", "Installing tools (about a minute)"],
  ["save", "Saving the snapshot"],
  ["finish", "Finishing up"],
] as const;

export interface MockOptions {
  /** Answers requests whose path matches `path` `ms` late, to see the UI's loading states (MOCK_SLOW='/events$:4000'). */
  slow?: { path: RegExp; ms: number };
  /** A Dorks Teams org's Settings › Boat: Sign in with Boat (OAuth) offered and not yet connected. */
  boatOAuth?: boolean;
  port?: number;
  host?: string;
  /** Owner bearer token. */
  token?: string;
  /** Start with Boat, a snapshot, GitHub and agents already configured (skips onboarding). */
  configured?: boolean;
  /** Start with two built builds (web and api), for the sidebar's build groups (MOCK_BUILDS=1). */
  builds?: boolean;
  /** Milliseconds between the fake agent's steps. */
  tick?: number;
  /** Who `GET /api/me` says the caller is (docs/cloud.md); the local owner by default. Another place's server answers as a teammate. */
  me?: Partial<Me>;
  /** Start signed in to the fake Dorks Cloud (mock-cloud.ts). */
  cloudSignedIn?: boolean;
  /** Production-like testing's usage this month on a Teams org's server (mock-cloud.ts). */
  verificationUsage?: MockVerificationUsage;
  /** Chats to start with, each running the fake agent's first turn (another place's server, mock-cloud.ts). */
  seed?: MockCloudPlace["seed"];
  /** A team the Worker runs, live from real s2 (mock-cloud.ts). */
  orgRuntime?: MockOrgRuntime;
  /** Offer Pi dorks (the Worker's PI_BRAIN): Settings.piAvailable, and POST /dorks takes provider "pi". */
  pi?: boolean;
  /**
   * Dictation (docs/dictation.md), on the scripted provider. true or "key": the reader's own key is saved. "plan": included with the
   * workspace's plan. "browser": not set up on the real provider, so the web app falls back to the browser's own speech
   * recognition. Otherwise not set up: the mic opens its Connect dialog, which takes any key.
   */
  dictation?: boolean | "key" | "plan" | "browser";
}

type EventBody = Record<string, unknown> & { type: string };

interface MockDork extends Dork {
  events: ClientEvent[];
  deleting?: boolean;
  /** The agent said it waits on the owner (`status_set`); the next user message clears it. */
  statusNeedsYou?: boolean;
}

export interface MockServer {
  url: string;
  token: string;
  close(): Promise<void>;
  /** Test hooks. */
  dorks: Map<string, MockDork>;
  settings: Settings;
  secrets: Map<string, string>;
  append(dorkId: string, body: EventBody): ClientEvent;
  /** Rewrites an event's fields in place (same seq), like a growing assistant message. */
  rewrite(dorkId: string, seq: number, patch: Record<string, unknown>): void;
  broadcast(message: Record<string, unknown>): void;
  /** The scripted "Prepare Boat" build. */
  snapshot: {
    status(): SnapshotStatus;
    /** The next build fails at its install step with this message (the previous snapshot stays in use). */
    failNextBuild(message: string): void;
    /** Pretend this app now carries a newer bridge: a built snapshot becomes stale. */
    newBridge(): void;
  };
  /** Number of open /api/live streams. */
  liveClients(): number;
  /** Drops every open /api/live stream (clients should reconnect and refetch). */
  dropLive(): void;
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const STATUS: Record<string, number> = {
  last_dork: 409,
  invalid: 400,
  forbidden: 401,
  not_found: 404,
  conflict: 409,
  archived: 409,
  deleting: 409,
  limit: 429,
  not_configured: 412,
  onboarding_incomplete: 412,
};
const fail = (res: ServerResponse, code: string, message: string) => json(res, STATUS[code] ?? 500, { error: { code, message } });

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

/** One request, after auth and body parsing. */
interface Ctx {
  url: URL;
  method: string;
  body: Record<string, unknown>;
  res: ServerResponse;
}

/**
 * Like apps/server's `attentionOf`, read from the session's events: a secure input, a request for the owner's computer or a merge not
 * answered yet, else the agent's own word (`status_set`). A failed ship is left to the agent.
 */
const attentionOf = (d: MockDork): Attention | undefined => {
  const open = new Map<string, Attention>();
  for (const e of d.events) {
    if (e.type === "input_request") open.set(e.requestId, { kind: "input", text: e.title });
    else if (e.type === "local_request") open.set(e.requestId, { kind: "computer", text: e.reason });
    else if (e.type === "merge_request") open.set(e.requestId, { kind: "merge", text: `Merge #${e.number}: ${e.title}` });
    else if (e.type === "local_decision" || e.type === "input_response" || e.type === "merge_decision") open.delete(e.requestId);
  }
  const first = [...open.values()][0];
  return first ?? (d.statusNeedsYou ? { kind: "agent", text: d.statusNote ?? "Needs you" } : undefined);
};

const view = (d: MockDork): Dork => {
  const { events: _events, deleting: _deleting, statusNeedsYou: _needsYou, ...row } = d;
  const attention = attentionOf(d);
  // The agent's last words, as the cloud's bridge reports them (its `preview` frame), for the sidebar's second line. A reply that
  // says nothing (`(pass)`) is not words: the line keeps what it said before.
  const last = d.events.findLast((e) => e.type === "assistant_message" && !SILENT_REPLY.test(e.text));
  const preview = row.preview ?? (last?.type === "assistant_message" ? last.text.slice(0, 280) : undefined);
  const out = preview ? { ...row, preview } : row;
  return attention ? { ...out, needsAttention: true, attention } : out;
};

/** What the composer's `/` menu offers: the CLI's `initialize` commands, skills marked by where they come from. */
const MOCK_COMMANDS = [
  { name: "code-review", description: "Review the changes since a fixed point along two axes: Standards and Spec. (user)" },
  { name: "frontend-design", description: "Create distinctive, production-grade frontend interfaces with high design quality. (user)" },
  { name: "pdf", description: "Read, fill and merge PDF files. (user)" },
  { name: "tdd", description: "Test-driven development: red, green, refactor. (user)" },
  { name: "release-notes", description: "Draft release notes from the pull requests merged since a tag. (project)", argumentHint: "[since tag]" },
  { name: "compact", description: "Free up context by summarizing the conversation so far", argumentHint: "<optional custom summarization instructions>" },
  { name: "context", description: "Show current context usage" },
  { name: "init", description: "Initialize a new CLAUDE.md file with codebase documentation" },
  { name: "security-review", description: "Complete a security review of the pending changes on the current branch" },
];
/** What the composer's `@` menu searches: the repository's files as the bridge would list them. */
const MOCK_FILES = [
  "AGENTS.md",
  "README.md",
  "package.json",
  "apps/web/src/main.tsx",
  "apps/web/src/components/ChatComposer.tsx",
  "apps/web/src/components/SessionChat.tsx",
  "apps/web/src/components/EmptyState.tsx",
  "apps/web/src/lib/draft.ts",
  "apps/server/src/main.ts",
  "apps/server/src/services/files.ts",
  "packages/shared/src/mentions.ts",
  "packages/ui/src/components/ui/command.tsx",
  "docs/architecture.md",
  "docs/development.md",
];
/** The Files tab's text for a mock file: something plausible per extension. */
function mockText(path: string): string {
  if (path.endsWith(".md")) return `# ${path.split("/").pop()!.replace(/\.md$/, "")}\n\nNotes for the mock repository.\n\n- One\n- Two\n`;
  if (path.endsWith(".json")) return `{\n  "name": "demo",\n  "private": true,\n  "scripts": {\n    "dev": "vite"\n  }\n}\n`;
  return `// ${path}\nimport { useState } from "react";\n\nexport function Example() {\n  const [count, setCount] = useState(0);\n  return <button onClick={() => setCount(count + 1)}>{count}</button>;\n}\n`;
}
const mockSha = (s: string) => createHash("sha256").update(s).digest("hex");

const MOCK_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
/** What a Claude agent reports from the CLI's `initialize` answer. */
const MOCK_MODELS = [
  { model: "default", name: "Default (recommended)", description: "Opus 5.6 · Best for everyday, complex tasks", resolved: "claude-opus-5-6", efforts: [...MOCK_EFFORTS], fast: true },
  { model: "opus", name: "Opus 5.6", description: "Best for everyday, complex tasks", resolved: "claude-opus-5-6", efforts: [...MOCK_EFFORTS], fast: true },
  { model: "fable", name: "Fable 5.2", description: "Most capable for your hardest tasks", resolved: "claude-fable-5-2", efforts: [...MOCK_EFFORTS], fast: true },
  { model: "sonnet", name: "Sonnet 5.6", description: "Efficient for routine tasks", resolved: "claude-sonnet-5-6", efforts: [...MOCK_EFFORTS] },
  { model: "haiku", name: "Haiku 5.5", description: "Fastest for quick answers", resolved: "claude-haiku-5-5", efforts: [...MOCK_EFFORTS] },
  { model: "claude-opus-4-8", name: "Opus 4.8", description: "Best for everyday, complex tasks", resolved: "claude-opus-4-8", efforts: [...MOCK_EFFORTS], fast: true },
  { model: "claude-sonnet-4-6", name: "Sonnet 4.6", description: "Efficient for routine tasks", resolved: "claude-sonnet-4-6", efforts: [...MOCK_EFFORTS] },
];

/** The two built builds MOCK_BUILDS=1 starts with (web and api), for the sidebar's build groups. */
function seedBuilds(builds: Map<string, BuildView>, on?: boolean) {
  if (!on) return;
  const now = Date.now();
  for (const [id, name, repos] of [
    ["build-web", "web", ["acme/web", "acme/docs"]],
    ["build-api", "api", ["acme/api"]],
  ] as const) {
    // The api build is on Small so a worker on it can be seen growing (seedGrowingWorkers).
    builds.set(id, {
      id,
      name,
      machineType: id === "build-api" ? "small" : "default",
      growOnDemand: true,
      maxMachineType: null,
      setupScript: "corepack enable",
      repos: repos.map((repo) => ({ repo, setupScript: "pnpm install --frozen-lockfile" })),
      services: [],
      previewEnv: null,
      vars: [],
      rev: 1,
      specHash: `mock-${id}`,
      approved: true,
      image: { name: `mock-image-${id}`, at: now - 86_400_000, stale: false, staleReason: null },
      lastRun: null,
      activeRun: null,
      drafts: [],
      dorkCount: 0,
      isDefault: id === "build-web",
      createdAt: now - 86_400_000,
      updatedAt: now,
    });
  }
}

export async function startMockServer(opts: MockOptions = {}): Promise<MockServer> {
  const token = opts.token ?? "mock-owner-token";
  const tick = opts.tick ?? 150;
  /** How long a sleeping dork takes to wake for a message: its echo waits this long after the server took it. */
  const WAKE_MS = Math.max(tick * 20, 3000);
  const dorks = new Map<string, MockDork>();
  /** A worker the owner starts in one of their dorks (the Worker's POST /dorks `parentId`): any session but a dork, under a live dork. */
  function workerParent(parentId: unknown, mode: string): { parent?: MockDork; error?: string } {
    if (parentId === undefined) return {};
    if (mode === "nerd") return { error: "parentId names a dork that a worker starts under" };
    const parent = typeof parentId === "string" ? dorks.get(parentId) : undefined;
    if (!parent || parent.mode !== "nerd" || parent.parentId || parent.archived || parent.deleting) return { error: "parentId must be one of your live dorks" };
    return { parent };
  }
  /** Each session's pull requests, oldest first; the last is its headline (`prUrl`). */
  const prs = new Map<string, PullRequestView[]>();
  /** The GitHub stack (`gh stack`) each stacked PR is in, by session and url: the stack's number. */
  const stacks = new Map<string, number>();
  const stackKey = (dorkId: string, url: string) => `${dorkId} ${url}`;
  /** A PR's stack, bottom first: the session's PRs GitHub lists in it. */
  const stackMembers = (dorkId: string, url: string) => {
    const n = stacks.get(stackKey(dorkId, url));
    return n === undefined ? [] : (prs.get(dorkId) ?? []).filter((p) => stacks.get(stackKey(dorkId, p.url)) === n);
  };
  /** PRs of a stack that someone else opened, which the session does not follow ("teammate" in the stacking prompt), by stack number. */
  const foreign = new Map<number, NonNullable<PullRequestView["stack"]>["prs"]>();
  /** A PR as GitHub reads it: with its stack's PRs when it is in one. */
  const withStack = (dorkId: string, pr: PullRequestView): PullRequestView => {
    const members = stackMembers(dorkId, pr.url);
    if (!members.length) return pr;
    const n = stacks.get(stackKey(dorkId, pr.url))!;
    // As the Worker reads it: every PR of the stack with whether it can merge and its checks, so the merge button knows the whole stack.
    const prsOf = members.map(({ number, url, title, state, draft, headRef, baseRef, mergeable, mergeableState, checks }) => ({
      number,
      url,
      title,
      state,
      draft,
      headRef,
      baseRef,
      ...(state === "open" ? { mergeable, mergeableState, checks: { failed: checks.failed, pending: checks.pending, failing: checks.failing } } : {}),
    }));
    return { ...pr, stack: { number: n, prs: [...prsOf, ...(foreign.get(n) ?? [])] } };
  };
  /** PRs whose next merge loses a race: their base moved since the panel read them, so GitHub refuses and the bottom PR conflicts ("race" in the prompt). */
  const racy = new Set<string>();
  /** The session's PR by `url` (a query param or body field), else its latest. */
  const prOf = (dorkId: string, url: unknown) => {
    const list = prs.get(dorkId) ?? [];
    return typeof url === "string" && url ? list.find((p) => p.url === url) : list.at(-1);
  };
  /** The latest ship of each merged PR, by session and PR url, while it is followed. */
  const watched = new Map<string, ShipView>();
  /** Like apps/server: every PR of the session on the dork (`prs`), a followed ship's stages with it. */
  const syncPrs = (dorkId: string) => {
    const d = dorks.get(dorkId);
    if (!d) return;
    d.prs = (prs.get(dorkId) ?? []).map((p) => {
      const ship = watched.get(`${dorkId} ${p.url}`);
      return {
        repo: p.repo,
        number: p.number,
        url: p.url,
        title: p.title,
        state: p.state,
        ...(p.state === "open" && p.mergeableState === "dirty" ? { conflict: true as const } : {}),
        ...(ship ? { ship: { status: ship.status, stages: ship.stages.map(({ name, state, url }) => ({ name, state, url })) } } : {}),
      };
    });
  };
  const secrets = new Map<string, string>();
  const now = Date.now();
  const mcpServers = new Map<string, McpServerView>([
    [
      "sentry",
      {
        name: "sentry",
        transport: "http",
        url: "https://mcp.sentry.dev/mcp",
        command: null,
        args: [],
        headerNames: ["Authorization"],
        envNames: [],
        oauth: null,
        createdAt: now - 86_400_000 * 6,
      },
    ],
    [
      "linear",
      {
        name: "linear",
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        command: null,
        args: [],
        headerNames: ["Authorization"],
        envNames: [],
        oauth: null,
        createdAt: now - 86_400_000 * 5,
      },
    ],
    [
      "cloudflare",
      {
        name: "cloudflare",
        transport: "http",
        url: "https://mcp.cloudflare.com/mcp",
        command: null,
        args: [],
        headerNames: ["Authorization"],
        envNames: [],
        oauth: null,
        createdAt: now - 86_400_000 * 4,
      },
    ],
    [
      "context7",
      {
        name: "context7",
        transport: "http",
        url: "https://mcp.context7.com/mcp",
        command: null,
        args: [],
        headerNames: ["CONTEXT7_API_KEY"],
        envNames: [],
        oauth: null,
        createdAt: now - 86_400_000 * 3,
      },
    ],
    [
      "postgres",
      {
        name: "postgres",
        transport: "stdio",
        url: null,
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-postgres"],
        headerNames: [],
        envNames: ["DATABASE_URL"],
        oauth: null,
        createdAt: now - 86_400_000 * 2,
      },
    ],
  ]);
  const skills = new Map<string, SkillView>([
    [
      "frontend-design",
      {
        name: "frontend-design",
        description: "Create distinctive, production-grade web interfaces with high design quality",
        source: { repo: "anthropics/skills", ref: null, path: "skills/frontend-design" },
        sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e",
        url: "https://github.com/anthropics/skills/tree/a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e/skills/frontend-design",
        fileCount: 4,
        bytes: 12_480,
        installedAt: now - 86_400_000 * 5,
        updatedAt: now - 86_400_000 * 2,
      },
    ],
    [
      "pdf",
      {
        name: "pdf",
        description: "Extract text, fill forms, merge and generate structured PDF documents",
        source: { repo: "anthropics/skills", ref: null, path: "skills/pdf" },
        sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e",
        url: "https://github.com/anthropics/skills/tree/a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e/skills/pdf",
        fileCount: 3,
        bytes: 8_192,
        installedAt: now - 86_400_000 * 4,
        updatedAt: now - 86_400_000 * 1,
      },
    ],
    [
      "webapp-testing",
      {
        name: "webapp-testing",
        description: "Verify running web applications with Playwright scripts and visual checks",
        source: { repo: "anthropics/skills", ref: null, path: "skills/webapp-testing" },
        sha: "a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e",
        url: "https://github.com/anthropics/skills/tree/a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e/skills/webapp-testing",
        fileCount: 5,
        bytes: 15_360,
        installedAt: now - 86_400_000 * 3,
        updatedAt: now - 3_600_000 * 6,
      },
    ],
    [
      "vercel-react-best-practices",
      {
        name: "vercel-react-best-practices",
        description: "React and Next.js performance, data fetching and rendering patterns",
        source: { repo: "vercel-labs/agent-skills", ref: null, path: "skills/vercel-react-best-practices" },
        sha: "9f8e7d6c5b4a3928171605f4e3d2c1b0a9f8e7d6",
        url: "https://github.com/vercel-labs/agent-skills/tree/9f8e7d6c5b4a3928171605f4e3d2c1b0a9f8e7d6/skills/vercel-react-best-practices",
        fileCount: 6,
        bytes: 18_432,
        installedAt: now - 86_400_000 * 2,
        updatedAt: now - 3_600_000 * 2,
      },
    ],
  ]);
  /** A loose stand-in for services/skills.ts: `owner/repo` from the pasted text, and a few made-up skills in it. */
  const mockResolve = (source: string) => {
    const m = /([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:[/@#\s]|$)/.exec(source.replace(/https?:\/\/github\.com\//, ""));
    if (!m) return null;
    const repo = `${m[1]}/${m[2]}`;
    const byRepo: Record<string, string[]> = {
      "anthropics/skills": ["frontend-design", "canvas-design", "pdf", "docx", "xlsx", "pptx", "webapp-testing", "mcp-builder", "skill-creator"],
      "vercel-labs/agent-skills": ["vercel-react-best-practices", "web-design-guidelines"],
      "supabase/agent-skills": ["supabase-postgres-best-practices"],
    };
    const names = byRepo[repo] ?? (m[2] === "skills" || m[2]!.endsWith("-skills") ? ["frontend-design", "pdf", "webapp-testing", "skill-creator"] : [m[2]!.toLowerCase().replace(/[^a-z0-9]+/g, "-")]);
    const found: SkillCandidate[] = names.map((name) => ({
      name,
      description: `Skill ${name} from ${repo}.`,
      path: names.length > 1 ? `skills/${name}` : "",
      fileCount: 3,
      bytes: 4096,
      installed: skills.has(name),
    }));
    const requested = names.filter((n) => source.includes(n) && n !== m[2]);
    return { repo, ref: null, sha: "0123456789abcdef0123456789abcdef01234567", skills: found, requested: requested.length || names.length > 1 ? requested : names };
  };
  let localAccessEnabled = true;
  const phone: PhoneStatus = { cloudUrl: "https://dorks-cloud.example", paired: false, macId: null, name: null, link: "off", pairing: null };
  /** Local access (docs/local-access.md): the sessions the owner allowed, and requests waiting for an answer (requestId -> its answer). */
  const localAllowed = new Map<string, number>();
  const inputWaiting = new Map<string, { dorkId: string; names: string[]; answer: (names: string[] | null) => void }>();
  const localWaiting = new Map<string, { dorkId: string; answer: (allowed: "session" | "always" | null) => void }>();
  /** Merge cards not merged yet, by request id: their chat, the PR when it is the session's own, and whether the owner said Not now. */
  const mergeWaiting = new Map<string, { dorkId: string; url?: string; declined?: boolean }>();
  /** The vault (docs/vault.md): items as the API shows them (no values: the mock keeps none) and agents' requests waiting for Allow / Deny. */
  const vaultItems = new Map<string, VaultItemView>();
  /** The member's model roster (docs/roster.md): null is the default built from what is connected (Claude Code and Codex here). */
  let roster: Roster | null = null;
  /** The member's own settings (apps/cloud member-settings-api.ts): when their dorks mark finished workers done, a day by default. */
  const memberSettings = { autoResolveHours: 24 };
  /** What the member can run, from the mock's connections (configured: Claude Code and Codex). */
  const rosterConnected = (): RosterConnections => ({ claude: !!settings.claudeToken, codex: !!settings.codexAccount, antigravity: !!settings.antigravityReady });
  /** The roster's pick as a start's fields (an Antigravity slug carries its effort), as the Worker's startChoice; nothing when none is available. */
  const rosterChoice = (ask: { role?: RosterRole; message?: string }) => {
    const pick = pickModel(roster ?? defaultRoster(rosterConnected()), rosterConnected(), ask);
    if (!pick) return undefined;
    const agy = pick.runtime === "antigravity";
    return {
      provider: pick.runtime,
      model: agy ? `${pick.model}-${pick.effort}` : pick.model,
      effort: agy ? undefined : pick.effort,
      rosterRole: pick.role,
      ...(pick.prefers ? { rosterPrefers: pick.prefers } : {}),
    };
  };
  /** A start's roster fields as a dork stores them: the kind of task it was picked for, and the provider its guide preferred. */
  const rosterFields = (body: Record<string, unknown>) => ({
    ...(str(body.rosterRole) ? { rosterRole: str(body.rosterRole) } : {}),
    ...(str(body.rosterPrefers) ? { rosterPrefers: str(body.rosterPrefers) } : {}),
  });
  /** Neither an agent nor a model named, and not on the owner's computer: the start takes the roster's pick (a dork its orchestration pick). */
  const withRosterChoice = (body: Record<string, unknown>, mode: string, message: string) =>
    body.provider === undefined && !body.model && body.location !== "local" ? { ...body, ...rosterChoice(mode === "nerd" ? { role: "orchestrator" } : { message }) } : body;
  /** A Codex session's named model and effort, as the Worker stores them. */
  const codexChoice = (body: Record<string, unknown>) => {
    const model = str(body.model);
    if (!model) return {};
    const effort = str(body.effort) ?? "high";
    return { model, effort, codexModel: { model, effort } };
  };
  const vaultWaiting = new Map<string, { dorkId: string; items: VaultItemView[]; answer: (refs: string[] | null) => void }>();
  const addVaultItem = (scope: VaultScope, kind: VaultKind, title: string, extra: { url?: string | null; fields?: VaultField[]; lastUsedAt?: number | null } = {}) => {
    const taken = new Set([...vaultItems.values()].filter((i) => i.scope === scope).map((i) => i.name));
    const name = freeVaultName(vaultNameFrom(title), taken);
    const fields = extra.fields ?? VAULT_TEMPLATES[kind];
    const item: VaultItemView = {
      id: `vault-${randomUUID().slice(0, 8)}`,
      name,
      title,
      kind,
      scope,
      url: extra.url ?? null,
      fields,
      refs: vaultRefs({ name, kind, fields }),
      createdBy: "mock-owner",
      updatedAt: Date.now(),
      lastUsedAt: extra.lastUsedAt ?? null,
      canEdit: true,
    };
    vaultItems.set(item.id, item);
    return item;
  };
  addVaultItem("personal", "login", "Stripe dashboard", { url: "https://dashboard.stripe.com/login", lastUsedAt: Date.now() - 2 * 3600_000 });
  addVaultItem("personal", "card", "Personal Amex");
  addVaultItem("shared", "secret", "OpenAI API key", { lastUsedAt: Date.now() - 26 * 3600_000 });
  addVaultItem("shared", "login", "Vercel team", { url: "https://vercel.com/login" });
  addVaultItem("shared", "card", "Company Visa");
  addVaultItem("shared", "note", "Staging recovery codes");
  const live = new Set<ServerResponse>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  /** Connect flows by id (docs/connect.md): where each is, as the Mac would say it. */
  const connects = new Map<string, { id: string; provider: "namespace" | "runcloud"; status: "waiting" | "done"; step: string }>();
  const settings: Settings = {
    claudeToken: !!opts.configured,
    antigravityToken: false,
    antigravityAvailable: true,
    devinAvailable: true,
    devinReady: false,
    antigravityReady: false,
    // What `agy models` lists for a Google AI plan (apps/server's refreshAntigravityModels), shown once signed in.
    antigravityModels: [],
    codexModels: [],
    antigravitySignIn: { state: "signed_out" },
    // Configured: Codex signed in with ChatGPT, like apps/server after Sign in with ChatGPT.
    codexAccount: opts.configured ? { email: "me@example.com", plan: "plus" } : null,
    codexSignIn: opts.configured ? null : { state: "signed_out" },
    boatKey: !!opts.configured,
    github: opts.configured ? { configured: true, login: "octocat" } : { configured: false },
    boatSignIn: opts.configured ? null : { state: "signed_out" },
    boatOAuth: opts.boatOAuth ? { available: true, connected: false, keySaved: false } : null,
    boatOrg: null,
    baseSnapshotId: opts.configured ? "dorks-base-20260101" : null,
    sleepMinutes: 10,
    commentPolicy: { mode: "all" },
    claudeCodeMode: true,
    localAlwaysAllow: false,
    // The mock stands in for the owner's own server: local sessions are offered (docs/local-dorks.md).
    local: { available: true },
    // Mac workers and simulators (docs/mac-workers.md): configured, the team's own Namespace account is connected, Run Cloud is not.
    ...runtimeKeys(!!opts.configured, false),
    claudeModels: MOCK_MODELS,
    ...(opts.pi ? { piAvailable: true } : {}),
    // Dictation (docs/dictation.md) on the scripted provider: no key, no microphone and no network (apps/web lib/dictation/mock.ts).
    dictation: mockDictation(opts.dictation),
  };

  // A teammate on a Dorks Teams org's server (mock-cloud.ts): the team's subscriptions, theirs, and which one their sessions use.
  if (opts.me?.kind === "member" && opts.me.plan === "teams")
    settings.accounts = {
      team: { codexAccount: { email: "team@example.com", plan: "team" }, codexSignIn: null },
      own: { claudeToken: false, codexAccount: null, codexSignIn: { state: "signed_out" }, antigravityToken: false, antigravitySignIn: { state: "signed_out" }, devinReady: false },
      use: { codex: "shared" },
    };
  /** The agent fields a team member's sessions use, from `accounts` (dorks-cloud src/runtime/settings.ts teamAgents). */
  const syncAccounts = () => {
    const a = settings.accounts;
    if (!a) return;
    const codex = a.use.codex === "personal" ? a.own : a.team;
    Object.assign(settings, {
      claudeToken: a.own.claudeToken,
      codexAccount: codex.codexAccount,
      codexSignIn: codex.codexSignIn,
      devinReady: a.own.devinReady,
      antigravityToken: a.own.antigravityToken,
      antigravityReady: a.own.antigravityToken,
      antigravitySignIn: a.own.antigravitySignIn,
    });
  };
  syncAccounts();

  const broadcast = (m: Record<string, unknown>) => {
    for (const r of live) r.write(`data: ${JSON.stringify(m)}\n\n`);
  };

  // The scripted "Prepare Boat" build: the same states, steps and messages as apps/server (docs/architecture.md, "Base snapshot").
  let bundle = 1;
  let failBuild: string | null = null;
  const snap: SnapshotStatus = {
    state: opts.configured ? "ready" : "none",
    snapshot: opts.configured ? "dorks-base-20260101" : null,
    managed: !!opts.configured,
    stale: false,
    step: null,
    stepIndex: -1,
    stepCount: SNAPSHOT_STEPS.length,
    message: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    builtBundleId: opts.configured ? "mock-bundle-1" : null,
    currentBundleId: "mock-bundle-1",
    canBuild: true,
    cannotBuildReason: null,
  };
  const snapView = (): SnapshotStatus => {
    snap.canBuild = settings.boatKey;
    snap.cannotBuildReason = settings.boatKey ? null : "Add your Boat API key first.";
    snap.managed = !!snap.snapshot && settings.baseSnapshotId === snap.snapshot;
    snap.stale = snap.managed && snap.builtBundleId !== snap.currentBundleId;
    return { ...snap };
  };
  const later = (ms: number, fn: () => void) => {
    const t = setTimeout(() => {
      timers.delete(t);
      fn();
    }, ms);
    timers.add(t);
  };

  /**
   * After a merge, a pretend ship (docs/shipping.md): CI and a deploy workflow with a migration step on the merge commit, a Cloudflare
   * Pages check, then a production deployment, each step a few seconds apart, ending shipped.
   */
  const simulateShip = (dorkId: string, pr: { url: string; number: number; title?: string; baseRef?: string; repo?: string }) => {
    const repo = pr.repo ?? pr.url.replace("https://github.com/", "").split("/pull/")[0];
    const start = Date.now();
    // Each merge its own commit and runs; two merges in a row show as two cards, each where it merged.
    const sha = `${(0x9f3c2a1 + pr.number).toString(16)}7e0b5d4c8a6f1e2d3c4b5a6978899aabb`;
    const ship: ShipView = { id: start + pr.number, repo, number: pr.number, url: pr.url, title: pr.title, baseRef: pr.baseRef ?? "main", sha, status: "watching", stages: [], startedAt: start };
    const run = (n: number) => `https://github.com/${repo}/actions/runs/${pr.number * 10 + n}`;
    const stage = (s: ShipStage) => s;
    // A PR whose title says "fail" fails its deploy, to see the failed card.
    const fails = /fail/i.test(pr.title ?? "");
    const steps: ((t: number) => void)[] = [
      (t) => {
        ship.stages = [
          stage({ id: "run:1", kind: "workflow", name: "Checks", state: "running", detail: "Lint, types and unit tests", url: run(1), startedAt: t }),
          stage({ id: "check:Cloudflare Pages", kind: "check", name: "Cloudflare Pages", state: "running", url: "https://dash.cloudflare.com", startedAt: t }),
        ];
      },
      (t) => {
        Object.assign(ship.stages[0], { state: "passed", endedAt: t, detail: undefined });
        ship.stages.splice(
          1,
          0,
          stage({ id: "run:2", kind: "workflow", name: "Cloud: deploy", state: "running", detail: "Migrate and deploy", url: run(2), startedAt: t }),
          stage({ id: "mig:2:1:3", kind: "migration", name: "Run database migrations", state: "running", url: run(2), startedAt: t }),
        );
      },
      (t) => {
        Object.assign(ship.stages[2], { state: "passed", endedAt: t });
        Object.assign(ship.stages[3], { state: "passed", endedAt: t });
        ship.stages.push(stage({ id: "dep:production", kind: "deployment", name: "Deploy to production", state: "running", url: `https://github.com/${repo}/deployments/production`, startedAt: t }));
      },
      (t) => {
        Object.assign(ship.stages[1], { state: "passed", endedAt: t, detail: undefined });
        Object.assign(ship.stages[4], fails ? { state: "failed", endedAt: t } : { state: "passed", endedAt: t, environmentUrl: "https://demo.pages.dev" });
        if (fails) ship.status = "failed";
        // The agent is told the merge is live and checks it there (docs/shipping.md, "The agent").
        else
          ship.stages.push({ id: "verify", kind: "verify", name: "Verify on production", state: "pending", url: "https://demo.pages.dev", detail: "The agent is checking the change", startedAt: t });
      },
      (t) => {
        if (fails) return;
        // With the agent's screenshot of the live page (ship_verify): the newest image shared with this server, else a drawn stand-in.
        Object.assign(ship.stages[5], { state: "passed", endedAt: t, detail: "Opened /settings on the live site; the new toggle saves and survives a reload.", image: liveShot() });
        Object.assign(ship, { status: "shipped", endedAt: t });
      },
    ];
    append(dorkId, { type: "ship", ship: structuredClone(ship) });
    watched.set(`${dorkId} ${pr.url}`, ship);
    steps.forEach((step, i) =>
      later(2500 * (i + 1), () => {
        if (!dorks.has(dorkId)) return;
        step(Date.now());
        append(dorkId, { type: "ship", ship: structuredClone(ship) });
        if (ship.endedAt !== undefined || ship.status === "failed") watched.delete(`${dorkId} ${pr.url}`);
        syncPrs(dorkId);
        broadcast({ t: "dork", dorkId });
        broadcast({ t: "dorks" });
      }),
    );
  };

  const append = (dorkId: string, body: EventBody): ClientEvent => {
    const d = dorks.get(dorkId);
    if (!d) throw new Error(`no dork ${dorkId}`);
    const e = { ...body, seq: d.events.length + 1, dorkId, ts: Date.now() } as unknown as ClientEvent;
    d.events.push(e);
    d.lastActivityAt = e.ts;
    // Like apps/server's statusObserve: a message answers what the agent waited on, a turn end retires a note about what it was doing.
    if (e.type === "user_message" || (e.type === "turn_complete" && !d.statusNeedsYou)) {
      delete d.statusNote;
      delete d.statusNeedsYou;
    }
    if (e.type === "status") {
      const state = (body as unknown as { state: Dork["state"] }).state;
      if (state === "idle" && d.state === "working") d.unread = true; // like apps/server: a finished turn is unread until markRead
      d.state = state;
      broadcast({ t: "dork", dorkId });
      broadcast({ t: "dorks" });
    }
    broadcast({ t: "events", dorkId, seq: e.seq });
    return e;
  };
  const rewrite = (dorkId: string, seq: number, patch: Record<string, unknown>) => {
    const d = dorks.get(dorkId);
    const e = d?.events[seq - 1];
    if (!d || !e) return;
    Object.assign(e, patch);
    broadcast({ t: "events", dorkId, seq });
  };

  /**
   * The fake agent's `local_run` (docs/local-access.md): asks the owner unless this session (or every session) is allowed, then
   * "runs" and reports a canned output. `then` continues the turn once it settled. `computer`: a `local_computer` call instead, its
   * `command` the Cua Driver tool and arguments.
   */
  const askLocal = (dorkId: string, command: string, reason: string, output: string, then: () => void, computer = false) => {
    const requestId = `local-${randomUUID().slice(0, 8)}`;
    const toolId = `tool-${requestId}`;
    // The real agent calls the dorks MCP tool around the request: its tool_use comes first, its tool_result once the request settled.
    append(dorkId, { type: "tool_use", toolId, name: computer ? "mcp__dorks__local_computer" : "mcp__dorks__local_run", summary: command, input: { command, reason } });
    append(dorkId, computer ? { type: "local_request", requestId, kind: "computer", command, reason } : { type: "local_request", requestId, kind: "run", command, cwd: "~/app", reason });
    const run = (via: "session" | "always" | "standing") => {
      append(dorkId, { type: "local_decision", requestId, decision: "allowed", via });
      later(tick, () => {
        append(dorkId, { type: "local_result", requestId, ok: true, exitCode: 0, preview: output });
        append(dorkId, { type: "tool_result", toolId, ok: true, preview: output });
        then();
      });
    };
    if (!localAccessEnabled) {
      append(dorkId, { type: "tool_result", toolId, ok: false, preview: "Access to the user's computer is off." });
      return then();
    }
    if (settings.localAlwaysAllow || localAllowed.has(dorkId)) return run("standing");
    localWaiting.set(requestId, {
      dorkId,
      answer: (allowed) => {
        localWaiting.delete(requestId);
        if (allowed) return run(allowed);
        append(dorkId, { type: "local_decision", requestId, decision: "denied" });
        append(dorkId, { type: "tool_result", toolId, ok: false, preview: "The user declined." });
        then();
      },
    });
  };

  /** The fake agent's `ask_user` (packages/shared/src/questions.ts): a question card, answered through POST messages' questionResponse. */
  const askQuestion = (dorkId: string) => {
    const toolId = randomUUID();
    const questions = [{ question: "Which filter should open first?", options: [{ label: "Active", description: "Only the chats still working" }, { label: "All" }] }];
    append(dorkId, { type: "tool_use", toolId, name: QUESTION_TOOL, summary: "", input: { questions } });
    append(dorkId, { type: "tool_result", toolId, ok: true, preview: `Question card posted (reference ${toolId}).` });
  };

  /** The fake agent's `pr_merge_request` (docs/autonomy.md, "Asking to merge"): a Merge / Not now card, answered by `decideMerge`. */
  /**
   * The fake dork's job_create for "remind me every morning" (docs/automations.md): a suggested routine, with its card in the chat
   * after the dork's reply, named from the ask. It runs only once the owner taps Add; Dismiss deletes it.
   */
  const askRoutine = (dorkId: string, prompt: string) => {
    const prCheck = /\b(prs?|pull requests?)\b/i.test(prompt);
    const toolId = `tool-routine-${randomUUID().slice(0, 8)}`;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const input = {
      name: prCheck ? "Morning PR check" : "Morning reminder",
      instructions: prCheck
        ? "Check the open pull requests and tell the owner which ones need them."
        : "Remind the owner of what is on for today: open pull requests waiting on them, and anything they asked to be reminded of.",
      triggers: [{ kind: "schedule" as const, every: "day" as const, day: 1, time: "08:00", timezone }],
    };
    append(dorkId, { type: "tool_use", toolId, name: "mcp__dorks__job_create", summary: input.name, input });
    const a = automations.suggest(dorkId, input);
    append(dorkId, { type: "routine_suggested", routineId: a.id, name: a.name, when: `every day at 08:00 (${timezone})`, instructions: a.instructions });
    append(dorkId, { type: "tool_result", toolId, ok: true, preview: "Suggested the routine: the user sees a card with Add and Dismiss." });
  };

  /**
   * "worst case": every block a thread can show, each with data that would push it wider than the thread if it did not cap at the
   * thread's width (styles.css, "The thread column"): long repo names and PR titles, 200-character words, URLs with no spaces, a
   * wide table, a long code line. The answer itself is `WORST_CASE_ANSWER`.
   */
  const worstCase = (dorkId: string) => {
    const repo = "handlemotion-enterprise-platform/an-extremely-long-repository-name-that-keeps-going";
    const url = `https://github.com/${repo}/pull/123456`;
    const ask = (name: string, input: Record<string, unknown>, preview = "") => {
      const toolId = `tool-worst-${randomUUID().slice(0, 8)}`;
      append(dorkId, { type: "tool_use", toolId, name, summary: [input.command, input.title, input.file_path].find((v) => typeof v === "string") ?? "", input });
      append(dorkId, { type: "tool_result", toolId, ok: true, preview });
    };
    ask("Bash", { command: `curl -fsSL ${WORST_URL} | jq '.items[] | select(.name | test("${WORST_WORD}"))'` }, WORST_WORD);
    ask("Edit", { file_path: `apps/web/src/components/${WORST_WORD}.tsx`, old_string: `const a = "${WORST_WORD}"\n`, new_string: `const a = "${WORST_URL}"\n` });
    ask(CARD_TOOL, {
      title: "Supercalifragilisticexpialidocious-and-then-some-more-letters-to-reach-eighty-ch",
      text: `Merge #123456 now? ${WORST_WORD.slice(0, 120)} ${WORST_URL.slice(0, 150)}`,
      actions: [
        { label: "MergeEverythingRightNowWithoutWaitingOk", reply: "Yes, merge it" },
        { label: "AnotherVeryLongButtonLabelThatHasNoSpace", reply: "Not now" },
        { label: "OpenTheFullPullRequestOnGitHubDotComNow", url },
      ],
    });
    ask(ARTIFACT_TOOL, { id: "worst-doc", title: WORST_WORD.slice(0, 120), kind: "doc", summary: WORST_WORD });
    const merge = (title: string) => {
      const requestId = `merge-${randomUUID().slice(0, 8)}`;
      append(dorkId, { type: "merge_request", requestId, repo, number: 123456, url, title, sha: "3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39", note: WORST_WORD });
      return requestId;
    };
    const failed = merge(WORST_WORD);
    append(dorkId, { type: "merge_decision", requestId: failed, status: "failed", reason: `GitHub said: ${WORST_WORD}` });
    const pending = merge(`Give every chat a controlled content width so nothing in the thread is wider than the thread itself: ${WORST_WORD}`);
    mergeWaiting.set(pending, { dorkId });
    const at = Date.now();
    append(dorkId, {
      type: "ship",
      ship: {
        id: at,
        repo,
        number: 123456,
        url,
        title: WORST_WORD,
        baseRef: "main",
        sha: "3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39",
        status: "failed",
        startedAt: at - 90_000,
        endedAt: at,
        stages: [
          { id: "run:1", kind: "workflow", name: WORST_WORD, state: "passed", detail: WORST_URL, url, startedAt: at - 90_000, endedAt: at - 30_000 },
          { id: "dep:production", kind: "deployment", name: "Deploy to production", state: "passed", url, environmentUrl: `https://${"a".repeat(60)}.pages.dev`, startedAt: at - 30_000, endedAt: at },
          { id: "verify", kind: "verify", name: "Verify on production", state: "failed", url, detail: `Opened ${WORST_URL} and it said ${WORST_WORD}`, startedAt: at - 20_000, endedAt: at },
        ],
      },
    });
    append(dorkId, { type: "local_request", requestId: `local-worst-${randomUUID().slice(0, 8)}`, kind: "run", command: `cat ${WORST_URL}`, cwd: `~/${WORST_WORD}`, reason: WORST_WORD });
    const questionId = randomUUID();
    append(dorkId, {
      type: "tool_use",
      toolId: questionId,
      name: QUESTION_TOOL,
      summary: "",
      input: { questions: [{ question: `Which one? ${WORST_WORD}`, options: [{ label: WORST_WORD.slice(0, 90), description: WORST_URL.slice(0, 240) }, { label: "Neither" }] }] },
    });
    append(dorkId, { type: "tool_result", toolId: questionId, ok: true, preview: `Question card posted (reference ${questionId}).` });
  };

  /** "Resolve conflicts" and "Fix checks" from the PR panel: the worker does it, and the session's open PRs merge cleanly and pass again. */
  function fixOpenPrs(dorkId: string, prompt: string) {
    const resolves = /resolve the conflicts/i.test(prompt);
    const fixes = /checks .*are failing/i.test(prompt);
    if (!resolves && !fixes) return;
    for (const p of prs.get(dorkId) ?? []) {
      if (p.state !== "open") continue;
      if (resolves && p.mergeableState === "dirty") Object.assign(p, { mergeable: true, mergeableState: p.checks.failed ? "unstable" : "clean", headSha: "b".repeat(40) });
      if (fixes && p.checks.failed)
        Object.assign(p, {
          mergeableState: p.mergeableState === "dirty" ? "dirty" : "clean",
          headSha: "c".repeat(40),
          checks: { ...p.checks, passed: p.checks.total, failed: 0, failing: [], runs: p.checks.runs.map((r) => ({ ...r, outcome: "pass" as const, summary: undefined })) },
        });
    }
    syncPrs(dorkId);
    broadcast({ t: "subscriptions", dorkId });
    broadcast({ t: "dork", dorkId });
  }

  /**
   * The merge state a new PR opens in, from words in the prompt: "conflict" (merge conflicts against its base), "failing" (a failing
   * check the repository does not require, so GitHub would still merge it), "computing" (GitHub has not computed its mergeability
   * yet, as right after a push; a moment later it has) and "race" (it reads as mergeable, and its merge fails with a conflict).
   */
  function shapeNewPr(dorkId: string, pr: PullRequestView, prompt: string) {
    if (/\bconflict/i.test(prompt)) Object.assign(pr, { mergeable: false, mergeableState: "dirty" });
    if (/\bfailing/i.test(prompt))
      Object.assign(pr, {
        mergeableState: pr.mergeableState === "dirty" ? "dirty" : "unstable",
        checks: { ...pr.checks, passed: 2, failed: 1, failing: ["e2e"], runs: pr.checks.runs.map((r) => (r.name === "e2e" ? { ...r, outcome: "fail" as const, summary: "2 tests failed" } : r)) },
      });
    if (/\bcomputing/i.test(prompt)) {
      const settled = { mergeable: pr.mergeable, mergeableState: pr.mergeableState };
      Object.assign(pr, { mergeable: null, mergeableState: "unknown" });
      later(tick * 60, () => {
        if (pr.state === "open") Object.assign(pr, settled);
        syncPrs(dorkId);
        broadcast({ t: "subscriptions", dorkId });
      });
    }
    if (/\brace\b/i.test(prompt)) racy.add(pr.url);
  }

  const askMerge = (dorkId: string) => {
    const requestId = `merge-${randomUUID().slice(0, 8)}`;
    const toolId = `tool-${requestId}`;
    const note = "Fixes the flaky login test. CI is green and I checked the login page against the dev server.";
    // The session's latest open PR when it has one, so the card reads its live state (a conflict holds Merge back); else a PR it does not follow.
    const own = (prs.get(dorkId) ?? []).findLast((p) => p.state === "open");
    const pr = own
      ? { repo: own.repo, number: own.number, url: own.url, title: own.title, sha: own.headSha }
      : { repo: "octocat/hello-world", number: 1, url: "https://github.com/octocat/hello-world/pull/1", title: "Fix the flaky login test", sha: "3f2a9c1e8b7d6a5f4e3d2c1b0a9f8e7d6c5b4a39" };
    const label = `${pr.repo}#${pr.number}`;
    append(dorkId, { type: "tool_use", toolId, name: "mcp__dorks__pr_merge_request", summary: label, input: { pr: label, note } });
    append(dorkId, { type: "merge_request", requestId, ...pr, note });
    append(dorkId, { type: "tool_result", toolId, ok: true, preview: `Asked the user to merge ${label}.` });
    // Asked after the scripted reply ended its turn, so this call is a turn of its own.
    append(dorkId, { type: "turn_complete", durationMs: tick, outcome: "done" });
    mergeWaiting.set(requestId, { dorkId, ...(own ? { url: own.url } : {}) });
  };

  /**
   * The fake agent's machine change (docs/builds.md): `machine_submit` of a draft that changes the build's services and Verification
   * and leaves its setup script alone, with the changes as apps/cloud's `draftChangesOf` records them. Approving it runs a short image
   * build whose steps reach the card.
   */
  const builds = new Map<string, BuildView>();
  const buildRuns = new Map<string, RunView[]>();
  seedBuilds(builds, opts.builds);
  const MACHINE_CHANGES: DraftChanges = {
    services: [
      { name: "release", what: "Added" },
      { name: "api", what: "Changed" },
    ],
    sections: [
      {
        title: "Services",
        lines: [
          { kind: " ", text: "web (port 3000, in octocat/hello-world, preview)" },
          { kind: " ", text: "  pnpm dev --host 0.0.0.0 --port 3000" },
          { kind: "-", text: "api (port 8787, in octocat/hello-world)" },
          { kind: "-", text: "  pnpm --filter api dev" },
          { kind: "+", text: "api (port 8787, in octocat/hello-world/apps/api)" },
          { kind: "+", text: "  pnpm db:migrate:local && pnpm exec wrangler dev --local --port 8787" },
          { kind: "+", text: "release (port 8798, in octocat/hello-world)" },
          { kind: "+", text: "  pnpm run deploy --verify" },
        ],
      },
      {
        title: "Verification",
        lines: [
          { kind: "+", text: "service release" },
          { kind: "+", text: "ready at /" },
        ],
      },
    ],
  };
  const askMachine = (dorkId: string) => {
    const now = Date.now();
    const build = builds.get("build-mock") ?? {
      id: "build-mock",
      name: "hello-world",
      machineType: "default",
      setupScript: "corepack enable",
      repos: [{ repo: "octocat/hello-world", setupScript: "pnpm install --frozen-lockfile" }],
      services: [],
      previewEnv: null,
      vars: [],
      rev: 1,
      specHash: "mock-spec-1",
      approved: true,
      image: { name: "mock-image-1", at: now - 86_400_000, stale: false, staleReason: null },
      lastRun: null,
      activeRun: null,
      drafts: [],
      dorkCount: 1,
      isDefault: false,
      createdAt: now - 86_400_000,
      updatedAt: now,
    };
    const draftId = `draft-${randomUUID().slice(0, 8)}`;
    const note = "Run the API's migrations before it starts and add a release service, so verification boots the bundled Worker.";
    build.drafts = [
      {
        id: draftId,
        buildId: build.id,
        dorkId,
        dorkTitle: dorks.get(dorkId)?.title ?? "",
        status: "submitted",
        spec: { machineType: build.machineType, setupScript: build.setupScript, repos: build.repos, buildTimeVars: [], services: build.services },
        specHash: "mock-spec-2",
        vars: [],
        note,
        stale: false,
        updatedAt: now,
      },
    ];
    builds.set(build.id, build);
    const toolId = `tool-${draftId}`;
    append(dorkId, { type: "tool_use", toolId, name: "mcp__dorks__machine_submit", summary: build.name, input: { note } });
    append(dorkId, { type: "build_draft", draftId, buildId: build.id, buildName: build.name, note, changes: MACHINE_CHANGES });
    append(dorkId, { type: "tool_result", toolId, ok: true, preview: "Submitted. The owner sees the change in this chat." });
  };

  /** Approves the fake agent's draft, then walks the image build it sets off through its steps, a few ticks each. */
  const approveMachine = ({ res, body }: Ctx, buildId: string, draftId: string) => {
    const build = builds.get(buildId);
    const draft = build?.drafts.find((x) => x.id === draftId);
    if (!build || !draft) return fail(res, "not_found", "This draft no longer exists.");
    if (draft.status !== "submitted") return fail(res, "conflict", "This draft was already decided.");
    if (body.reviewed !== draft.updatedAt) return fail(res, "conflict", "This draft changed since you opened it. Review it again.");
    draft.status = "approved";
    append(draft.dorkId, { type: "build_decision", draftId, buildId, buildName: build.name, approved: true });
    const now = Date.now();
    const run: RunView = {
      id: `run-${randomUUID().slice(0, 8)}`,
      buildId,
      kind: "image",
      status: "queued",
      step: null,
      startedBy: "owner",
      error: null,
      exitCode: null,
      specHash: draft.specHash,
      createdAt: now,
      startedAt: null,
      finishedAt: null,
      logBytes: 0,
    };
    buildRuns.set(buildId, [run]);
    const report = () => {
      const chat: ChatRun = {
        id: run.id,
        buildId,
        buildName: build.name,
        kind: "image",
        status: run.status,
        step: run.step,
        error: null,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
      };
      append(draft.dorkId, { type: "build_run", run: chat });
    };
    later(tick * 2, report);
    const steps: RunStep[] = ["prepare", "create", "start", "clone", "setup", "scan", "save", "finish"];
    steps.forEach((step, i) =>
      later(tick * (6 + i * 4), () => {
        Object.assign(run, { status: "running", step, startedAt: run.startedAt ?? Date.now() });
        report();
      }),
    );
    later(tick * (6 + steps.length * 4), () => {
      Object.assign(run, { status: "succeeded", finishedAt: Date.now() });
      report();
    });
    broadcast({ t: "dork", dorkId: draft.dorkId });
    return json(res, 200, { run, missing: [] });
  };

  /**
   * The fake agent's `input_request` (docs/secure-inputs.md): a login form, or one API token; `then` continues the turn once the owner
   * answered.
   */
  const askInput = (dorkId: string, token: boolean, then: () => void) => {
    const requestId = `input-${randomUUID().slice(0, 8)}`;
    const ask = token
      ? {
          title: "Cloudflare API token",
          description: "To deploy the preview Worker.",
          fields: [
            {
              name: "cf_token",
              label: "API token",
              kind: "secret" as const,
              description: "Needs Workers Scripts:Edit",
              url: "https://dash.cloudflare.com/profile/api-tokens",
            },
          ],
        }
      : {
          title: "Page login",
          description: "Sign in to the account that manages this page. Posts go out as the page.",
          fields: [
            { name: "page_login", label: "Email or phone", kind: "email" as const },
            { name: "page_password", label: "Password", kind: "secret" as const, url: "https://www.facebook.com/login/identify" },
          ],
        };
    append(dorkId, { type: "input_request", requestId, ...ask });
    inputWaiting.set(requestId, {
      dorkId,
      names: ask.fields.map((f) => f.name),
      answer: (names) => {
        inputWaiting.delete(requestId);
        append(dorkId, names ? { type: "input_response", requestId, status: "provided", names } : { type: "input_response", requestId, status: "dismissed" });
        then();
      },
    });
  };

  /**
   * The fake agent's `vault_use` (docs/vault.md): asks for the personal Stripe login; `then` continues the turn once answered. With
   * `save`, its `vault_save` over the team's Vercel login instead: the card says replace and shows which value fills each field.
   */
  const askVault = (dorkId: string, then: () => void, save = false) => {
    const requestId = `vault-${randomUUID().slice(0, 8)}`;
    const items = [...vaultItems.values()].filter((i) => i.kind === "login" && (!save || i.scope === "shared")).slice(0, 1);
    const sources = [
      { key: "username", from: "vercel_email" },
      { key: "password", from: "vercel_password" },
    ];
    append(dorkId, {
      type: "vault_request",
      requestId,
      action: save ? "save" : "use",
      items: items.map(({ name, title, kind, scope }) => ({ name, title, kind, scope, ...(save ? { replaces: true, sources } : {}) })),
      ...(save ? {} : { reason: "To sign in to the Stripe dashboard and turn on the new payout schedule." }),
    });
    vaultWaiting.set(requestId, {
      dorkId,
      items,
      answer: (refs) => {
        vaultWaiting.delete(requestId);
        append(dorkId, refs ? { type: "vault_decision", requestId, status: "allowed", refs } : { type: "vault_decision", requestId, status: "denied" });
        then();
      },
    });
  };

  /** Each dork's latest turn: a turn stopped for the next one (Send now on a queued message) writes nothing more. */
  const turns = new Map<string, number>();

  /**
   * The fake agent: a turn of tool calls and a streamed answer, ending idle. A prompt that mentions "computer" first asks to use it;
   * one that mentions "login" or "token" first asks for one (a secure input); one that mentions "merge" asks to merge its PR at the end; one that mentions "machine" submits a machine change;
   * one that mentions "ship" merges a PR itself mid-turn (`gh pr merge`), so its ship starts inside the turn; one that mentions
   * "preview" shows a dev server first.
   */
  /**
   * The cards a prompt's words call up: "question" posts a question card (ask_user), open until answered on the card whatever else is
   * said; "merge" a merge request; "machine" a machine change; "worst case" every card with data too wide for the thread (worstCase); "remind me" or "every morning", to a dork, a suggested routine
   * (docs/automations.md). Returns whether it suggested a routine.
   */
  const scriptedCards = (dorkId: string, d: MockDork, prompt: string): boolean => {
    if (/\bquestion\b/i.test(prompt)) later(tick, () => askQuestion(dorkId));
    if (/\bmerge\b/i.test(prompt)) later(tick * 6, () => askMerge(dorkId));
    if (/\bmachine\b/i.test(prompt)) later(tick * 2, () => askMachine(dorkId));
    if (/\bworst case\b/i.test(prompt)) later(tick * 2, () => worstCase(dorkId));
    // A routine's card comes after the dork's reply (runTurn), which points at it.
    return d.mode === "nerd" && /\b(remind me|every (morning|day))\b/i.test(prompt);
  };

  const runTurn = (dorkId: string, prompt: string, localDone = false): void => {
    const d = dorks.get(dorkId);
    if (!d) return;
    if (!localDone && /\bvault\b/i.test(prompt)) {
      later(tick, () => askVault(dorkId, () => runTurn(dorkId, prompt, true), /\bsave\b/i.test(prompt)));
      return;
    }
    if (!localDone && /\b(login|token)\b/i.test(prompt)) {
      later(tick, () => askInput(dorkId, !/\blogin\b/i.test(prompt), () => runTurn(dorkId, prompt, true)));
      return;
    }
    if (!localDone && /\bcomputer\b/i.test(prompt)) {
      const reason = "To see which simulators are booted on your Mac before I run the UI tests there.";
      later(tick, () =>
        askLocal(dorkId, "xcrun simctl list devices booted", reason, "== Devices ==\n-- iOS 19.0 --\n    iPhone 17 Pro (5C1F…) (Booted)", () =>
          askLocal(dorkId, "git -C ~/app status --short", "To check your local checkout has no changes I would miss.", " M src/App.tsx\n?? notes.md", () =>
            askLocal(
              dorkId,
              'get_window_state {"pid":812,"window_id":4410}',
              reason,
              'window_id=4410 pid=812 size=1440x900 elements=38\n- [0] AXWindow "Dorks"\n  - [1] AXButton (Settings)',
              () =>
                askLocal(dorkId, 'click {"pid":812,"window_id":4410,"element_token":"s0000001a:1"}', reason, "Sent: AXPress on [1] AXButton (Settings).", () => runTurn(dorkId, prompt, true), true),
              true,
            ),
          ),
        ),
      );
      return;
    }
    if (quietTurn(dorkId, d, prompt)) return;
    const routine = scriptedCards(dorkId, d, prompt);
    const turn = (turns.get(dorkId) ?? 0) + 1;
    turns.set(dorkId, turn);
    const alive = () => dorks.get(dorkId)?.state === "working" && turns.get(dorkId) === turn;
    const tool = `tool-${randomUUID().slice(0, 8)}`;
    const msg = `msg-${randomUUID().slice(0, 8)}`;
    // "marathon": a turn that never ends by itself (Stop ends it): forty steps at once, more than a chat draws when it opens, then one
    // more every few ticks. A worker in the middle of a long first turn, before any turn has reported what it spent.
    if (d.mode !== "nerd" && /\bmarathon\b/i.test(prompt)) {
      append(dorkId, { type: "assistant_message", messageId: msg, text: "Reading the code before I change anything." });
      const step = (i: number) => {
        if (!alive()) return;
        const id = `${tool}-${i}`;
        const file = `src/routes/page-${i}.tsx`;
        append(dorkId, { type: "tool_use", toolId: id, name: "Read", summary: file, input: { file_path: file } });
        append(dorkId, { type: "tool_result", toolId: id, ok: true, preview: "export default function Page() {}" });
        // What the turn has spent so far, as the bridge sends it while a turn runs (turn_usage): it grows with every step.
        if (i >= 40)
          append(dorkId, {
            type: "turn_usage",
            usage: { input: 1200 + i * 40, output: 300 + i * 90, cacheRead: i * 18_000, cacheWrite: 24_000, costUsd: Math.round((0.14 + i * 0.0056) * 1e4) / 1e4 },
          });
        if (i < 40) step(i + 1);
        else later(tick * 20, () => step(i + 1));
      };
      later(tick, () => step(1));
      return;
    }
    // "long" gives a long final answer that the bridge's yapgate condenses a moment after the turn ends (answer_condensed).
    const long = /\blong\b/i.test(prompt);
    // Like an agent's screenshot_share lines: a long answer, and its condensed version, end with the images the prompt attached.
    const shots = long ? [...prompt.matchAll(/!\[[^\]]*\]\(\s*dorks-image:[0-9a-f]{32}\s*\)/g)].map((m) => `\n\n${m[0]}`).join("") : "";
    // A dork (a nerd) texts like a person (docs/modes.md, "Dorks"): short messages split by `---`, its work handed to sessions.
    const firstCrew = d.mode === "nerd" && ![...dorks.values()].some((w) => w.parentId === d.id);
    // A new dork's first message asks it to introduce itself (NewDorkDialog.tsx): it says hello in its own name and asks, no work yet.
    const intro = d.mode === "nerd" && /\bintroduce yourself\b/i.test(prompt);
    // "screenshot" or "image": the dork sends a picture, which is a message of its own between its texts.
    const picture = /\b(screenshot|image)\b/i.test(prompt);
    // "screenshots" or "images": several pictures in a row, of different shapes (the thread lays them out as one row that scrolls sideways).
    const pictures = /\b(screenshots|images)\b/i.test(prompt);
    // "workers": a dork with workers answers naming each inline (worker_share), the app drawing their faces and live state.
    // "references": one sentence that names a worker, its pull request and an ordinary link.
    const crew = d.mode === "nerd" ? [...dorks.values()].filter((w) => w.parentId === d.id && !w.archived && !w.deleting) : [];
    const attached = mockCrewAnswer(prompt, crew);
    // "links": the answer shows its PR, docs and a private staging page as link cards (link_share), the last one unreadable.
    const usual =
      attached ??
      mockLinksAnswer(prompt, () =>
        d.mode === "nerd" && !long
          ? pictures
            ? `Here are the pages after the change:\n\n${MOCK_SHOTS.map((s) => `![${s.alt}](${s.src})`).join("\n\n")}\n\nThe totals match the billing API on all of them.`
            : picture
              ? "Here's the invoices page now:\n\n![Invoices page](/favicon.png)\n\nThe totals match the billing API."
              : intro
                ? `Hey, I'm ${d.title}. What should I look after?`
                : routine
                  ? "I can do that every morning at 8. Tap Add on the card and it's set."
                  : firstCrew
                    ? "(pass)" // replaced, once its workers exist, by a sentence that names them (crewStarted)
                    : nerdReply(prompt, turn)
          : long
            ? `Done: ${prompt.slice(0, 60)}.\n\n## What I did\n\nI started by reading the reconnect handler and the queue it flushes, then traced how a box resumes from a pause. The box resumed before the bridge finished its handshake, so messages queued during a pause could reach the agent in that gap and be lost. I changed the reconnect to wait for the handshake before it flushes the queue, and added a backoff between attempts that grows up to 30 seconds so a slow Worker is not hammered.\n\n## How I checked it\n\nI ran the bridge tests, which pass, and added one that pauses a box with two queued messages and checks both arrive once after the resume. I also ran the web app against the mock server and sent messages across a pause to confirm nothing was dropped or duplicated.\n\n## Next\n\nThe PR is open: [the change](https://github.com/octocat/hello-world/pull/1). CI is running and I will fix anything it finds. Let me know if you want the backoff cap lower, or the same fix applied to the companion's local workers too.${shots}`
            : `Done: ${prompt.slice(0, 60)}. I read the code, made the change and the tests pass: [the change](https://github.com/octocat/hello-world/pull/1).`,
      );
    const answer = worstCaseOr(prompt, usual);
    const condensed = `The reconnect now waits for the bridge handshake before it flushes the queue, so messages sent during a pause are no longer lost.\n\n- Bridge tests pass, with a new one for two messages queued across a pause.\n- PR: [the change](https://github.com/octocat/hello-world/pull/1), CI running.\n- Want the backoff cap (30 s) lower, or the fix on local workers too?${shots}`;
    const progress = `progress-${randomUUID().slice(0, 8)}`;
    later(tick, () => {
      if (!alive() || intro) return;
      // A dork's ack goes with its first tool call and stays in its thread (docs/modes.md); a coding session narrates.
      append(dorkId, { type: "assistant_message", messageId: progress, text: d.mode === "nerd" ? nerdAck(turn) : "Running the tests first." });
      append(dorkId, { type: "tool_use", toolId: tool, name: "Bash", summary: "pnpm test", input: { command: "pnpm test" } });
    });
    later(tick * 2, () => {
      if (!alive() || intro) return;
      append(dorkId, { type: "tool_result", toolId: tool, ok: true, preview: "Test Files  3 passed (3)" });
      const edit = `${tool}-edit`;
      const file = "src/index.ts";
      append(dorkId, {
        type: "tool_use",
        toolId: edit,
        name: "Edit",
        summary: file,
        input: { file_path: file, old_string: "export const ready = false\n", new_string: "export const ready = true\n" },
      });
      append(dorkId, { type: "tool_result", toolId: edit, ok: true, preview: `The file ${file} has been updated.` });
      // "preview" shows a dev server (preview_show), whose page is a card in the turn.
      if (/\bpreview\b/i.test(prompt)) {
        const show = `${tool}-preview`;
        append(dorkId, { type: "tool_use", toolId: show, name: "mcp__dorks__preview_show", summary: "5173", input: { port: 5173, title: "Web app" } });
        append(dorkId, { type: "tool_result", toolId: show, ok: true, preview: "Showing Web app." });
        d.previews = [{ port: 5173, url: "data:text/html,<h1 style='font:600 48px system-ui;margin:40px'>Web app</h1>", title: "Web app" }];
        broadcast({ t: "dork", dorkId });
      }
      if (/\bship\b/i.test(prompt)) {
        const pr = { repo: "octocat/hello-world", number: 1, url: "https://github.com/octocat/hello-world/pull/1", title: "Fix the flaky login test" };
        const merge = `${tool}-merge`;
        append(dorkId, { type: "tool_use", toolId: merge, name: "Bash", summary: "gh pr merge 1 --squash", input: { command: "gh pr merge 1 --squash" } });
        append(dorkId, { type: "tool_result", toolId: merge, ok: true, preview: "" });
        simulateShip(dorkId, pr);
        append(dorkId, { type: "pr_merged", url: pr.url, number: pr.number });
      }
    });
    let streamSeq = 0;
    later(tick * 3, () => {
      if (!alive()) return;
      streamSeq = append(dorkId, { type: "assistant_delta", messageId: msg, text: answer.slice(0, 20) }).seq;
    });
    later(tick * 4, () => alive() && streamSeq && rewrite(dorkId, streamSeq, { text: answer.slice(0, 45) })); // grows in place, same seq
    later(tick * 5, () => {
      if (!alive()) return;
      // A dork's first turn hands its work to workers and says so, naming each inline (worker_share).
      const said = answer === "(pass)" && firstCrew && !intro ? crewStarted(d) : answer;
      append(dorkId, { type: "assistant_message", messageId: msg, text: said });
      if (routine) askRoutine(dorkId, prompt);
      fixOpenPrs(dorkId, prompt);
      if (/\bpr\b/i.test(prompt)) {
        // Every "pr" turn opens another one; "stack" stacks it on the previous PR in a GitHub stack (gh stack), "chain" only opens it on
        // the previous PR's branch by hand (no stack, as GitHub sees it).
        const list = prs.get(dorkId) ?? [];
        const number = 7 + list.length;
        const pr = mockPullRequest(d.repo, number, list.length ? prompt.slice(0, 60) : d.title);
        const parent = list.at(-1);
        if (parent && /\b(stack|chain)/i.test(prompt)) pr.baseRef = parent.headRef;
        if (parent && /\bstack/i.test(prompt)) {
          const n = stacks.get(stackKey(dorkId, parent.url)) ?? 100 + parent.number;
          stacks.set(stackKey(dorkId, parent.url), n);
          stacks.set(stackKey(dorkId, pr.url), n);
          if (/\bteammate/i.test(prompt))
            foreign.set(n, [
              {
                number: 40 + number,
                url: `https://github.com/${d.repo}/pull/${40 + number}`,
                title: "A teammate's change on top",
                state: "open",
                draft: false,
                headRef: "teammate/top",
                baseRef: pr.headRef,
              },
            ]);
        }
        shapeNewPr(dorkId, pr, prompt);
        prs.set(dorkId, [...list, pr]);
        append(dorkId, { type: "pr_opened", url: pr.url, number });
        d.prUrl = pr.url;
        d.prState = "open";
        syncPrs(dorkId);
        broadcast({ t: "dork", dorkId });
        broadcast({ t: "dorks" });
        broadcast({ t: "subscriptions", dorkId });
      }
      // What a real worker's turn reports (Claude Code's tokens, infra/bridge events.ts): most of it read back from the prompt cache.
      const usage = { input: 1_800 + prompt.length * 40, output: 2_600, cacheRead: 412_000, cacheWrite: 31_000, costUsd: 0.31 };
      append(dorkId, { type: "turn_complete", durationMs: tick * 5, outcome: "done", finalMessageId: msg, usage });
      if (long) later(tick, () => append(dorkId, { type: "answer_condensed", messageId: msg, text: condensed }));
      if (!intro) crewTurnEnded(d, answer);
      // Like apps/server: the oldest queued message starts the next turn, with no idle in between.
      const next = d.queue?.shift();
      if (next) {
        broadcast({ t: "dork", dorkId });
        append(dorkId, { type: "user_message", text: next.text });
        runTurn(dorkId, next.text);
      } else append(dorkId, { type: "status", state: "idle" });
    });
  };

  /**
   * A dork's turn that says nothing (docs/crew.md, "Forwarding and reactions"): a message to it that says "pass this to" goes to its
   * first worker as the owner wrote it (dork_forward), with a 👍; one that is only thanks or ok gets a ❤️ or a 👍. It ends on (pass).
   */
  const quietTurn = (dorkId: string, d: MockDork, prompt: string): boolean => {
    if (d.mode !== "nerd") return false;
    const worker = [...dorks.values()].find((w) => w.parentId === d.id && !w.archived && !w.deleting);
    const forward = /\bpass this to\b/i.test(prompt) && !!worker;
    // Thanks or ok, alone or with a short sign-off ("Thanks, that's all for today"): nothing in it to answer.
    const thanks = /^(ok|okay|thanks|thank you|great)\b[^?]{0,40}$/i.test(prompt.trim());
    const owner = d.events.findLast((e): e is Extract<ClientEvent, { type: "user_message" }> => e.type === "user_message" && !e.from && !e.forwarded);
    if ((!forward && !thanks) || !owner) return false;
    later(tick, () => {
      if (forward && worker) {
        const call = `tool-${randomUUID().slice(0, 8)}`;
        append(dorkId, { type: "tool_use", toolId: call, name: "mcp__dorks__dork_forward", summary: worker.title, input: { id: worker.id } });
        append(dorkId, { type: "tool_result", toolId: call, ok: true, preview: `Forwarded the owner's message to "${worker.title}".` });
        append(dorkId, { type: "message_forwarded", messageSeq: owner.seq, to: { id: worker.id, title: worker.title } });
        append(worker.id, { type: "user_message", text: owner.text, forwarded: { by: { id: d.id, title: d.title } } });
        append(worker.id, { type: "status", state: "working" });
        runTurn(worker.id, owner.text);
      }
      append(dorkId, { type: "message_reaction", messageSeq: owner.seq, emoji: forward || !/thank/i.test(prompt) ? "👍" : "❤️" });
      const msg = `msg-${randomUUID().slice(0, 8)}`;
      append(dorkId, { type: "assistant_message", messageId: msg, text: "(pass)" });
      append(dorkId, { type: "turn_complete", durationMs: tick, outcome: "done", finalMessageId: msg });
      append(dorkId, { type: "status", state: "idle" });
    });
    return true;
  };

  /**
   * Crews (docs/crew.md), scripted: a coordinator's first turn delegates to two workers; a worker's turn end reaches its coordinator
   * as a crew report, the way the server folds them.
   */
  const startCrew = (d: MockDork): MockDork[] => {
    if (d.mode !== "nerd" || [...dorks.values()].some((w) => w.parentId === d.id)) return [];
    const repo = "acme/demo";
    // Two kinds of task, so the member's roster gives them different models (docs/roster.md), as dork_create does.
    // A dork asked for a "marathon" starts one worker on a turn that keeps running (runTurn), instead of the usual two.
    const marathon = d.events.some((e) => e.type === "user_message" && /\bmarathon\b/i.test(e.text));
    const tasks = marathon
      ? ["Tighten the new session prompt spacing (a marathon of small edits)"]
      : ["Add the invoices table and its migration, then open a pr", "Review the billing API's invoice totals and report what is off"];
    return tasks.map((task) => {
      const picked = rosterChoice({ message: task });
      const id = addDork({ repo, message: task, provider: "claude", ...picked }, d);
      later(tick, () => startTurn(id, task, { id: d.id, title: d.title }));
      return dorks.get(id)!;
    });
  };
  /** What a dork says once its first turn handed the work out: a sentence that names each worker inline (worker_share). */
  const crewStarted = (d: MockDork) => {
    const started = startCrew(d);
    return started.length ? `I put ${started.map((w) => workerAttachmentMarkdown(w.id, w.title)).join(" and ")} on it. I'll tell you what they find.` : "(pass)";
  };
  const crewTurnEnded = (d: MockDork, answer: string) => {
    if (startCrew(d).length) return;
    const parent = d.parentId ? dorks.get(d.parentId) : undefined;
    if (!parent || parent.archived) return;
    // The billing worker stops on a question only the owner can answer, and says so with status_set.
    if (/billing/i.test(d.title) && !d.events.some((e) => e.type === "user_message" && !e.from)) {
      d.statusNote = "Should invoices default to USD or the customer’s currency?";
      d.statusNeedsYou = true;
      broadcast({ t: "dork", dorkId: d.id });
      broadcast({ t: "dorks" });
    }
    append(parent.id, {
      type: "crew",
      direction: "in",
      peer: { id: d.id, title: d.title },
      kind: "report",
      text: `Its turn ended: done.${d.prUrl ? ` PR: ${d.prUrl}` : ""}\nFinal answer:\n${answer}`,
    });
    touched(parent);
  };

  const startTurn = (dorkId: string, text: string, from?: { id: string; title: string }, cid?: string) => {
    // A worker that could not start is tried again by a message: it is no longer in error.
    delete dorks.get(dorkId)?.error;
    append(dorkId, { type: "user_message", text, ...(from ? { from } : {}), ...(cid ? { cid } : {}) });
    append(dorkId, { type: "status", state: "working" });
    // A message holding "[mock: fail]" ends its turn in error, to show a failed session (its red ball, pill, avatars and Details face).
    if (text.includes("[mock: fail]")) return later(tick * 2, () => append(dorkId, { type: "status", state: "error" }));
    // "[mock: died]" is a turn that ran out of memory: restarted once (a quiet line in the chat), then dead for good, in error with the reason.
    if (text.includes("[mock: died]")) return dieMidTurn(dorkId);
    // "[mock: sleep]" ends it asleep instead, to show a sleeping session's grey faces.
    if (text.includes("[mock: sleep]")) return later(tick * 2, () => append(dorkId, { type: "status", state: "sleeping" }));
    // "[mock: needs you]" ends it idle and waiting on the owner (status_set with needsYou), to show a dork that needs you.
    if (text.includes("[mock: needs you]"))
      return later(tick * 2, () => {
        const d = dorks.get(dorkId);
        if (d) Object.assign(d, { statusNote: "Pick a pricing page layout", statusNeedsYou: true });
        append(dorkId, { type: "status", state: "idle" });
        broadcast({ t: "dorks" });
      });
    runTurn(dorkId, text);
  };

  /** A turn that dies twice of the same cause (docs/turn-recovery.md): the bridge's restart line, then the error the Worker records. */
  const dieMidTurn = (id: string) => {
    const death: TurnDeath = { cause: "out_of_memory", kind: "typecheck", step: "npx tsc --noEmit", attempts: 0 };
    later(tick * 2, () => append(id, { type: "turn_recovered", message: turnRecoveredMessage(death, 1, 2) }));
    later(tick * 4, () => {
      const message = turnDiedMessage({ ...death, attempts: 2 });
      const d = dorks.get(id);
      if (d) d.error = message;
      append(id, { type: "agent_exited", message });
      append(id, { type: "status", state: "error" });
    });
  };

  /**
   * A Mac worker's way up (docs/mac-workers.md): each boot step shows on its status line, then its first turn starts. A first message
   * holding "[mock: boot]" stays at Booting macOS; "[mock: no exec]" fails at the setup, as a Namespace token without the instance
   * "exec" action does: the worker is in error with the reason, and nothing is in its transcript (its bridge never connected).
   */
  const bootMac = (id: string, message: string) => {
    const d = dorks.get(id)!;
    const stage = (s: NonNullable<Dork["macStage"]>) => {
      d.macStage = s;
      touched(d);
    };
    stage("requesting");
    later(tick, () => stage("booting"));
    if (message.includes("[mock: boot]")) return;
    later(tick * 3, () => stage("installing"));
    if (message.includes("[mock: no exec]"))
      return later(tick * 5, () => {
        delete d.macStage;
        d.error = MOCK_MAC_NO_EXEC;
        append(id, { type: "status", state: "error" });
      });
    later(tick * 5, () => stage("starting"));
    later(tick * 6, () => {
      delete d.macStage;
      startTurn(id, message);
    });
  };

  /** A new worker's first turn: a Mac worker boots first. */
  const begin = (id: string, message: string) => (dorks.get(id)?.location === "mac" ? bootMac(id, message) : later(tick, () => startTurn(id, message)));

  /** Starts the scripted build (the caller has checked that one may start). */
  const startBuild = () => {
    const fresh = SNAPSHOT_STEPS.length;
    Object.assign(snap, { state: "building", error: null, startedAt: Date.now(), finishedAt: null });
    const stepTo = (i: number) => {
      Object.assign(snap, { step: SNAPSHOT_STEPS[i]![0], stepIndex: i, message: SNAPSHOT_STEPS[i]![1] });
      broadcast({ t: "snapshot" });
    };
    stepTo(0);
    for (let i = 1; i < fresh; i++) {
      later(tick * i, () => {
        if (snap.state !== "building") return;
        if (failBuild && i === 4) {
          Object.assign(snap, { state: "failed", step: null, stepIndex: -1, message: null, error: failBuild, finishedAt: Date.now() });
          failBuild = null;
          return broadcast({ t: "snapshot" });
        }
        stepTo(i);
      });
    }
    later(tick * fresh, () => {
      if (snap.state !== "building") return;
      const name = "dorks-base-mock0001";
      Object.assign(snap, { state: "ready", snapshot: name, step: null, stepIndex: -1, message: null, error: null, finishedAt: Date.now(), builtBundleId: `mock-bundle-${bundle}` });
      settings.baseSnapshotId = name;
      broadcast({ t: "settings" });
      broadcast({ t: "snapshot" });
    });
  };

  const openLive = (req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    res.write(`data: ${JSON.stringify({ t: "hello", now: Date.now() })}\n\n`);
    live.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 20_000);
    req.on("close", () => {
      clearInterval(ping);
      live.delete(res);
    });
  };

  const MOCK_AGY_MODELS = [
    ["gemini-4-neon-high", "Gemini 4 Neon (High)"],
    ["gemini-4-neon-medium", "Gemini 4 Neon (Medium)"],
    ["gemini-4-argon-high", "Gemini 4 Argon (High)"],
    ["gemini-3.8-flash-medium", "Gemini 3.8 Flash (Medium)"],
    ["claude-opus-5-6-high", "Claude Opus 5.6 (High)"],
  ].map(([model, name]) => ({ model: model!, name: name!, efforts: [] }));
  /** What a ChatGPT plan lists through Codex's `model/list`. */
  const MOCK_CODEX_MODELS: AgentModelChoice[] = [
    { model: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: ["low", "medium", "high", "xhigh"] },
    { model: "gpt-6.2-astra", name: "GPT-6.2 Astra", efforts: ["low", "medium", "high"] },
    { model: "gpt-6-luna", name: "GPT-6 Luna", efforts: ["low", "medium"] },
  ];

  /** Why a new session cannot start yet, or null when it can. */
  const cannotCreate = (provider: Dork["provider"]): string | null => {
    if (provider === "devin" && !settings.devinReady) return "Connect Devin in Settings › Connections.";
    // A pi dork has no box and needs no sign-in up front: it asks its owner for a model credential in chat (apps/cloud modelCredentials.ts).
    if (provider === "pi") return null;
    if (!settings.boatKey || !settings.baseSnapshotId || !settings.github.configured) return "Finish setup (Boat, base snapshot, GitHub) before creating a worker.";
    if (provider === "claude" && !settings.claudeToken) return "Add a Claude token first.";
    if (provider === "antigravity" && !settings.antigravityReady) return "Connect Antigravity first: sign in with Google in Settings.";
    if (provider === "codex" && !settings.codexAccount) return "Connect Codex first: sign in with ChatGPT in Settings.";
    return null;
  };

  /** What the Worker refuses in a new dork's model and face seed (Claude takes a model of the known list, and a seed is short and URL-safe), and a pi dork where none is offered or with a repository. */
  const invalidChoice = (provider: string, body: Record<string, unknown>) => {
    if (provider === "pi" && !settings.piAvailable) return "pi dorks are not on for this team";
    if (provider === "pi" && (str(body.repo)?.trim() || modeOf(body) !== "nerd")) return "a pi dork is a nerd with no repository";
    const modelError = provider === "claude" ? claudeModelError(body.model) : undefined;
    if (modelError) return modelError;
    if (body.faceSeed !== undefined && !(typeof body.faceSeed === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.faceSeed))) return "faceSeed must be 1 to 64 letters, digits, - or _";
    return undefined;
  };

  /** The owner's primary dork (as the Worker's primaryDork.ts): the one marked while live, else the oldest live dork. */
  let primaryId: string | undefined;
  const mockPrimary = () => primaryDork([...dorks.values()].filter((d) => !d.deleting).map((d) => ({ ...d, primary: d.id === primaryId })))?.id;

  /** A new dork past a primary and MAX_SPECIALIST_DORKS live ones (the Worker's roomForDork), with the Worker's words. */
  const overDorkCap = (mode: string) =>
    mode === "nerd" && [...dorks.values()].filter((d) => !d.deleting && !d.archived && d.mode === "nerd" && !d.parentId).length >= MAX_DORKS
      ? `You have ${MAX_DORKS} dorks, the most one person can have. Archive one to start another.`
      : undefined;

  const createDork = ({ body: asked, res }: Ctx) => {
    let body = asked;
    const mode = modeOf(body);
    if (!mode) return fail(res, "invalid", "mode must be code or nerd");
    const repo = str(body.repo)?.trim() ?? "";
    const message = str(body.message)?.trim();
    if (!(mode !== "code" && !repo) && !/^[\w.-]+\/[\w.-]+$/.test(repo)) return fail(res, "invalid", "repo must look like owner/name");
    if (!message) return fail(res, "invalid", "message is required");
    // As the Worker's engine.ts does.
    body = withRosterChoice(body, mode, message);
    const provider = body.provider === "codex" || body.provider === "opencode" || body.provider === "antigravity" || body.provider === "devin" || body.provider === "pi" ? body.provider : "claude";
    const refused: [string, string | null | undefined][] = [
      ["invalid", invalidChoice(provider, body)],
      ["conflict", overDorkCap(mode)],
      ["onboarding_incomplete", cannotCreate(provider)],
    ];
    const refusal = refused.find(([, why]) => why);
    if (refusal) return fail(res, refusal[0], refusal[1]!);
    const { parent, error } = workerParent(body.parentId, mode);
    if (error) return fail(res, "invalid", error);
    const id = addDork({ ...body, repo, message, provider }, parent);
    begin(id, message);
    const model = provider === "claude" ? str(body.model) || DEFAULT_CLAUDE_MODEL : undefined;
    return json(res, 200, { id, ...(model && model !== "default" ? { model } : {}) });
  };

  const automations = mockAutomations({
    broadcast: (m) => broadcast(m),
    startSession: (repo, message, title) => {
      const blocked = cannotCreate("claude");
      if (blocked) return { error: blocked };
      const id = addDork({ repo, message, title, provider: "claude" });
      later(tick, () => startTurn(id, message));
      return { id, title };
    },
    decided: (dorkId, routineId, name, outcome) => {
      if (dorks.has(dorkId)) append(dorkId, { type: "routine_decision", routineId, name, outcome });
    },
  });

  /** A new session row (a worker when `parent` is set) and its first status. The caller starts its turn. */
  const addDork = (body: Record<string, unknown> & { repo: string; message: string; provider: Dork["provider"] }, parent?: MockDork, fixedId?: string): string => {
    const { repo, message, provider } = body;
    const id = fixedId ?? randomUUID();
    const now = Date.now();
    dorks.set(id, {
      id,
      title: str(body.title) || (modeOf(body) === "nerd" ? freshDorkName([...dorks.values()].filter((d) => d.mode === "nerd").map((d) => d.title)) : titleFromMessage(message)),
      mode: modeOf(body) ?? "code",
      location: parent?.location ?? placeOf(body.location),
      parentId: parent?.id ?? null,
      ...(str(body.icon) ? { icon: str(body.icon) } : {}),
      ...(str(body.faceSeed) ? { faceSeed: str(body.faceSeed) } : {}),
      repo,
      ...(str(body.buildId) ? { buildId: str(body.buildId) } : {}),
      branch: `dorks/${id.slice(0, 8)}`,
      provider,
      ...rosterFields(body),
      state: "creating",
      archived: false,
      lastActivityAt: now,
      createdAt: now,
      events: [],
      ...(provider === "claude"
        ? {
            // As the Worker stores it: no model named starts on Opus (DEFAULT_CLAUDE_MODEL).
            model: str(body.model) || DEFAULT_CLAUDE_MODEL,
            effort: str(body.effort),
            fast: body.fast === true,
            agentModel: MOCK_MODELS.find((c) => c.model === (str(body.model) ?? "default"))?.resolved,
            modelChoices: MOCK_MODELS,
            commands: MOCK_COMMANDS,
          }
        : provider === "antigravity"
          ? { model: str(body.model), modelChoices: MOCK_AGY_MODELS }
          : provider === "codex"
            ? {
                ...codexChoice(body),
                agentModel: str(body.model) ?? "gpt-6-sol",
                modelChoices: MOCK_CODEX_MODELS,
              }
            : {}),
    });
    append(id, { type: "status", state: "creating" });
    broadcast({ t: "dorks" });
    return id;
  };

  /** A change to one session that the list and its page both show. */
  const touched = (d: MockDork) => {
    broadcast({ t: "dork", dorkId: d.id });
    broadcast({ t: "dorks" });
  };

  const listEvents = ({ url, res }: Ctx, d: MockDork) => {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit")) || 50));
    const after = url.searchParams.get("after");
    if (after !== null) {
      const rest = d.events.filter((e) => e.seq > Number(after));
      return json(res, 200, { events: rest.slice(0, limit), hasMore: rest.length > limit });
    }
    const beforeParam = url.searchParams.get("before");
    const older = beforeParam === null ? d.events : d.events.filter((e) => e.seq < Number(beforeParam));
    const page = older.slice(-limit).reverse(); // newest first
    return json(res, 200, { events: page, hasMore: older.length > limit });
  };

  /** Codex's pair: one the mock ChatGPT plan lists, kept as the session's `codexModel`. */
  const setCodexModel = (model: string | undefined, effort: string | undefined, res: ServerResponse, d: MockDork) => {
    const choice = MOCK_CODEX_MODELS.find((c) => c.model === model);
    if (model && (!choice || (effort && !choice.efforts.includes(effort as never)))) return fail(res, "invalid", "not offered by this ChatGPT plan");
    Object.assign(d, { codexModel: model ? { model, effort: effort ?? "high" } : undefined, agentModel: model ?? "gpt-6-sol", agentEffort: effort ?? "high" });
    broadcast({ t: "dork", dorkId: d.id });
    return json(res, 200, {});
  };

  const setModel = ({ body, res }: Ctx, d: MockDork) => {
    const model = str(body.model) || undefined;
    const effort = str(body.effort) || undefined;
    // Another runtime (dorks-cloud agentSwitch.ts): a connected one takes over from the next message, in a fresh session.
    const provider = str(body.provider);
    if (provider && provider !== d.provider) {
      const connected: Record<string, boolean> = { claude: true, codex: !!settings.codexAccount, antigravity: !!settings.antigravityReady, devin: !!settings.devinReady };
      if (!connected[provider]) return fail(res, "invalid", `${provider} is not connected`);
      Object.assign(d, {
        provider,
        model,
        effort,
        fast: false,
        agentModel: undefined,
        agentEffort: undefined,
        modelChoices: undefined,
        codexModel: provider === "codex" && model ? { model, effort: effort ?? "high" } : undefined,
        switchPending: true,
      });
      broadcast({ t: "dork", dorkId: d.id });
      return json(res, 200, {});
    }
    if (d.provider === "codex") return setCodexModel(model, effort, res, d);
    const fast = body.fast === true;
    const choice = MOCK_MODELS.find((c) => c.model === (model ?? "default"));
    if ((model || effort || fast) && (!choice || (effort && !choice.efforts.includes(effort as never)) || (fast && !choice.fast))) return fail(res, "invalid", "not offered by the agent");
    Object.assign(d, { model, effort, fast, agentModel: choice?.resolved ?? "claude-opus-5-6", agentEffort: effort });
    broadcast({ t: "dork", dorkId: d.id });
    return json(res, 200, {});
  };

  /** `/api/dorks/:id[/sub]`, keyed by `METHOD sub` (`*` for any method). */
  /** The Files tab's mock checkouts, per dork: its own repository and a second one, edited in memory. */
  const workspaces = new Map<string, Map<string, Map<string, string>>>();
  const workspaceFiles = (d: MockDork, root: string) => {
    if (root !== d.repo && root !== "acme/docs") return undefined;
    let roots = workspaces.get(d.id);
    if (!roots) workspaces.set(d.id, (roots = new Map()));
    let files = roots.get(root);
    if (!files) roots.set(root, (files = new Map((root === "acme/docs" ? ["README.md", "guides/setup.md", "guides/deploy.md"] : MOCK_FILES).map((p) => [p, mockText(p)]))));
    return files;
  };
  /** What `GET /api/dorks/:id/machine` says for the workers seedGrowingWorkers sets up; any other worker has no resizes. */
  const machines = new Map<string, DorkMachine>();
  const dorkRoutes = new Map<string, (c: Ctx, d: MockDork) => void>([
    ["GET machine", ({ res }, d) => json(res, 200, machines.get(d.id) ?? { size: null, max: null, usage: [], resizes: [] })],
    ["GET ", ({ res }, d) => json(res, 200, d.id === mockPrimary() ? { ...view(d), primary: true } : view(d))],
    [
      "POST primary",
      ({ res }, d) => {
        if (d.mode !== "nerd" || d.parentId) return fail(res, "invalid", "Only a dork can be your primary, not a worker");
        if (d.archived) return fail(res, "archived", "Restore this dork first");
        const before = mockPrimary();
        primaryId = d.id;
        touched(d);
        const old = before && before !== d.id ? dorks.get(before) : undefined;
        if (old) touched(old);
        return json(res, 200, {});
      },
    ],
    [
      "PATCH ",
      ({ body, res }, d) => {
        // A team org's people (docs/cloud.md): the whole list, each `{id, name}`.
        if (Array.isArray(body.people)) {
          d.people = (body.people as unknown[]).flatMap((p) => {
            const { id, name } = (p ?? {}) as Record<string, unknown>;
            return typeof id === "string" && typeof name === "string" ? [{ id, name }] : [];
          });
          touched(d);
          return json(res, 200, {});
        }
        // Its face, changed in place at the top of its Details.
        if (body.faceSeed !== undefined) {
          if (!(typeof body.faceSeed === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.faceSeed))) return fail(res, "invalid", "faceSeed must be 1 to 64 letters, digits, - or _");
          d.faceSeed = body.faceSeed;
          if (body.title === undefined) {
            touched(d);
            return json(res, 200, {});
          }
        }
        const title = str(body.title)?.trim();
        if (!title) return fail(res, "invalid", "title is required");
        d.title = title;
        touched(d);
        return json(res, 200, {});
      },
    ],
    [
      "DELETE ",
      ({ res }, d) => {
        d.deleting = true;
        // Orphaned workers become standalone workers.
        for (const w of dorks.values()) if (w.parentId === d.id) w.parentId = null;
        broadcast({ t: "dorks" });
        return json(res, 200, {});
      },
    ],
    [
      "POST messages",
      ({ body, res }, d) => {
        if (body.questionResponse !== undefined) {
          const submitted = questionSubmission.safeParse(body.questionResponse);
          if (!submitted.success) return fail(res, "invalid", "Select valid options for each question.");
          append(d.id, { type: "question_responded", ...questionNotification(submitted.data).response });
          return json(res, 200, {});
        }
        const text = str(body.text)?.trim();
        if (!text) return fail(res, "invalid", "text is required");
        if (d.archived) return fail(res, "archived", "This worker is archived.");
        d.unread = false; // writing in a chat reads it
        // Like the cloud: the echo names the client's id for the message.
        const cid = typeof body.cid === "string" ? body.cid : undefined;
        // Like a sleeping box: the server has the message at once, and its echo (the agent read it) comes once the box is awake.
        if (d.state === "sleeping") {
          append(d.id, { type: "status", state: "waking" });
          later(WAKE_MS, () => startTurn(d.id, text, undefined, cid));
          return json(res, 200, {});
        }
        startTurn(d.id, text, undefined, cid);
        return json(res, 200, {});
      },
    ],
    [
      "POST queue",
      ({ body, res }, d) => {
        const text = str(body.text)?.trim();
        if (!text) return fail(res, "invalid", "text is required");
        if (d.archived) return fail(res, "archived", "This worker is archived.");
        if (!["creating", "waking", "working"].includes(d.state)) {
          startTurn(d.id, text);
          return json(res, 200, { queued: false });
        }
        d.queue = [...(d.queue ?? []), { id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, text, createdAt: Date.now() }];
        broadcast({ t: "dork", dorkId: d.id });
        return json(res, 200, { queued: true });
      },
    ],
    [
      "PUT queue",
      ({ body, res }, d) => {
        const ids = Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
        const queue = d.queue ?? [];
        const named = ids.flatMap((qid) => queue.filter((q) => q.id === qid));
        d.queue = [...new Set([...named, ...queue])];
        broadcast({ t: "dork", dorkId: d.id });
        return json(res, 200, {});
      },
    ],
    [
      "POST interrupt",
      ({ res }, d) => {
        if (d.state === "working") {
          append(d.id, { type: "turn_complete", durationMs: 0, outcome: "stopped" });
          append(d.id, { type: "status", state: "idle" });
        }
        return json(res, 200, {});
      },
    ],
    [
      "POST desktop",
      ({ body, res }, d) => {
        if (d.archived) return fail(res, "archived", "This worker is archived.");
        const dark = body.theme === "dark";
        const page = `<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:grid;place-items:center;background:${dark ? "#1d1f24" : "#3a6ea5"};color:#fff;font:15px system-ui">Mock desktop</body>`;
        return json(res, 200, { url: `data:text/html;charset=utf-8,${encodeURIComponent(page)}` });
      },
    ],
    ["POST debug-id", ({ res }) => json(res, 200, { debugId: `dbg_${"0".repeat(24)}${Date.now().toString(16).slice(-8).padStart(8, "0")}`, expiresAt: Date.now() + 24 * 3_600_000 })],
    [
      "POST read",
      ({ res }, d) => {
        if (d.unread) {
          d.unread = false;
          touched(d);
        }
        return json(res, 200, {});
      },
    ],
    [
      "POST archive",
      ({ body, res }, d) => {
        d.archived = body.archived === true;
        touched(d);
        return json(res, 200, {});
      },
    ],
    [
      "POST mode",
      ({ body, res }, d) => {
        const mode = body.mode === "code" || body.mode === "nerd" ? body.mode : undefined;
        if (!mode) return fail(res, "invalid", "mode must be code or nerd");
        if (d.archived) return fail(res, "archived", "This worker is archived.");
        if (d.parentId && mode !== d.mode) return fail(res, "invalid", "A worker keeps the mode its coordinator gave it.");
        if (d.mode === "nerd" && mode !== "nerd" && [...dorks.values()].some((w) => w.parentId === d.id && !w.archived))
          return fail(res, "conflict", "This nerd still runs workers. Archive them before switching.");
        d.mode = mode;
        touched(d);
        return json(res, 200, {});
      },
    ],
    ["POST model", setModel],
    [
      "POST codex-model",
      ({ body, res }, d) => {
        d.codexModel = { model: str(body.model) ?? "", effort: str(body.effort) ?? "" };
        broadcast({ t: "dork", dorkId: d.id });
        return json(res, 200, {});
      },
    ],
    ["GET events", listEvents],
    [
      "GET files",
      ({ url, res }) => {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const files = MOCK_FILES.filter((p) => p.toLowerCase().includes(q)).sort((a, b) => a.length - b.length);
        json(res, 200, { files, listed: true, truncated: false });
      },
    ],
    [
      "GET workspace",
      ({ res }, d) =>
        json(res, 200, {
          roots: [...(d.repo ? [{ id: d.repo, name: d.repo, branch: d.branch, primary: true }] : []), { id: "acme/docs", name: "acme/docs", branch: "main", primary: false }],
        }),
    ],
    [
      "GET workspace/tree",
      ({ url, res }, d) => {
        const root = url.searchParams.get("root") ?? "";
        const files = workspaceFiles(d, root);
        if (!files) return fail(res, "not_found", "That repository is not in this sandbox.");
        const status =
          root === d.repo
            ? [
                { path: "apps/web/src/components/ChatComposer.tsx", status: "modified" },
                { path: "apps/web/src/lib/draft.ts", status: "added" },
              ]
            : [];
        return json(res, 200, { root, paths: [...files.keys()], truncated: false, status });
      },
    ],
    [
      "GET workspace/file",
      ({ url, res }, d) => {
        const root = url.searchParams.get("root") ?? "";
        const path = url.searchParams.get("path") ?? "";
        const text = workspaceFiles(d, root)?.get(path);
        if (text === undefined) return fail(res, "not_found", "That file is not there any more.");
        return json(res, 200, { root, path, kind: "text", contents: text, sha: mockSha(text), size: Buffer.byteLength(text) });
      },
    ],
    [
      "GET workspace/changes",
      ({ res }, d) => {
        if (!d.repo) return fail(res, "not_found", "The worker has no repository yet.");
        const patch =
          "diff --git a/apps/web/src/lib/draft.ts b/apps/web/src/lib/draft.ts\nnew file mode 100644\n--- /dev/null\n+++ b/apps/web/src/lib/draft.ts\n@@ -0,0 +1,2 @@\n+export const draft = new Map<string, string>()\n+export const clear = (id: string) => draft.delete(id)\n";
        return json(res, 200, {
          root: d.repo,
          truncated: false,
          files: [
            { path: "apps/web/src/components/ChatComposer.tsx", additions: 12, deletions: 3 },
            { path: "apps/web/src/lib/draft.ts", additions: 2, deletions: 0, patch },
          ],
        });
      },
    ],
    [
      // A file the agent linked: its repository's, by relative path.
      "GET workspace/open",
      ({ url, res }, d) => {
        const path = url.searchParams.get("path") ?? "";
        const text = d.repo ? workspaceFiles(d, d.repo)?.get(path) : undefined;
        if (text === undefined) return fail(res, "not_found", `${path} is not in the sandbox.`);
        return json(res, 200, { path, kind: "text", contents: text, size: Buffer.byteLength(text) });
      },
    ],
    [
      "PUT workspace/file",
      ({ body, res }, d) => {
        const files = workspaceFiles(d, str(body.root) ?? "");
        const path = str(body.path) ?? "";
        const text = files?.get(path);
        if (!files || text === undefined) return fail(res, "not_found", "That file is not there any more.");
        if (typeof body.contents !== "string") return fail(res, "invalid", "contents must be text");
        if (body.sha && body.sha !== mockSha(text)) return fail(res, "conflict", "The file changed in the sandbox since you opened it.");
        files.set(path, body.contents);
        return json(res, 200, { sha: mockSha(body.contents), size: Buffer.byteLength(body.contents) });
      },
    ],
    [
      "GET pr",
      ({ url, res }, d) => {
        const pr = prOf(d.id, url.searchParams.get("url"));
        return pr ? json(res, 200, withStack(d.id, pr)) : fail(res, "not_found", "This worker has no pull request yet.");
      },
    ],
    [
      "POST pr/merge",
      ({ body, res }, d) => {
        const pr = prOf(d.id, body.url);
        if (!pr) return fail(res, "not_found", "This worker has no pull request yet.");
        if (pr.state !== "open") return fail(res, "conflict", "Pull Request is not mergeable");
        if (!stackMembers(d.id, pr.url).length && racy.delete(pr.url)) {
          Object.assign(pr, { mergeable: false, mergeableState: "dirty" });
          syncPrs(d.id);
          broadcast({ t: "subscriptions", dorkId: d.id });
          broadcast({ t: "dork", dorkId: d.id });
        }
        if (pr.mergeableState === "dirty") return fail(res, "conflict", "Pull Request is not mergeable");
        // A PR of a GitHub stack merges with every open PR below it, asynchronously (merge-async): queued now, merged a moment later.
        const members = stackMembers(d.id, pr.url);
        const mergeAll = (taken: PullRequestView[]) => {
          for (const p of taken) {
            Object.assign(p, { state: "merged", mergedAt: Date.now(), mergedBy: p.author, mergeableState: "unknown" });
            append(d.id, { type: "pr_merged", url: p.url, number: p.number });
          }
        };
        if (members.length) {
          const taken = members.slice(0, members.indexOf(pr) + 1).filter((p) => p.state === "open");
          // GitHub merges a stack bottom up and stops at the first PR it cannot merge.
          const lost = taken.find((p) => racy.has(p.url));
          if (lost) {
            racy.delete(lost.url);
            Object.assign(taken[0]!, { mergeable: false, mergeableState: "dirty" });
            syncPrs(d.id);
            broadcast({ t: "subscriptions", dorkId: d.id });
            broadcast({ t: "dork", dorkId: d.id });
          }
          if (taken.some((p) => p.mergeableState === "dirty")) return fail(res, "conflict", "GitHub could not merge: Pull request cannot be merged because it has a merge conflict.");
          later(tick * 25, () => {
            mergeAll(taken);
            simulateShip(d.id, pr);
            if (taken.some((p) => p.url === d.prUrl)) d.prState = "merged";
            syncPrs(d.id);
            broadcast({ t: "subscriptions", dorkId: d.id });
            broadcast({ t: "dork", dorkId: d.id });
            broadcast({ t: "dorks" });
          });
          return json(res, 200, { merged: false, queued: true });
        }
        mergeAll([pr]);
        simulateShip(d.id, pr);
        broadcast({ t: "subscriptions", dorkId: d.id });
        if (pr.url === d.prUrl) d.prState = "merged";
        syncPrs(d.id);
        // GitHub retargets PRs stacked on the merged branch to its base.
        for (const child of prs.get(d.id) ?? []) if (child.state === "open" && child.baseRef === pr.headRef) child.baseRef = pr.baseRef;
        broadcast({ t: "dork", dorkId: d.id });
        broadcast({ t: "dorks" });
        return json(res, 200, { merged: true, sha: "f".repeat(40), method: body.method });
      },
    ],
    [
      "POST pr/ready",
      ({ body, res }, d) => {
        const pr = prOf(d.id, body.url);
        if (!pr) return fail(res, "not_found", "This worker has no pull request yet.");
        if (pr.state !== "open") return fail(res, "conflict", "This pull request is no longer open.");
        pr.draft = false;
        if (pr.mergeableState === "draft") pr.mergeableState = "clean";
        broadcast({ t: "subscriptions", dorkId: d.id });
        broadcast({ t: "dork", dorkId: d.id });
        return json(res, 200, {});
      },
    ],
    [
      "POST pr/update-branch",
      ({ body, res }, d) => {
        const pr = prOf(d.id, body.url);
        if (!pr) return fail(res, "not_found", "This worker has no pull request yet.");
        if (pr.mergeableState === "behind") pr.mergeableState = "clean";
        broadcast({ t: "subscriptions", dorkId: d.id });
        return json(res, 200, {});
      },
    ],
    [
      "* subscriptions",
      ({ method, res }, d) =>
        json(
          res,
          200,
          method === "GET"
            ? (prs.get(d.id) ?? []).map((p) => ({
                repo: p.repo,
                number: p.number,
                url: p.url,
                title: p.title,
                headRef: p.headRef,
                baseRef: p.baseRef,
                headSha: p.headSha,
                ...(stacks.has(stackKey(d.id, p.url)) ? { stack: { number: stacks.get(stackKey(d.id, p.url))!, position: stackMembers(d.id, p.url).indexOf(p) + 1 } } : {}),
                source: "auto",
                status: p.state === "open" ? "active" : "ended",
                ci: "passing",
                review: "approved",
                mergeable: true,
                ciFixAttempts: 0,
                state: p.state,
                ...(p.state === "merged" && p.mergedAt ? { mergedAt: p.mergedAt } : {}),
                ...(p.state === "merged" && p.mergedBy ? { mergedBy: p.mergedBy.login } : {}),
              }))
            : {},
        ),
    ],
    ["* subscriptions/resume", ({ res }) => json(res, 200, {})],
    [
      // GitHub's webhook, stood in for: a pull request merged, closed or reopened somewhere else (on GitHub, by a worker). As on the
      // Worker while the chat's box sleeps, nothing is written to the transcript: only the PR's record changes and the feed says so.
      "POST pr/github",
      ({ body, res }, d) => {
        const pr = prOf(d.id, body.url);
        if (!pr) return fail(res, "not_found", "This worker has no pull request yet.");
        const state = body.state;
        if (state !== "merged" && state !== "closed" && state !== "open") return fail(res, "invalid", "state is merged, closed or open");
        if (pr.state === "merged" && state !== "merged") return fail(res, "conflict", "A merged pull request stays merged.");
        if (typeof body.headSha === "string") pr.headSha = body.headSha;
        Object.assign(
          pr,
          state === "merged"
            ? { state, mergedAt: Date.now(), mergedBy: { login: typeof body.by === "string" ? body.by : "octocat" }, mergeableState: "unknown" }
            : state === "closed"
              ? { state, closedAt: Date.now() }
              : { state, closedAt: undefined },
        );
        if (pr.url === d.prUrl) d.prState = pr.state;
        syncPrs(d.id);
        broadcast({ t: "subscriptions", dorkId: d.id });
        broadcast({ t: "dork", dorkId: d.id });
        broadcast({ t: "dorks" });
        return json(res, 200, { state: pr.state });
      },
    ],
    [
      "GET properties",
      ({ res }, d) =>
        json(res, 200, {
          workDir: d.repo ? (d.location === "local" ? `~/Library/Application Support/Dorks/boxes/local-${d.id.slice(0, 8)}/work/${d.repo}` : `~/work/${d.repo}`) : null,
          build: null,
          mcpServers: [
            { name: "dorks", transport: "stdio", builtIn: true, signedOut: false },
            { name: "linear", transport: "http", builtIn: false, signedOut: false },
            { name: "sentry", transport: "http", builtIn: false, signedOut: true },
          ],
        }),
    ],
  ]);

  const routeDork = (c: Ctx, m: RegExpExecArray) => {
    const d = dorks.get(decodeURIComponent(m[1]!));
    if (!d || d.deleting) return fail(c.res, "not_found", "No such worker.");
    const sub = m[2] ?? "";
    const local = /^local\/([^/]+)$/.exec(sub);
    if (local && c.method === "POST") return decideLocal(c, d, decodeURIComponent(local[1]!));
    const merge = /^merge-requests\/([^/]+)$/.exec(sub);
    if (merge && c.method === "POST") return decideMerge(c, d, decodeURIComponent(merge[1]!));
    const approval = /^approvals\/([^/]+)$/.exec(sub);
    if (approval && c.method === "POST") return decideApproval(c, d, decodeURIComponent(approval[1]!));
    const input = /^inputs\/([^/]+)$/.exec(sub);
    if (input && c.method === "POST") return answerInput(c, d, decodeURIComponent(input[1]!));
    const vault = /^vault-requests\/([^/]+)$/.exec(sub);
    if (vault && c.method === "POST") return decideVault(c, d, decodeURIComponent(vault[1]!));
    const queued = /^queue\/([^/]+)(\/send)?$/.exec(sub);
    if (queued) return takeQueued(c, d, decodeURIComponent(queued[1]!), !!queued[2]);
    const cm = /^comments(?:\/([^/]+)(\/replies)?)?$/.exec(sub);
    if (cm) return routeComments(c, d, cm[1] ? decodeURIComponent(cm[1]) : undefined, !!cm[2]);
    const handle = dorkRoutes.get(`${c.method} ${sub}`) ?? dorkRoutes.get(`* ${sub}`);
    if (!handle) return fail(c.res, "not_found", "Unknown route.");
    return handle(c, d);
  };

  // Preview comments (routeComments below).
  const comments = new Map<string, CommentView[]>();
  const commentText = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const newComment = (fields: Pick<CommentView, "parentId" | "author" | "body" | "anchor" | "port">): CommentView => ({
    id: randomUUID(),
    ...fields,
    resolvedAt: null,
    resolvedBy: null,
    createdAt: Date.now(),
    editedAt: null,
  });
  /** The mock agent's answer in a thread, a moment after the owner wrote in it, with the transcript card the real fold appends. */
  const agentAnswers = (d: MockDork, list: CommentView[], threadId: string, text: string) =>
    setTimeout(() => {
      if (!list.some((c) => c.id === threadId)) return;
      append(d.id, { type: "notify", kinds: [], prs: [], text, source: "preview" });
      list.push(newComment({ parentId: threadId, author: "agent", body: "On it. I'll update it and let you know here.", anchor: null, port: null }));
      broadcast({ t: "comments", dorkId: d.id });
    }, 1500);

  /** `GET|POST /api/dorks/:id/comments`: the threads, or a new one. */
  const routeThreads = ({ method, body, res }: Ctx, d: MockDork, list: CommentView[]) => {
    if (method === "GET") return json(res, 200, list);
    if (method !== "POST") return fail(res, "not_found", "Unknown route.");
    const text = commentText(body.body);
    if (!text) return fail(res, "invalid", "the comment is empty");
    // A light check (this file imports nothing at runtime); the real server parses it with `commentAnchor`.
    const a = body.anchor as CommentAnchor | undefined;
    const onImage = a?.kind === "image" && typeof a.image === "string" && typeof a.x === "number" && typeof a.y === "number";
    if (!a || (!onImage && (!["element", "text", "area"].includes(a.kind) || !("selector" in a) || typeof a.selector !== "string" || typeof a.path !== "string")))
      return fail(res, "invalid", "the comment needs an anchor on the page");
    const c = newComment({ parentId: null, author: "owner", body: text, anchor: a, port: !onImage && typeof body.port === "number" ? body.port : null });
    list.push(c);
    broadcast({ t: "comments", dorkId: d.id });
    agentAnswers(d, list, c.id, text);
    return json(res, 200, { id: c.id });
  };

  /** `POST …/comments/:cid/replies`, `PATCH|DELETE …/comments/:cid`. */
  const routeComment = ({ method, body, res }: Ctx, d: MockDork, list: CommentView[], c: CommentView, replies: boolean) => {
    if (replies && method === "POST") {
      const text = commentText(body.body);
      if (!text) return fail(res, "invalid", "the comment is empty");
      const r = newComment({ parentId: c.id, author: "owner", body: text, anchor: null, port: null });
      list.push(r);
      Object.assign(c, { resolvedAt: null, resolvedBy: null });
      agentAnswers(d, list, c.id, text);
      broadcast({ t: "comments", dorkId: d.id });
      return json(res, 200, { id: r.id });
    }
    if (!replies && method === "PATCH") {
      if (commentText(body.body)) Object.assign(c, { body: commentText(body.body), editedAt: Date.now() });
      if (typeof body.resolved === "boolean") Object.assign(c, body.resolved ? { resolvedAt: Date.now(), resolvedBy: "owner" } : { resolvedAt: null, resolvedBy: null });
    } else if (!replies && method === "DELETE")
      comments.set(
        d.id,
        list.filter((x) => x.id !== c.id && x.parentId !== c.id),
      );
    else return fail(res, "not_found", "Unknown route.");
    broadcast({ t: "comments", dorkId: d.id });
    return json(res, 200, {});
  };

  /**
   * Preview comments (services/comments.ts on the real server). The mock agent answers each new comment of the owner's in its
   * thread a moment later, so the bubbles and threads can be tried without a sandbox.
   */
  const routeComments = (c: Ctx, d: MockDork, commentId: string | undefined, replies: boolean) => {
    const list = comments.get(d.id) ?? [];
    comments.set(d.id, list);
    if (!commentId) return routeThreads(c, d, list);
    const found = list.find((x) => x.id === commentId);
    return found ? routeComment(c, d, list, found, replies) : fail(c.res, "not_found", "no such comment");
  };

  /** `DELETE /api/dorks/:id/queue/:qid` removes a queued message; `POST …/send` sends it now, stopping a running turn for it. */
  const takeQueued = ({ method, res }: Ctx, d: MockDork, qid: string, send: boolean) => {
    if (method !== (send ? "POST" : "DELETE")) return fail(res, "not_found", "Unknown route.");
    const item = d.queue?.find((q) => q.id === qid);
    if (!item) return fail(res, "not_found", "That message is no longer queued.");
    d.queue = d.queue!.filter((q) => q !== item);
    broadcast({ t: "dork", dorkId: d.id });
    if (send) {
      if (d.state === "working") append(d.id, { type: "turn_complete", durationMs: 0, outcome: "stopped" });
      startTurn(d.id, item.text);
    }
    return json(res, 200, {});
  };

  /** `POST /api/dorks/:id/inputs/:requestId`: the owner's values (kept nowhere: the mock only notes which fields were filled) or a dismissal. */
  const answerInput = ({ body, res }: Ctx, d: MockDork, requestId: string) => {
    const waiting = inputWaiting.get(requestId);
    if (!waiting || waiting.dorkId !== d.id) return fail(res, "conflict", "This request was already answered.");
    if (body.dismiss === true) waiting.answer(null);
    else {
      const values = (body.values ?? {}) as Record<string, unknown>;
      const names = waiting.names.filter((n) => typeof values[n] === "string" && values[n] !== "");
      if (names.length < waiting.names.length) return fail(res, "invalid", "Fill in every field.");
      const save = inputSaveChoice.safeParse(body.save);
      if (save.success) {
        // "Save to vault" on the form: a login or a secret, as the real server classifies it (vaultFromInput).
        const kind = names.length > 1 ? "login" : "secret";
        const item = addVaultItem(save.data.scope, kind, save.data.title ?? (kind === "login" ? "Page login" : "Cloudflare API token"));
        broadcast({ t: "settings" });
        waiting.answer(names);
        return json(res, 200, { saved: item.name });
      }
      waiting.answer(names);
    }
    return json(res, 200, {});
  };

  /** `POST /api/dorks/:id/vault-requests/:requestId`: Allow or Deny. Allow gives the session the items' references. */
  const decideVault = ({ body, res }: Ctx, d: MockDork, requestId: string) => {
    const waiting = vaultWaiting.get(requestId);
    if (!waiting || waiting.dorkId !== d.id) return fail(res, "conflict", "This request was already answered.");
    if (typeof body.allow !== "boolean") return fail(res, "invalid", "allow must be true or false");
    const refs = waiting.items.flatMap((i) => i.refs);
    for (const i of waiting.items) if (body.allow) vaultItems.set(i.id, { ...i, lastUsedAt: Date.now() });
    waiting.answer(body.allow ? refs : null);
    broadcast({ t: "settings" });
    return json(res, 200, body.allow ? { status: "allowed", refs } : { status: "denied" });
  };

  /** `GET/PUT /api/member-settings`, as the Worker answers them: hours from 0 (never) to 720, null back to the day. */
  const routeMemberSettings = ({ method, body, res }: Ctx) => {
    if (method === "PUT") {
      const h = body.autoResolveHours;
      if (h === null) memberSettings.autoResolveHours = 24;
      else if (typeof h !== "number" || !Number.isInteger(h) || h < 0 || h > 720) return fail(res, "invalid", "autoResolveHours must be a whole number from 0 to 720");
      else memberSettings.autoResolveHours = h;
    } else if (method !== "GET") return fail(res, "not_found", "Unknown route.");
    return json(res, 200, memberSettings);
  };

  /** The dictation routes as the Worker answers them, for the scripted provider: the key, a grant, and a plan recording's end. */
  const routeDictation = ({ method, body, res }: Ctx, what: string) => {
    const d = settings.dictation!;
    const plan = opts.dictation === "plan";
    if (what === "key" && method === "PUT") {
      if (typeof body.key !== "string") return fail(res, "invalid", "key is required");
      const connected = !!body.key.trim();
      settings.dictation = { provider: "mock", connected, via: connected ? "key" : plan ? "plan" : "none" };
      broadcast({ t: "settings" });
      return json(res, 200, settings.dictation);
    }
    if (what === "session" && method === "POST") {
      const now = Date.now();
      const grant = { provider: "mock", model: "mock", token: "mock", startBy: now + 60_000, languages: [] };
      if (d.connected) return json(res, 200, { ...grant, expiresAt: now + 11 * 60_000, via: "key" });
      if (!plan) return fail(res, "not_configured", "Connect a Google API key in Settings › Connections to dictate.");
      return json(res, 200, { ...grant, expiresAt: now + 5 * 60_000, via: "plan", maxSeconds: 300 });
    }
    // The Worker's one log line for a recording on the plan.
    if (what === "session/end" && method === "POST") {
      if (plan && !d.connected) console.log(`dictation: recording org=mock member=mock seconds=${Math.min(300, Math.max(0, Math.ceil(typeof body.seconds === "number" ? body.seconds : 300)))}`);
      return json(res, 200, { ok: true });
    }
    return fail(res, "not_found", "Unknown route.");
  };

  /** `GET/PUT/DELETE /api/roster` (docs/roster.md), as the Worker answers them. */
  const routeRoster = ({ method, body, res }: Ctx) => {
    const view = () => json(res, 200, rosterView(roster ?? defaultRoster(rosterConnected()), rosterConnected()));
    try {
      if (method === "PUT") roster = parseRoster(body);
      else if (method === "DELETE") roster = null;
      else if (method !== "GET") return fail(res, "not_found", "No such route.");
    } catch (e) {
      if (e instanceof RosterError) return fail(res, "invalid", e.message);
      throw e;
    }
    return view();
  };

  /** `GET/POST /api/vault`, `PATCH/DELETE /api/vault/:id` (docs/vault.md): no value is kept or returned. */
  const routeVault = ({ method, body, res }: Ctx, id?: string) => {
    if (!id && method === "GET") return json(res, 200, { items: [...vaultItems.values()].sort((a, b) => a.title.localeCompare(b.title)) });
    if (!id && method === "POST") {
      const kind = vaultKind.safeParse(body.kind);
      const scope = vaultScope.safeParse(body.scope);
      if (!kind.success || !scope.success || typeof body.title !== "string" || !body.title.trim()) return fail(res, "invalid", "scope, kind and title are required.");
      const item = addVaultItem(scope.data, kind.data, body.title.trim(), { url: typeof body.url === "string" ? body.url : null });
      broadcast({ t: "settings" });
      return json(res, 200, item);
    }
    const item = id ? vaultItems.get(id) : undefined;
    if (!item) return fail(res, "not_found", "No such vault item.");
    if (method === "PATCH") {
      const next = { ...item, ...(typeof body.title === "string" && body.title.trim() ? { title: body.title.trim() } : {}), updatedAt: Date.now() };
      vaultItems.set(item.id, next);
      broadcast({ t: "settings" });
      return json(res, 200, next);
    }
    if (method === "DELETE") {
      vaultItems.delete(item.id);
      broadcast({ t: "settings" });
      return json(res, 200, {});
    }
    return fail(res, "not_found", "No such route.");
  };

  const mergeRefusal = (pr: ReturnType<typeof prOf>) => {
    if (!pr) return undefined;
    if (pr.state !== "open") return `This pull request is ${pr.state === "merged" ? "already merged" : "closed"}.`;
    if (pr.mergeableState === "dirty") return "Pull Request is not mergeable";
    return undefined;
  };

  const applyMockMerge = (d: MockDork, pr: NonNullable<ReturnType<typeof prOf>>) => {
    Object.assign(pr, { state: "merged", mergedAt: Date.now(), mergedBy: { login: "You" }, mergeableState: "unknown" });
    if (pr.url === d.prUrl) d.prState = "merged";
    syncPrs(d.id);
    append(d.id, { type: "pr_merged", url: pr.url, number: pr.number });
    broadcast({ t: "subscriptions", dorkId: d.id });
    broadcast({ t: "dork", dorkId: d.id });
    broadcast({ t: "dorks" });
  };

  /** The wake-up the Worker sends the agent once a merge card is answered (the thread shows it as a bubble), and the turn it starts. */
  const wakeForMerge = (d: MockDork, pr: ReturnType<typeof prOf>, text: (label: string) => string, reply: string) => {
    const { repo, number } = pr ?? { repo: "octocat/hello-world", number: 1 };
    append(d.id, { type: "notify", kinds: [], prs: [{ repo, number }], text: text(`${repo}#${number}`), source: "merge" });
    const messageId = randomUUID();
    append(d.id, { type: "assistant_message", messageId, text: reply });
    append(d.id, { type: "turn_complete", durationMs: 2_000, outcome: "done", finalMessageId: messageId });
  };

  /** `POST /api/dorks/:id/merge-requests/:requestId`: Merge or Not now. The mock always merges cleanly. */
  const decideMerge = ({ body, res }: Ctx, d: MockDork, requestId: string) => {
    if (typeof body.merge !== "boolean") return fail(res, "invalid", "merge must be true or false");
    // Not now is not final: Merge on a dismissed card is still taken (another device may still show it), as on the Worker.
    const waiting = mergeWaiting.get(requestId);
    if (!waiting || waiting.dorkId !== d.id || (waiting.declined && !body.merge)) return fail(res, "conflict", "This request was already answered.");
    const pr = waiting.url ? prOf(d.id, waiting.url) : undefined;
    if (!body.merge) {
      waiting.declined = true;
      append(d.id, { type: "merge_decision", requestId, status: "declined" });
      wakeForMerge(d, pr, (label) => `The user chose not to merge ${label} for now. Leave it open.`, "Okay, I'll leave it open.");
      return json(res, 200, { status: "declined" });
    }
    mergeWaiting.delete(requestId);
    // The session's own PR merges as GitHub would have it: its record changes, so the panel, the row and every card for it follow.
    const refused = mergeRefusal(pr);
    if (refused && pr?.state !== "merged") {
      append(d.id, { type: "merge_decision", requestId, status: "failed", method: "squash", reason: refused });
      wakeForMerge(d, pr, (label) => `The user approved merging ${label}, but it did not merge: ${refused} Fix what that names, push, and ask again.`, "I'll fix that and ask again.");
      return json(res, 200, { status: "failed", reason: refused });
    }
    if (pr?.state === "open") applyMockMerge(d, pr);
    append(d.id, { type: "merge_decision", requestId, status: "merged", method: "squash" });
    wakeForMerge(d, pr, (label) => `The user approved: ${label} is merged (squash).`, `#${pr?.number ?? 1} is merged. I'll check it once it is live.`);
    return json(res, 200, { status: "merged" });
  };

  /** `POST /api/dorks/:id/approvals/:requestId`: Allow once, Always allow or Deny on a dork's self-change card. The mock applies nothing. */
  const decideApproval = ({ body, res }: Ctx, d: MockDork, requestId: string) => {
    const decision = body.decision;
    if (decision !== "once" && decision !== "always" && decision !== "deny") return fail(res, "invalid", 'decision is "once", "always" or "deny"');
    const status = decision === "deny" ? "denied" : decision === "always" ? "always" : "allowed";
    append(d.id, { type: "approval_decision", requestId, status });
    return json(res, 200, { status });
  };

  /** `POST /api/dorks/:id/local/:requestId`: the owner's answer to a session's first request to use the computer. */
  const decideLocal = ({ body, res }: Ctx, d: MockDork, requestId: string) => {
    const waiting = localWaiting.get(requestId);
    if (!waiting || waiting.dorkId !== d.id) return fail(res, "conflict", "This request was already answered.");
    const decision = body.decision;
    if (decision !== "session" && decision !== "always" && decision !== "deny") return fail(res, "invalid", "decision must be deny, session or always");
    if (decision === "session") localAllowed.set(d.id, Date.now());
    if (decision === "always") settings.localAlwaysAllow = true;
    waiting.answer(decision === "deny" ? null : decision);
    broadcast({ t: "settings" });
    return json(res, 200, {});
  };

  /** Applies a settings PUT; returns an error message when the body is rejected. */
  const saveSettings = (body: Record<string, unknown>, account?: string | null): string | null => {
    const a = settings.accounts;
    // A team member's own subscriptions (?account=personal).
    if (a && account === "personal") {
      if (typeof body.claudeToken === "string") a.own.claudeToken = body.claudeToken !== "";
      if (typeof body.devinCredentials === "string") a.own.devinReady = !!body.devinCredentials.trim();
      if (typeof body.antigravityToken === "string") {
        a.own.antigravityToken = body.antigravityToken !== "";
        a.own.antigravitySignIn = a.own.antigravityToken ? null : { state: "signed_out" };
      }
      syncAccounts();
      return null;
    }
    // Claude Code is each member's own: a team keeps no token (dorks-cloud settings.ts refuses one).
    if (a) delete body.claudeToken;
    if (typeof body.devinCredentials === "string") settings.devinReady = !!body.devinCredentials.trim();
    if (typeof body.antigravityToken === "string") {
      settings.antigravityToken = settings.antigravityReady = body.antigravityToken !== "";
      settings.antigravitySignIn = settings.antigravityToken ? null : { state: "signed_out" };
    }
    const set = (k: "boatKey" | "claudeToken") => {
      if (typeof body[k] === "string") settings[k] = body[k] !== "";
    };
    set("boatKey");
    set("claudeToken");
    if (typeof body.boatKey === "string") settings.boatSignIn = body.boatKey ? null : { state: "signed_out" };
    for (const k of ["boatOrg", "baseSnapshotId"] as const) if (typeof body[k] === "string") settings[k] = body[k] || null;
    if (typeof body.namespaceToken === "string" || typeof body.runcloudKey === "string")
      Object.assign(
        settings,
        runtimeKeys(typeof body.namespaceToken === "string" ? !!body.namespaceToken : !!settings.namespaceKey, typeof body.runcloudKey === "string" ? !!body.runcloudKey : !!settings.runcloudKey),
      );
    savePreferences(body);
    syncAccounts();
    return null;
  };

  /** The owner's plain preferences in a settings PUT: Code Mode and Always allow. */
  const savePreferences = (body: Record<string, unknown>) => {
    if (typeof body.claudeCodeMode === "boolean") settings.claudeCodeMode = body.claudeCodeMode;
    if (typeof body.localAlwaysAllow === "boolean") settings.localAlwaysAllow = body.localAlwaysAllow;
  };

  /** Fixed paths, keyed by `METHOD path`. */
  const routes = new Map<string, (c: Ctx) => void>([
    [
      "GET /api/dorks",
      ({ url, res }) => {
        const archived = url.searchParams.get("archived") === "true";
        const rows = [...dorks.values()].filter((d) => !d.deleting && d.archived === archived).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
        const primary = archived ? undefined : mockPrimary();
        return json(
          res,
          200,
          rows.slice(0, 200).map((d) => (d.id === primary ? { ...view(d), primary: true } : view(d))),
        );
      },
    ],
    ["POST /api/dorks", createDork],
    ["GET /api/settings", ({ res }) => json(res, 200, settings)],
    [
      "PUT /api/agent-accounts",
      ({ body, res }) => {
        const a = settings.accounts;
        if (!a) return fail(res, "invalid", "A personal workspace uses its own connections");
        if (body.codex === "shared" || body.codex === "personal") a.use.codex = body.codex;
        syncAccounts();
        broadcast({ t: "settings" });
        return json(res, 200, {});
      },
    ],
    [
      "PUT /api/settings",
      ({ body, res, url }) => {
        const error = saveSettings(body, url.searchParams.get("account"));
        if (error) return fail(res, "invalid", error);
        broadcast({ t: "settings" });
        // Like apps/server: a new Boat key starts the base-snapshot build when there is no snapshot yet.
        if (typeof body.boatKey === "string" && body.boatKey && !settings.baseSnapshotId && snap.state !== "building") startBuild();
        return json(res, 200, {});
      },
    ],
    ...(["namespace", "runcloud"] as const).map(
      (provider) =>
        [
          // Like the Worker's connect flow (docs/connect.md): the Mac approves in the browser, makes the token and saves it a few seconds later.
          `POST /api/connect/${provider}`,
          ({ res }: Ctx) => {
            const id = crypto.randomUUID();
            const flow = {
              id,
              provider,
              status: "waiting" as const,
              step: provider === "namespace" ? "Waiting for you to approve Namespace in your browser" : "Create an API key there, then paste it in Settings › Connections › iOS Simulators",
            };
            connects.set(id, flow);
            if (provider === "namespace") {
              const t = setTimeout(() => {
                timers.delete(t);
                connects.set(id, { id, provider, status: "done", step: "Connected" });
                Object.assign(settings, runtimeKeys(true, !!settings.runcloudKey));
                broadcast({ t: "settings" });
              }, 4000);
              timers.add(t);
            }
            return json(res, 200, flow);
          },
        ] as [string, (c: Ctx) => void],
    ),
    [
      // Like the Worker's Antigravity sign-in (`remote`), which the Mac app's companion finishes when Google redirects to localhost: Google's
      // page "approves" a few seconds after its link is handed out.
      "POST /api/antigravity/sign-in",
      ({ res }) => {
        if (settings.antigravityToken) return json(res, 200, { antigravitySignIn: null });
        settings.antigravitySignIn = { state: "signing_in", remote: true, url: "https://accounts.google.com/o/oauth2/auth?mock=1" };
        broadcast({ t: "settings" });
        const t = setTimeout(() => {
          timers.delete(t);
          Object.assign(settings, { antigravityToken: true, antigravityReady: true, antigravitySignIn: null, antigravityModels: MOCK_AGY_MODELS });
          broadcast({ t: "settings" });
        }, 3000);
        timers.add(t);
        return json(res, 200, { antigravitySignIn: settings.antigravitySignIn });
      },
    ],
    [
      // Like apps/server's Codex sign-in: OpenAI's page "approves" a few seconds after its link is handed out.
      "POST /api/codex/sign-in",
      ({ body, res }) => {
        if (settings.codexAccount) return json(res, 200, { codexSignIn: null });
        settings.codexSignIn = (body as { device?: boolean } | undefined)?.device
          ? { state: "signing_in", url: "https://auth.openai.com/codex/device", userCode: "MOCK-12345" }
          : { state: "signing_in", url: "https://auth.openai.com/oauth/authorize?mock=1" };
        broadcast({ t: "settings" });
        const t = setTimeout(() => {
          timers.delete(t);
          Object.assign(settings, { codexAccount: { email: "owner@example.com", plan: "plus" }, codexSignIn: null });
          broadcast({ t: "settings" });
        }, 3000);
        timers.add(t);
        return json(res, 200, { codexSignIn: settings.codexSignIn });
      },
    ],
    [
      "DELETE /api/boat/sign-in",
      ({ res }) => {
        if (settings.boatOAuth) Object.assign(settings, { boatKey: false, boatOAuth: { available: true, connected: false, keySaved: false } });
        broadcast({ t: "settings" });
        return json(res, 200, {});
      },
    ],
    [
      // Mock only (pnpm shots boat-revoked): a renewal of the Teams org's sign-in failed (still connected), then Boat refused it, as
      // the Worker's refresh records them (boatAuth.ts).
      "POST /api/boat/mock-failing",
      ({ res }) => {
        Object.assign(settings, {
          boatKey: true,
          boatOAuth: {
            available: true,
            connected: true,
            keySaved: false,
            revoked: null,
            lastFailure: { at: Date.now() - 2 * 60_000, reason: "Boat sign-in: HTTP 503: temporarily_unavailable: Boat is busy" },
          },
        });
        broadcast({ t: "settings" });
        return json(res, 200, {});
      },
    ],
    [
      "POST /api/boat/mock-revoked",
      ({ res }) => {
        const at = Date.now() - 7 * 60_000;
        Object.assign(settings, {
          boatKey: false,
          boatOAuth: {
            available: true,
            connected: false,
            keySaved: false,
            lastFailure: null,
            revoked: { at, reason: "Boat refused Dorks' sign-in (HTTP 400: invalid_grant: The refresh token is wrong, expired, used or revoked): connect Boat again" },
          },
        });
        broadcast({ t: "settings" });
        return json(res, 200, {});
      },
    ],
    [
      "DELETE /api/codex/sign-in",
      ({ res }) => {
        Object.assign(settings, { codexAccount: null, codexSignIn: { state: "signed_out" } });
        broadcast({ t: "settings" });
        return json(res, 200, {});
      },
    ],
    [
      // Like apps/server's Boat CLI sign-in: the browser sign-in "finishes" a few seconds after its link is handed out.
      "POST /api/boat/sign-in",
      ({ res }) => {
        if (settings.boatOAuth) {
          // Like the Worker's Sign in with Boat: Boat's consent page, then its callback a few seconds later.
          const t = setTimeout(() => {
            timers.delete(t);
            Object.assign(settings, { boatKey: true, boatOAuth: { available: true, connected: true, keySaved: false } });
            broadcast({ t: "settings" });
          }, 3000);
          timers.add(t);
          return json(res, 200, { boatSignIn: { state: "signing_in", url: "https://boat.dev/api/boat/oauth2/authorize?mock=1" } });
        }
        if (settings.boatKey) return json(res, 200, { boatSignIn: null });
        settings.boatSignIn = { state: "signing_in", url: "https://boat.dev/sign-in?mock=1", userCode: "MOCK-CODE", expiresAt: new Date(Date.now() + 600_000).toISOString() };
        broadcast({ t: "settings" });
        const t = setTimeout(() => {
          timers.delete(t);
          Object.assign(settings, { boatKey: true, boatSignIn: null });
          broadcast({ t: "settings" });
          if (!settings.baseSnapshotId && snap.state !== "building") startBuild();
        }, 3000);
        timers.add(t);
        return json(res, 200, { boatSignIn: settings.boatSignIn });
      },
    ],
    [
      "GET /api/sentry/projects",
      ({ res }) =>
        mcpServers.has("sentry")
          ? json(res, 200, {
              projects: ["api", "web", "worker"].map((slug) => ({ org: "acme", slug, name: slug, platform: slug === "web" ? "javascript-react" : "node" })),
            })
          : fail(res, "not_configured", "Connect Sentry in Plugins so its triggers can watch your projects."),
    ],
    [
      "GET /api/github/repos",
      ({ res }) =>
        json(
          res,
          200,
          settings.github.configured
            ? {
                login: "octocat",
                orgs: ["acme", "handlemotion"],
                repos: ["acme/demo", "handlemotion/dorks", "handlemotion/transitive", "octocat/hello-world", "acme/api", "handlemotion/site", "octocat/dotfiles", "acme/design-system"],
                auth: { state: "ok", source: "gh", missingScopes: [] },
              }
            : { login: null, orgs: [], repos: [], auth: { state: "not_connected", source: null, missingScopes: [] } },
        ),
    ],
    [
      "GET /api/usage",
      ({ res }) => {
        const now = Date.now();
        return json(res, 200, {
          ...(settings.claudeToken ? { claude: { session: { used: 0.07, resetsAt: now + 3 * 3600_000 }, weekly: { used: 0.26, resetsAt: now + 4 * 86400_000 } } } : {}),
          ...(settings.antigravityToken ? { google: { session: { used: 0.02, resetsAt: now + 4 * 3600_000 }, weekly: { used: 0.01, resetsAt: now + 7 * 86400_000 } } } : {}),
          ...(settings.namespaceKey || settings.runcloudKey ? { runtimes: mockRuntimeUsage(now, !!settings.namespaceKey, !!settings.runcloudKey) } : {}),
          ...(settings.boatKey
            ? {
                cloud: {
                  usedHours: 38.4,
                  includedHours: 555.56,
                  periodEnd: now + 29 * 86400_000,
                  sandboxes: { used: 3, limit: 100 },
                  startsHour: { used: 4, limit: 60 },
                  startsDay: { used: 21, limit: 200 },
                  walletDollars: 14.79,
                },
              }
            : {}),
        });
      },
    ],
    ["GET /api/snapshot", ({ res }) => json(res, 200, snapView())],
    [
      "POST /api/snapshot/build",
      ({ body, res }) => {
        if (body.force !== undefined && typeof body.force !== "boolean") return fail(res, "invalid", "force must be a boolean");
        if (!settings.boatKey) return fail(res, "not_configured", "Add your Boat API key first.");
        const current = snapView();
        if (snap.state === "building" || (!body.force && snap.state !== "failed" && snap.snapshot && current.managed && !current.stale)) return json(res, 202, current);
        startBuild();
        return json(res, 202, snapView());
      },
    ],
    ["GET /api/secrets", ({ res }) => json(res, 200, [...secrets.keys()].sort())],
    [
      "GET /api/skills",
      ({ res }) =>
        json(
          res,
          200,
          [...skills.values()].sort((a, b) => a.name.localeCompare(b.name)),
        ),
    ],
    [
      "POST /api/skills/resolve",
      ({ body, res }) => {
        const r = typeof body.source === "string" ? mockResolve(body.source) : null;
        return r ? json(res, 200, r) : fail(res, "invalid", "Paste a GitHub repository, like owner/repo, or an npx skills add command.");
      },
    ],
    [
      "POST /api/skills",
      ({ body, res }) => {
        const r = typeof body.source === "string" ? mockResolve(body.source) : null;
        if (!r) return fail(res, "invalid", "Paste a GitHub repository, like owner/repo, or an npx skills add command.");
        const want = Array.isArray(body.skills) ? (body.skills as string[]) : [];
        const pick = r.skills.filter((s) => want.includes(s.name) || (!want.length && r.skills.length === 1));
        if (!pick.length) return fail(res, "invalid", "Choose the skills to install.");
        for (const s of pick)
          skills.set(s.name, {
            name: s.name,
            description: s.description,
            source: { repo: r.repo, ref: null, path: s.path },
            sha: r.sha,
            url: `https://github.com/${r.repo}/tree/${r.sha}/${s.path}`,
            fileCount: s.fileCount,
            bytes: s.bytes,
            installedAt: skills.get(s.name)?.installedAt ?? Date.now(),
            updatedAt: Date.now(),
          });
        broadcast({ t: "settings" });
        return json(res, 200, { installed: pick.map((s) => s.name) });
      },
    ],
    // Production-like testing (dorks-cloud src/prodlike), only on a Teams org's server: a hosted copy, built, with this month's allowance.
    [
      "GET /api/prodlike/data",
      ({ res }) => (opts.me?.plan === "teams" ? json(res, 200, mockVerification(opts.verificationUsage)) : fail(res, "not_found", "Production-like testing is not on this server.")),
    ],
    // This computer's link to the relay (docs/mobile.md).
    ["GET /api/phone", ({ res }) => json(res, 200, phone)],
    // Link cards (apps/cloud linkCards.ts): what the Worker read from these pages; any other link is the fallback card.
    [
      "GET /api/links",
      async ({ url, res }) => {
        const asked = url.searchParams.get("url") ?? "";
        // A site's front page: its icon, kept as an image (the letter when the site cannot be reached).
        const site = MOCK_SITE_ICONS[asked];
        if (site) {
          if (!images.has(site.iconId)) {
            const got = await fetch(site.src, { signal: AbortSignal.timeout(3000) })
              .then(async (r) => (r.ok ? { type: r.headers.get("content-type") ?? "image/png", bytes: Buffer.from(await r.arrayBuffer()) } : undefined))
              .catch(() => undefined);
            images.set(site.iconId, got ?? { type: "image/svg+xml", bytes: mockLetterIcon(asked, site.fill) });
          }
          return json(res, 200, { ...mockFallbackCard(asked), iconId: site.iconId });
        }
        const card = MOCK_LINK_CARDS[asked];
        if (!card) return json(res, 200, mockFallbackCard(asked));
        // The picture as a chat image, fetched once (offline: the card shows without it).
        if (!images.has(card.imageId))
          await fetch(MOCK_LINK_IMAGES[card.imageId]!)
            .then(async (r) => r.ok && images.set(card.imageId, { type: r.headers.get("content-type") ?? "image/png", bytes: Buffer.from(await r.arrayBuffer()) }))
            .catch(() => {});
        return json(res, 200, card);
      },
    ],
    ["GET /api/me", ({ res }) => json(res, 200, { kind: "local", id: null, name: null, email: null, role: "owner", org: null, plan: null, serverOrg: null, ...opts.me } satisfies Me)],
    // Local access (docs/local-access.md): the switch; the fake agent asks when a prompt mentions "computer".
    ["GET /api/local-access", ({ res }) => json(res, 200, { enabled: localAccessEnabled })],
    [
      "PUT /api/local-access",
      ({ body, res }) => {
        if (typeof body.enabled !== "boolean") return fail(res, "invalid", "enabled must be a boolean");
        localAccessEnabled = body.enabled;
        if (!body.enabled) {
          localAllowed.clear();
          settings.localAlwaysAllow = false;
          for (const w of localWaiting.values()) w.answer(null);
        }
        broadcast({ t: "settings" });
        return json(res, 200, {});
      },
    ],
    [
      "GET /api/mcp-servers",
      ({ res }) =>
        json(
          res,
          200,
          [...mcpServers.values()].sort((a, b) => a.name.localeCompare(b.name)),
        ),
    ],
    // Builds are mocked only as far as the fake agent's machine change needs (`askMachine`); use `pnpm dev` for the real flow.
    ["GET /api/builds", ({ res }) => json(res, 200, [...builds.values()])],
  ]);

  const routeSecret = ({ method, body, res }: Ctx, name: string) => {
    if (method === "PUT") {
      if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(name)) return fail(res, "invalid", "Names are CAPS_WITH_UNDERSCORES.");
      secrets.set(name, str(body.value) ?? "");
      broadcast({ t: "settings" });
      return json(res, 200, {});
    }
    if (method === "DELETE") {
      secrets.delete(name);
      broadcast({ t: "settings" });
      return json(res, 200, {});
    }
    return fail(res, "not_found", "Unknown route.");
  };

  /** A remote server saved without headers stands in for one that asks for an OAuth sign-in. */
  const mockOAuth = (name: string, http: boolean, headers: string[]) => (http && !headers.length ? (mcpServers.get(name)?.oauth ?? "signed_out") : null);

  // A loose stand-in for services/mcpServers.ts: no values are kept, only the names the views show.
  const mockMcpView = (name: string, body: Ctx["body"], http: boolean): McpServerView => {
    const saved = mcpServers.get(name);
    const localOnly = typeof body.localOnly === "boolean" ? body.localOnly : saved?.localOnly;
    const keys = (v: unknown) => (v && typeof v === "object" ? Object.keys(v).sort() : []);
    const headerNames = http ? keys(body.headers) : [];
    return {
      name,
      transport: http ? "http" : "stdio",
      url: http ? (str(body.url) ?? null) : null,
      command: http ? null : (str(body.command) ?? null),
      args: !http && Array.isArray(body.args) ? body.args.map(String) : [],
      headerNames,
      envNames: http ? [] : keys(body.env),
      oauth: localOnly ? null : mockOAuth(name, http, headerNames),
      ...(localOnly ? { localOnly: true } : {}),
      createdAt: saved?.createdAt ?? Date.now(),
    };
  };

  const routeMcp = ({ method, body, res }: Ctx, name: string) => {
    if (method === "PUT") {
      if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || name === "dorks" || name === "computer") return fail(res, "invalid", "Pick another name.");
      const http = body.transport === "http";
      if (http ? !str(body.url) : !str(body.command)) return fail(res, "invalid", http ? "URL is required" : "command is required");
      const view = mockMcpView(name, body, http);
      mcpServers.set(name, view);
      broadcast({ t: "settings" });
      return json(res, 200, { oauth: view.oauth });
    }
    if (method === "DELETE") {
      mcpServers.delete(name);
      broadcast({ t: "settings" });
      return json(res, 200, {});
    }
    return fail(res, "not_found", "Unknown route.");
  };

  /** One build's routes, as far as the fake agent's machine change needs them: the build, its runs, approving its draft. */
  /** `PATCH /api/builds/:id`: the settings the Builds pages change in place (size, Grow on Demand, its largest size, the nightly rebuild). */
  const patchBuild = ({ body, res }: Ctx, build: BuildView | undefined) => {
    if (!build) return fail(res, "not_found", "Unknown route.");
    const size = (v: unknown) => (typeof v === "string" && (MACHINE_TYPES as readonly string[]).includes(v) ? (v as MachineType) : undefined);
    if (body.machineType !== undefined && !size(body.machineType)) return fail(res, "invalid", "machineType is not a size.");
    if (body.maxMachineType != null && !size(body.maxMachineType)) return fail(res, "invalid", "maxMachineType is not a size.");
    if (body.machineType !== undefined) build.machineType = size(body.machineType)!;
    if (typeof body.growOnDemand === "boolean") build.growOnDemand = body.growOnDemand;
    if (body.maxMachineType !== undefined) build.maxMachineType = body.maxMachineType === null ? null : size(body.maxMachineType)!;
    if (typeof body.autoRefresh === "boolean") build.autoRefresh = body.autoRefresh;
    // Screenshot scenarios only (build-drift): a lockfile merged since the image, with the automatic rebuild waiting or failed.
    if ((body.mockDrift === "waiting" || body.mockDrift === "failed") && build.image) {
      const now = Date.now();
      build.autoRefresh = true;
      build.image = { ...build.image, stale: true, staleReason: "pnpm-lock.yaml and Cargo.lock changed in 2 merged pull requests since this image was made." };
      build.autoRebuild =
        body.mockDrift === "waiting"
          ? { state: "waiting", at: now + 8 * 60_000, error: null }
          : { state: "failed", at: now + 52 * 60_000, error: "The automatic rebuild could not start: Boat is not connected. Connect it in Settings, then build again." };
    }
    if (typeof body.name === "string" && body.name.trim()) build.name = body.name.trim();
    build.rev += 1;
    build.updatedAt = Date.now();
    broadcast({ t: "builds" });
    broadcast({ t: "build", buildId: build.id });
    return json(res, 200, {});
  };

  /**
   * Two workers on the api build (Small) for Grow on Demand, with fixed ids: `mock-growing` is moving to Default right now (the chat's
   * quiet line), `mock-grown` already sits on Default after one grow and answers the machine usage. Nothing steps them on.
   */
  function seedGrowingWorkers() {
    if (!opts.builds) return;
    const now = Date.now();
    const make = (id: string, title: string, message: string) => {
      addDork({ repo: "acme/api", message, title, provider: "claude", buildId: "build-api" }, undefined, id);
      append(id, { type: "user_message", text: message });
      append(id, { type: "assistant_message", messageId: `${id}-m1`, text: "Running the full test suite now." });
      return dorks.get(id)!;
    };
    const growing = make("mock-growing", "Run the integration suite", "Run the whole integration suite and fix what fails.");
    append(growing.id, { type: "status", state: "working" });
    growing.machineSize = "small";
    growing.resizing = { direction: "grow", from: "small", to: "default", since: now };
    machines.set(growing.id, { size: "small", max: "default", usage: [{ size: "small", seconds: 41 * 60, dollars: 0.0123 }], resizes: [] });
    const grown = make("mock-grown", "Build the dashboard bundle", "Build the dashboard and check its size.");
    append(grown.id, { type: "status", state: "idle" });
    grown.machineSize = "default";
    machines.set(grown.id, {
      size: "default",
      max: "default",
      usage: [
        { size: "small", seconds: 41 * 60, dollars: 0.0123 },
        { size: "default", seconds: 12 * 60, dollars: 0.0072 },
      ],
      resizes: [{ at: now - 12 * 60_000, from: "small", to: "default", direction: "grow", reason: "low_memory", ok: true, ms: 9600 }],
    });
  }

  const routeBuild = (c: Ctx, path: string) => {
    const approve = /^\/api\/builds\/([^/]+)\/drafts\/([^/]+)\/approve$/.exec(path);
    if (approve && c.method === "POST") return approveMachine(c, decodeURIComponent(approve[1]!), decodeURIComponent(approve[2]!));
    const runs = /^\/api\/builds\/([^/]+)\/runs$/.exec(path);
    if (runs && c.method === "GET") return json(c.res, 200, buildRuns.get(decodeURIComponent(runs[1]!)) ?? []);
    const one = /^\/api\/builds\/([^/]+)$/.exec(path);
    if (one && c.method === "PATCH") return patchBuild(c, builds.get(decodeURIComponent(one[1]!)));
    const build = one && c.method === "GET" ? builds.get(decodeURIComponent(one[1]!)) : undefined;
    return build ? json(c.res, 200, build) : fail(c.res, "not_found", "Unknown route.");
  };

  /** Customize's per-name routes: MCP servers, their OAuth, and skills. */
  const routeCustomize = (c: Ctx, path: string) => {
    const vm = /^\/api\/vault(?:\/([^/]+))?$/.exec(path);
    if (vm) return routeVault(c, vm[1] && decodeURIComponent(vm[1]));
    if (path === "/api/roster") return routeRoster(c);
    if (path === "/api/member-settings") return routeMemberSettings(c);
    const dm = /^\/api\/dictation\/(key|session|session\/end)$/.exec(path);
    if (dm) return routeDictation(c, dm[1]!);
    const mo = /^\/api\/mcp-servers\/([^/]+)\/oauth$/.exec(path);
    if (mo) return routeMcpOAuth(c, decodeURIComponent(mo[1]!));
    const sk = /^\/api\/skills\/([^/]+)(\/update)?$/.exec(path);
    if (sk) return routeSkill(c, decodeURIComponent(sk[1]!), !!sk[2]);
    const mm = /^\/api\/mcp-servers\/([^/]+)$/.exec(path);
    if (mm) return routeMcp(c, decodeURIComponent(mm[1]!));
    return fail(c.res, "not_found", "Unknown route.");
  };

  const routeSkill = ({ method, res }: Ctx, name: string, update: boolean) => {
    if (!skills.has(name)) return fail(res, "not_found", "no such skill");
    if (update && method === "POST") return json(res, 200, { updated: false });
    if (update || method !== "DELETE") return fail(res, "not_found", "Unknown route.");
    skills.delete(name);
    broadcast({ t: "settings" });
    return json(res, 200, {});
  };

  const routeMcpOAuth = ({ method, res }: Ctx, name: string) => {
    const s = mcpServers.get(name);
    if (!s?.oauth) return fail(res, "invalid", `${name} does not ask for a sign-in.`);
    mcpServers.set(name, { ...s, oauth: method === "POST" ? "signed_in" : "signed_out" });
    broadcast({ t: "settings" });
    return json(res, 200, method === "POST" ? { url: `https://auth.example.com/authorize?mock=${name}` } : {});
  };

  // Shared images (the composer's attachments, a captured area of a preview): kept in memory, served without the token like the
  // real server's `GET /images/:id` (the id is the capability).
  const images = new Map<string, { type: string; bytes: Buffer }>();
  const serveImage = (res: ServerResponse, path: string) => {
    const img = images.get(decodeURIComponent(path.slice("/images/".length)));
    if (!img) return fail(res, "not_found", "No such image.");
    return void res.writeHead(200, { "content-type": img.type }).end(img.bytes);
  };
  /** A ship's screenshot of the live page: the newest image shared with this server, else a drawn settings page (an SVG). */
  const liveShot = () => {
    const newest = [...images.keys()].at(-1);
    if (newest) return newest;
    const id = randomUUID().replace(/-/g, "");
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="900" viewBox="0 0 1440 900"><rect width="1440" height="900" fill="#fafafa"/>' +
      '<rect width="1440" height="64" fill="#fff" stroke="#e5e5e5"/><text x="40" y="40" font-family="system-ui" font-size="22" font-weight="600" fill="#111">demo.pages.dev</text>' +
      '<text x="40" y="150" font-family="system-ui" font-size="40" font-weight="600" fill="#111">Settings</text>' +
      '<rect x="40" y="200" width="760" height="88" rx="12" fill="#fff" stroke="#e5e5e5"/><text x="72" y="252" font-family="system-ui" font-size="24" fill="#111">Email me a weekly summary</text>' +
      '<rect x="700" y="228" width="64" height="32" rx="16" fill="#10b981"/><circle cx="748" cy="244" r="12" fill="#fff"/></svg>';
    images.set(id, { type: "image/svg+xml", bytes: Buffer.from(svg) });
    return id;
  };
  const uploadImage = async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const id = randomUUID().replace(/-/g, ""); // 32 hex characters, like the real server's image ids
    images.set(id, { type: req.headers["content-type"] ?? "image/png", bytes: Buffer.concat(chunks) });
    return json(res, 200, { id });
  };
  /** The health check, `GET /images/:id` and Dorks Cloud's (no token), `POST /api/images` (with it); undefined for any other route. */
  const bearerOf = (req: IncomingMessage, url: URL) => /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? url.searchParams.get("access_token");

  const connectFlow = (method: string, path: string) => (method === "GET" ? connects.get(/^\/api\/connect\/([^/]+)$/.exec(path)?.[1] ?? "") : undefined);

  const routeImages = (req: IncomingMessage, res: ServerResponse, route: string, authorized: boolean, url: URL) => {
    // Dorks Cloud (mock-cloud.ts): another place's shared images need no token (outside /api like ours, the id is the capability).
    if (url.pathname.startsWith("/cloud/servers/") || url.pathname.startsWith("/cloud/orgs/") || (authorized && url.pathname.startsWith("/api/cloud")))
      return cloud.route(req, res, route.slice(0, route.indexOf(" ")), url.pathname, url.search).then((found) => found || fail(res, "not_found", "Unknown route."));
    if (route.endsWith(" /api/health")) return json(res, 200, { ok: true }) ?? true;
    if (route.startsWith("GET /images/")) return serveImage(res, route.slice("GET ".length)) ?? true;
    if (route === "POST /api/images" && authorized) return uploadImage(req, res);
    return undefined;
  };
  // Dorks Cloud (docs/mobile.md, "Desktop: Dorks Cloud"): its places are other mock servers, started the first time they are reached.
  const cloud = mockCloud({
    signedIn: opts.cloudSignedIn,
    verificationUsage: opts.verificationUsage,
    orgRuntime: opts.orgRuntime,
    json,
    fail,
    readBody,
    broadcast,
    thisMac: () => ({ id: phone.macId, name: phone.name }),
    startChild: (seed, me, verificationUsage) => startMockServer({ configured: true, tick, seed, me, verificationUsage }),
  });
  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://mock");
    const path = url.pathname;
    const method = req.method ?? "GET";
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "authorization, content-type, accept");
    res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    if (method === "OPTIONS") return void res.writeHead(204).end();
    const bearer = bearerOf(req, url);
    const image = routeImages(req, res, `${method} ${path}`, bearer === token, url);
    if (image) return image;
    if (bearer !== token) return fail(res, "forbidden", "The owner token was rejected.");
    if (path === "/api/live" && method === "GET") return openLive(req, res);

    const body = method === "GET" || method === "DELETE" ? {} : await readBody(req).catch(() => null);
    if (body === null) return fail(res, "invalid", "Invalid JSON.");
    const c: Ctx = { url, method, body, res };

    const handle = routes.get(`${method} ${path}`);
    if (handle) return handle(c);
    const flow = connectFlow(method, path);
    if (flow) return json(res, 200, flow);
    const automation = automations(method, path, body);
    if (automation) return "error" in automation ? fail(res, automation.error, automation.message) : json(res, automation.status, automation.body);
    const m =
      /^\/api\/dorks\/([^/]+)(?:\/(local\/[^/]+|inputs\/[^/]+|vault-requests\/[^/]+|merge-requests\/[^/]+|approvals\/[^/]+|messages|queue(?:\/[^/]+(?:\/send)?)?|interrupt|read|desktop|debug-id|machine|archive|primary|mode|model|codex-model|events|files|workspace(?:\/tree|\/file|\/changes)?|pr(?:\/merge|\/ready|\/update-branch|\/github)?|subscriptions(?:\/resume)?|properties|comments(?:\/[^/]+(?:\/replies)?)?))?$/.exec(
        path,
      );
    if (m) return routeDork(c, m);
    const sm = /^\/api\/secrets\/([^/]+)$/.exec(path);
    if (sm) return routeSecret(c, decodeURIComponent(sm[1]!));
    if (path.startsWith("/api/builds/")) return routeBuild(c, path);
    return routeCustomize(c, path);
  };

  seedGrowingWorkers();

  for (const s of opts.seed ?? []) {
    const id = addDork({ repo: s.repo, message: s.message, title: s.title, provider: "claude" });
    later(tick, () => startTurn(id, s.message));
  }

  const server: Server = createServer((req, res) => {
    const slow = opts.slow && opts.slow.path.test(new URL(req.url ?? "/", "http://mock").pathname) ? opts.slow.ms : 0;
    (slow ? new Promise((r) => setTimeout(r, slow)) : Promise.resolve())
      .then(() => route(req, res))
      .catch(() => {
        if (!res.headersSent) fail(res, "failed", "Something went wrong");
      });
  });
  await new Promise<void>((resolve) => server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://${opts.host ?? "127.0.0.1"}:${port}`,
    token,
    dorks,
    settings,
    secrets,
    append,
    rewrite,
    broadcast,
    snapshot: {
      status: snapView,
      failNextBuild(message) {
        failBuild = message;
      },
      newBridge() {
        snap.currentBundleId = `mock-bundle-${++bundle}`;
        broadcast({ t: "snapshot" });
      },
    },
    liveClients: () => live.size,
    dropLive() {
      for (const r of live) r.end();
      live.clear();
    },
    async close() {
      await cloud.close();
      for (const t of timers) clearTimeout(t);
      for (const r of live) r.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A pull request as GitHub would show it for the mock's scripted "open a PR" turn: a body with sections, a diff, comments, checks. */
function mockPullRequest(repo: string, number: number, title: string): PullRequestView {
  const now = Date.now();
  const author = { login: "handlemotion" };
  return {
    repo,
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title,
    body: "## Problem\n\nThe app reported `ready = false` even after setup finished, so the first run always waited for a timeout.\n\n## Approach\n\nFlip the flag once setup completes and cover it with a test.\n\n## Testing\n\n- `pnpm test` passes\n- Checked by hand in the desktop app",
    state: "open",
    draft: false,
    author,
    headRef: number === 7 ? "dorks/ready-flag" : `dorks/change-${number}`,
    baseRef: "main",
    headSha: "a".repeat(40),
    createdAt: now - 12 * 60_000,
    mergeable: true,
    mergeableState: "clean",
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    checks: { total: 3, passed: 3, failed: 0, pending: 0, skipped: 0, failing: [], runs: ["check", "test", "e2e"].map((name) => ({ name, outcome: "pass" as const })) },
    mergeMethods: ["squash", "merge", "rebase"],
    files: [
      {
        path: "src/index.ts",
        status: "modified",
        additions: 1,
        deletions: 1,
        patch: "--- a/src/index.ts\n+++ b/src/index.ts\n@@ -1,3 +1,3 @@\n import { setup } from './setup'\n-export const ready = false\n+export const ready = true\n export default setup\n",
      },
    ],
    comments: [
      {
        id: "c1",
        kind: "comment",
        author: { login: "octocat" },
        body: "Nice catch. Does this also fix the retry loop on wake?",
        url: `https://github.com/${repo}/pull/${number}#issuecomment-1`,
        createdAt: now - 8 * 60_000,
      },
      { id: "r1", kind: "review", author: { login: "octocat" }, body: "", reviewState: "APPROVED", url: `https://github.com/${repo}/pull/${number}#pullrequestreview-1`, createdAt: now - 5 * 60_000 },
    ],
  };
}

/** A Teams org's production-like testing in the mock: copies hosted by Dorks, one build with a production, refreshed nightly. */
function mockVerification(usage?: MockVerificationUsage): VerificationView {
  return {
    allowed: true,
    plan: "teams",
    mode: "hosted",
    neon: { connected: false, method: null, oauthAvailable: true, connectedAt: null },
    hosted: { available: true, region: "aws-us-east-2", projectId: "mock-neon", usage: null },
    productions: 1,
    refresh: { automationId: "a1", enabled: true, nextRunAt: Date.now() + 9 * 3_600_000, schedule: "Every night at 3:00" },
    sessionsWithBranches: 2,
    allowance: mockVerificationAllowance(usage, true),
  };
}

/** Settings' Mac worker and simulator keys and what they make available (dorks-cloud settings.ts runtimeConnections). */
/** What dorks-cloud says of a Mac whose setup Namespace refused (core describeNamespaceFailure): the token cannot run commands on it. */
const MOCK_MAC_NO_EXEC =
  'Namespace would not let Dorks run commands on the Mac (access denied (rid=0example0request0id0)): the token is missing the instance "exec" action. Connect a new token in Settings › Connections › Mac Workers (the page shows the command), then send a message to try again.';

function runtimeKeys(namespace: boolean, runcloud: boolean): Pick<Settings, "namespaceKey" | "runcloudKey" | "mac" | "simulators"> {
  return {
    namespaceKey: namespace,
    runcloudKey: runcloud,
    mac: namespace ? { available: true, billing: "byo" } : { available: false, billing: null, reason: "Connect Namespace in Settings › Connections to run Mac workers." },
    simulators: runcloud ? { available: true, billing: "byo" } : { available: false, billing: null, reason: "Connect Run Cloud in Settings › Connections to give Linux workers an iOS simulator." },
  };
}

/** Settings' `dictation` for each of the mock's states (MockOptions.dictation), as the Worker answers it. */
function mockDictation(state: MockOptions["dictation"]): DictationSettings {
  if (state === "plan") return { provider: "mock", connected: false, via: "plan" };
  if (state === "browser") return { provider: "google", connected: false, via: "none" };
  return state ? { provider: "mock", connected: true, via: "key" } : { provider: "mock", connected: false, via: "none" };
}

/** `GET /api/usage`'s runtimes: a month with some Mac minutes, one Mac awake now. */
function mockRuntimeUsage(now: number, mac: boolean, simulator: boolean): NonNullable<Usage["runtimes"]> {
  const d = new Date(now);
  const caps = { mac: { concurrent: 2, monthlyMinutes: 1200, maxMinutes: 180 }, simulator: { concurrent: 2, monthlyMinutes: 1200, maxMinutes: 60 } };
  return {
    since: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1),
    kinds: [
      {
        kind: "mac",
        billing: mac ? "byo" : null,
        minutes: mac ? 312 : 0,
        usd: mac ? 18.72 : 0,
        caps: caps.mac,
        active: mac ? [{ sessionId: "mock-mac", title: "Ship the iOS app", startedAt: now - 23 * 60_000, minutes: 23, usd: 1.38 }] : [],
      },
      { kind: "simulator", billing: simulator ? "byo" : null, minutes: simulator ? 46 : 0, usd: simulator ? 3.68 : 0, caps: caps.simulator, active: [] },
    ],
  };
}

/** A new dork's location as dorks-cloud reads it: Mac and Local, else Linux. */
const placeOf = (location: unknown): "cloud" | "mac" | "local" => (location === "local" || location === "mac" ? location : "cloud");
