import { DORK_BUDGET } from "@dorks/shared/dorkVoice";
import { WORKER_SAID, type PrClaim } from "@dorks/shared/prFacts";

// Grounding (docs/crew.md, "Grounding"): a coordinator states as fact only what it saw this turn. The bridge keeps what this turn
// read (TurnEvidence, fed every transcript line); when the turn ends, the Stop hook (hooks.ts) asks the small model beside the agent
// (agent.oneShot, the yapgate's path) once which of the final message's claims about the world nothing read this turn shows, and sends
// the message back once with that list. What a worker, a note or a crew event reported is a claim, never evidence: tool results are.
// PR state, CI and mergeability are checked without a model (pr-facts.ts). Any failure or timeout lets the message through.

/** One thing this turn read: a tool's result (evidence), or what another agent said (a claim). */
export interface TurnItem {
  tool: string;
  input: string;
  output: string;
  /** Said by a worker, a note, a crew event or an earlier answer: a claim, not evidence. */
  claim: boolean;
  error?: boolean;
  /** Images the result carried (a screenshot, a Read of an image file): the coordinator saw them; the small model gets only text. */
  images?: number;
}

/** Tools whose results are other agents' words: a worker's report, its transcript, its last message. pr_status is a live read. */
const RELAYS = /(?:^|__)(?:dork_read|send_message|SendMessage|TaskOutput|Agent|Task)$/;
/** Tools whose results mix what Dorks records (state, active-ago, live PR state: evidence) with the worker's own words (claims). */
const MIXED = /(?:^|__)dork_(?:list|get|wait)$/;
/** A command that reads GitHub live: gh pr view/checks/list, gh api, gh run, curl to api.github.com. */
const GITHUB_READ = /\bgh\s+(?:pr\s+(?:view|checks|list|status)|api|run\s+(?:view|list|watch))\b|api\.github\.com/;

const MAX_ITEMS = 80;
const MAX_INPUT = 400;

/** What this turn has read so far: reset when a turn starts, fed each line of the agent's transcript. */
export class TurnEvidence {
  private ask = "";
  private items: TurnItem[] = [];
  private calls = new Map<string, { name: string; input: string }>();

  /** A new turn: the message that started it (the user's, or a notification, which is a claim). */
  reset(ask: string, fromAgents: boolean) {
    this.calls.clear();
    this.items = fromAgents ? [{ tool: "incoming notification", input: "", output: ask, claim: true }] : [];
    this.ask = fromAgents ? "" : ask;
  }

  /** A message folded into the running turn (a notification mid-turn): a claim. */
  steered(text: string) {
    this.push({ tool: "incoming notification", input: "", output: text, claim: true });
  }

  /** One transcript line (Claude Code's stream-json, or the transcript other adapters build). */
  note(raw: unknown) {
    const m = raw as { type?: unknown; message?: { content?: unknown } } | null;
    const content = m?.message?.content;
    if (!Array.isArray(content)) return;
    for (const b of content as Record<string, unknown>[]) {
      if (m?.type === "assistant" && b?.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") this.calls.set(b.id, { name: b.name, input: inputText(b.input) });
      if (m?.type === "user" && b?.type === "tool_result" && typeof b.tool_use_id === "string") this.result(b);
    }
  }

  /** A tool's result: its call's evidence, claims or images. */
  private result(b: Record<string, unknown>) {
    const call = this.calls.get(b.tool_use_id as string);
    if (!call) return;
    this.calls.delete(b.tool_use_id as string);
    const output = resultText(b.content);
    const error = b.is_error === true;
    if (MIXED.test(call.name)) {
      for (const part of splitWorkerSaid(output)) this.push({ tool: call.name, input: call.input, ...part, error });
      return;
    }
    // Only images returned to the model count: a screenshot whose image was left out (too large) was not seen.
    const images = error ? 0 : imagesIn(b.content);
    this.push({ tool: call.name, input: call.input, output, claim: RELAYS.test(call.name), error, ...(images ? { images } : {}) });
  }

  snapshot(): { ask: string; items: TurnItem[] } {
    return { ask: this.ask, items: [...this.items] };
  }

  /** Whether a live GitHub read this turn returned something about this PR (gh pr view, gh api, curl api.github.com, a fetch). */
  readPr(ref: PrClaim["ref"]): boolean {
    const n = ref.number;
    const names = new RegExp(String.raw`(?:/pulls?/|#|\bpr\s+(?:view|checks)\s+|"number":\s*)${n}\b`, "i");
    const repo = ref.repo?.toLowerCase();
    return this.items.some((i) => {
      if (i.claim || i.error || !i.output.trim()) return false;
      const live = /(?:^|__)(?:Bash|WebFetch|web_fetch|fetch)$/i.test(i.tool) && (GITHUB_READ.test(i.input) || /github\.com/.test(i.input));
      if (!live) return false;
      const hay = (i.input + "\n" + i.output).toLowerCase();
      // The read must have returned this PR: its number in what came back, or a state answer to a command that named it.
      const returned = names.test(i.output) || (names.test(i.input) && /\b(?:state|merged|open|closed|success|failure|conclusion|pass|fail)\b/i.test(i.output));
      const sameRepo = !repo || hay.includes(repo) || !/(?:-R|--repo)\s|github\.com\/|repos\//.test(i.input);
      return returned && sameRepo;
    });
  }

  private push(item: TurnItem) {
    this.items.push(item);
    if (this.items.length > MAX_ITEMS) this.items.splice(0, this.items.length - MAX_ITEMS);
  }
}

/** A mixed crew result: the metadata Dorks records (evidence), then each <worker-said> block (a claim). */
export function splitWorkerSaid(output: string): { output: string; claim: boolean }[] {
  const said: string[] = [];
  const re = new RegExp(`${WORKER_SAID.open}([\\s\\S]*?)(?:${WORKER_SAID.close}|$)`, "g");
  const recorded = output.replace(re, (_, words: string) => (said.push(words), "[the worker's words, below]")).trim();
  return [...(recorded ? [{ output: recorded, claim: false }] : []), ...said.map((w) => ({ output: w, claim: true }))];
}

function inputText(v: unknown): string {
  if (typeof v === "string") return v.slice(0, MAX_INPUT);
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const key = ["command", "url", "file_path", "path", "query", "pattern"].find((k) => typeof o[k] === "string");
  if (!key) return JSON.stringify(v ?? "").slice(0, MAX_INPUT);
  // The call's other short settings ("width=390") say what it read, too.
  const extras = Object.entries(o)
    .filter(([k, x]) => k !== key && (typeof x === "number" || typeof x === "boolean" || (typeof x === "string" && x.length <= 80)))
    .map(([k, x]) => `${k}=${String(x)}`);
  return [o[key] as string, ...extras].join(" ").slice(0, MAX_INPUT);
}

/** Image blocks in a tool result (Claude's stream-json keeps them as {type: "image"}). */
function imagesIn(v: unknown): number {
  return Array.isArray(v) ? v.filter((b) => b && typeof b === "object" && (b as { type?: unknown }).type === "image").length : 0;
}

function resultText(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : "")).join("\n");
  return "";
}

/** The prompt's evidence budget: one call, a capped transcript. */
export const GROUNDING = { maxChars: 24_000, perItem: 3_000, minPerItem: 300, maxShown: 6, maxMessage: 6_000 } as const;

export function groundingPrompt(message: string, turn: { ask: string; items: TurnItem[] }): string {
  const per = Math.max(GROUNDING.minPerItem, Math.min(GROUNDING.perItem, Math.floor(GROUNDING.maxChars / Math.max(1, turn.items.length))));
  const shown = turn.items.map((it, i) => {
    const out = it.output.length > per ? it.output.slice(0, per) + " …(cut)" : it.output;
    const label = it.claim
      ? "CLAIM (another agent's words, not evidence)"
      : it.error
        ? "EVIDENCE (tool error)"
        : it.images
          ? `IMAGE (the coordinator looked at ${it.images === 1 ? "this image" : `these ${it.images} images`} this turn)`
          : "EVIDENCE (tool result)";
    return `<item n="${i + 1}" kind="${label}" tool="${it.tool}">${it.input ? `\n<input>${it.input}</input>` : ""}\n${out}\n</item>`;
  });
  return [
    "You check the final message an AI coordinator is about to send its user. It may state as fact only what it saw this turn.",
    "",
    "List each factual claim about the world in the message that no EVIDENCE item below supports: something done, merged, deployed, running,",
    "passing, fixed, sent, booked, saved, existing, a file's contents, a price or number, something working.",
    "",
    "Rules:",
    "- EVIDENCE items are tool results from this turn. A claim is supported only by what a result returned; a call having been made is not enough.",
    "- CLAIM items are what workers, notes, crew events or other agents said. They are never evidence: a claim that rests only on them is unsupported",
    '  unless the message attributes it plainly ("the worker says…", "according to the note…").',
    "- Not claims: questions, plans, what the coordinator will do next, opinions, hedged or attributed statements, what the user said,",
    '  and the coordinator\'s own actions ("I started a worker", "I asked it to…"), this turn or earlier.',
    "- Skip pull request state, CI status and mergeability: they are checked separately.",
    "- IMAGE items are images the coordinator looked at this turn (a screenshot, an image file it opened). You see only their text, not the",
    "  pixels: what the message says such an image shows (layout, spacing, colours, text on screen, something cut off or misplaced) is supported.",
    "- Paraphrase and rounding are fine. Flag only a claim with no support at all, or one the evidence contradicts. When unsure, do not flag.",
    "",
    'Reply with JSON only: {"unsupported":[{"claim":"<the words>","why":"<no evidence | contradicted: what the evidence says | only a worker\'s report>"}]}.',
    'Reply {"unsupported":[]} when every claim is supported.',
    "",
    ...(turn.ask ? ["<user_message>", turn.ask.slice(0, 2000), "</user_message>", ""] : []),
    "<turn>",
    shown.length ? shown.join("\n") : "(no tool results this turn)",
    "</turn>",
    "",
    "<message>",
    message.slice(0, GROUNDING.maxMessage),
    "</message>",
  ].join("\n");
}

export interface Unsupported {
  claim: string;
  why: string;
}

/** The small model's answer: the unsupported claims, or null when it gave nothing usable (which lets the message through). */
export function parseGrounding(raw: string | null | undefined): Unsupported[] | null {
  const s = (raw ?? "").trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(s.slice(start, end + 1)) as { unsupported?: unknown };
    if (!Array.isArray(v.unsupported)) return null;
    return v.unsupported
      .filter((u): u is { claim: string; why?: unknown } => !!u && typeof (u as { claim?: unknown }).claim === "string" && !!(u as { claim: string }).claim.trim())
      .map((u) => ({ claim: u.claim.trim().slice(0, 300), why: typeof u.why === "string" ? u.why.trim().slice(0, 200) : "no evidence" }));
  } catch {
    return null;
  }
}

export function groundingReason(found: Unsupported[]): string | null {
  if (!found.length) return null;
  return [
    "Your message states facts that nothing you read this turn shows:",
    ...found.slice(0, GROUNDING.maxShown).map((u) => `- "${u.claim}" (${u.why})`),
    "A worker's report, a note or an earlier answer is a claim, not evidence. For each: check it now (pr_status, a fetch, a re-read of " +
      "the file) and say what that returned; or leave it out, which is right for any detail the user does not need; or, only when it is " +
      'what the message is about, attribute it in a few words ("the worker says…"). Then rewrite your final message in full, no longer ' +
      `than it was and within ${DORK_BUDGET.words} words: the user reads only the rewrite, and an attribution added to every clause is noise.`,
  ].join("\n");
}

/** Crew calls that hand work to a worker, and the ones that only look around before doing so. */
const HANDS_OVER = /(?:^|__)dork_(?:create|send|forward)$/;
// A reaction (message_react) is the acknowledgement itself: a turn that forwards and reacts still only delegated.
const LOOKS_AROUND = /(?:^|__)(?:dork_list|build_list|repo_list|worker_share|message_react|ToolSearch)$/;
const REACTS = /(?:^|__)message_react$/;

/**
 * Whether a turn only handed the user's instruction to a worker: they wrote it, and every call was a hand-over or a look around before
 * one. Its final message is then an acknowledgement (@dorks/shared `brevityReason`, `ack`).
 */
export function onlyDelegated(turn: { ask: string; items: TurnItem[] }): boolean {
  return !!turn.ask && turn.items.some((i) => HANDS_OVER.test(i.tool) && !i.error) && turn.items.every((i) => !i.claim && (HANDS_OVER.test(i.tool) || LOOKS_AROUND.test(i.tool)));
}

/**
 * A turn that only handed the user's message to a worker and ended silent, `(pass)` or nothing, without a reaction: the user sees no
 * sign it landed. What to tell the dork, or null (a reaction, a message, or a turn that did more than hand over).
 */
export function unreactedReason(message: string, turn: { ask: string; items: TurnItem[] }): string | null {
  const silent = !message.trim() || message.trim() === "(pass)";
  if (!silent || !onlyDelegated(turn) || turn.items.some((i) => REACTS.test(i.tool) && !i.error)) return null;
  return "You handed the user's message to a worker and ended silent, so they see no sign it landed. React to their message " + "(message_react, 👍 or 👀) and reply with exactly (pass).";
}

/** One call to the small model; null on any failure, a timeout or an unusable answer: the message goes out. */
export async function groundingCheck(message: string, turn: { ask: string; items: TurnItem[] }, ask: (prompt: string) => Promise<string | null>): Promise<string | null> {
  if (!message.trim()) return null;
  const found = parseGrounding(await ask(groundingPrompt(message, turn)));
  return found ? groundingReason(found) : null;
}
