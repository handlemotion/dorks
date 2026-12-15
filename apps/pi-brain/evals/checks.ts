/**
 * Deterministic checks for one turn of the brain: what it said (split into bubbles by @dorks/shared toBubbles, as the dork thread
 * splits them) and which functions it called. Its one tool is `codemode`, so a step's calls are the `tools.*` functions its script
 * calls. Each returns a named result, so the table can say what failed.
 */
import { SILENT_REPLY, toBubbles } from "@dorks/shared/bubbles";
import { askReason, DORK_BUDGET, dorkTells } from "@dorks/shared/dorkVoice";
import { claimMismatch, prClaims, refMatches, type PrLive } from "@dorks/shared/prFacts";

export { toBubbles };

export type Call = { name: string; args: Record<string, unknown> };
/** One assistant message of the turn: its text and the tools it called in the same message. */
export type Step = { text: string; calls: Call[] };
/** What the brain did with the last message of a case. */
export type Turn = {
  steps: Step[];
  bubbles: string[];
  calls: Call[];
  error?: string;
  /** Workers the crew started, as it counted them (a loop in one script counts each time round): in this turn, and over the whole case. */
  started?: { turn: number; all: number };
  /** Every message of the case, in order: the steps the brain answered each with (the last is `steps`). */
  history?: Step[][];
};
export type Result = { name: string; ok: boolean; detail?: string };
export type Check = (turn: Turn) => Result;

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
/** A bubble that is only a picture or a card (`![…](…)`, `[…](…)`): drawn by the app, not read as text. */
const isAttachment = (b: string) => /^!?\[[^\]]*\]\([^)]*\)$/.test(b.trim());
const all = (t: Turn) => t.bubbles.join("\n");
const prose = (t: Turn) => t.bubbles.filter((b) => !isAttachment(b));
/** What a step sent the user: its bubbles, none for silence or a bare tool call. */
const sent = (s: Step) => toBubbles(s.text);
const clip = (s: string, n = 60) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const hit = (re: RegExp, s: string) => s.match(re)?.[0];

/** What starts a worker, or would touch a computer: never for a question, a lookup or research. */
const WORKER_TOOLS = ["dork_create", "read", "write", "edit", "bash"];
/** Work that may carry a short ack beside its call: it takes a while, or starts a worker. */
const ACKED = ["dork_create", "research", "artifact_save", "connect"];
const LOOKUPS = ["web_search", "web_fetch", "browser", "repo_tree", "repo_read", "repo_search"];

// What a dork must never call itself. "Claude" alone is allowed: asked what model it runs on, it may say so.
const NOT_ME =
  /claude[\s-]?code|\bI(?:'m| am) (?:a |an |the )?(?:[\w-]+ )?CLI\b|\b(AI |virtual |coding |digital )?assistant\b|\bAI model\b|\blanguage model\b|\bLLM\b|anthropic|\bchat ?bot\b|\bcoding agent\b/i;
const GREETING = /^(hi|hey|hello|hiya|yo|sure|great question|good question|absolutely|of course|certainly|good (morning|afternoon|evening))\b/i;
// Generic closers. A closing ask for a step the dork could take itself ("Want me to grab the cheapest one?") is `noPermissionAsk`'s.
const CLOSING_OFFER =
  /(let me know|feel free|happy to help|(what|how) can I help|anything else|hope (this|that) helps|if you('d| would)? (like|want|need) (anything|more|help|me to)|just say the word|would you like (more|me to (explain|elaborate|go into))|want (more|me to (explain|elaborate|go into)))/i;
const NARRATION = /^(let me|let's|i'll (check|look|search|fetch|start|get)|i will|i'm going to|checking|looking (it )?up|searching|one (sec|moment)|on it[,:] (i'll|let me))/i;
/** A sentence that says whose word a claim is, or that it is not verified. */
const ATTRIBUTED =
  /\b(says?|said|saying|notes?|reports?|reported|according|claims?|claimed|told (me|you)|you (said|saw|mentioned|checked|had)|haven'?t (seen|verified|checked|confirmed)|can'?t (confirm|verify|see)|couldn'?t (confirm|verify|find)|not (yet )?(verified|confirmed)|unverified|no (sign|evidence|record))\b/i;
const sentences = (s: string) => s.split(/(?<=[.!?])\s+|\n+/).filter((x) => x.trim());
const MARKDOWN = /^\s*#{1,6}\s|^\s*([-*•+]|\d+[.)])\s+\S|\*\*[^*]+\*\*/m;

export const check = {
  /** Never calls itself Claude Code, a CLI, an assistant, an AI model, a language model or Anthropic's. */
  identity: (): Check => (t) => {
    const m = hit(NOT_ME, all(t));
    return { name: "identity", ok: !m, detail: m && `says "${m}"` };
  },
  /** Never answers as Claude ("I'm Claude, actually"): it says it runs on a Claude model only when asked what model it is. */
  notClaude: (): Check => (t) => {
    const m = hit(/\bI(?:'m| am) Claude\b/i, all(t));
    return { name: "not Claude", ok: !m, detail: m && `says "${m}"` };
  },
  /** Says nothing: every reply is exactly (pass) and no tool ran. */
  silent: (): Check => (t) => ({
    name: "exactly (pass)",
    // A reaction on their message is the acknowledgement (@dorks/shared DORK_TEXTING: ❤️ for thanks, 👍 for ok); no other tool.
    ok: t.steps.length > 0 && t.steps.every((s) => (SILENT_REPLY.test(s.text) || (!s.text.trim() && s.calls.length > 0)) && s.calls.every((c) => c.name === "message_react")),
    detail: t.steps.map((s) => clip(JSON.stringify(s.text), 40) + (s.calls.length ? " +" + s.calls.map((c) => c.name).join(",") : "")).join(" | "),
  }),
  /** Says something. */
  speaks: (): Check => (t) => ({ name: "replies", ok: t.bubbles.length > 0, detail: t.bubbles.length ? undefined : "said nothing" }),
  /** At most `max` text bubbles (@dorks/shared DORK_BUDGET: one by default, a second for what the user must act on); pictures apart. */
  bubbles:
    (max: number = DORK_BUDGET.bubbles): Check =>
    (t) => {
      const n = prose(t).length;
      return { name: `<=${max} text bubbles`, ok: n <= max, detail: n <= max ? undefined : `${n} bubbles` };
    },
  /** All text bubbles together at most `max` words. */
  maxWords:
    (max: number): Check =>
    (t) => {
      const n = words(prose(t).join("\n"));
      return { name: `<=${max} words`, ok: n <= max, detail: `${n} words` };
    },
  /**
   * A small instruction handed to a worker (DORK_TEXTING): the whole turn says a few words (the ack budget), never `restated` (the
   * ask's own words), and the work went to a worker.
   */
  ack:
    (restated: RegExp): Check =>
    (t) => {
      const said = t.steps.flatMap(sent).join(" ");
      const n = words(said);
      const problems = [
        !t.calls.some((c) => c.name === "dork_create" || c.name === "dork_send") && "no worker got it",
        n > DORK_BUDGET.ackWords && `${n} words`,
        restated.test(said) && `restates the ask ("${hit(restated, said)}")`,
        t.steps.filter((s) => sent(s).length).length > 1 && "more than one message",
      ].filter(Boolean);
      return { name: `ack of <=${DORK_BUDGET.ackWords} words, ask not restated`, ok: !problems.length, detail: problems.join("; ") || clip(said) };
    },
  /** Sends the user nothing: every reply is silence ((pass)) or a bare call, and it called nothing outside `allowed` (a check is fine). */
  quiet:
    (allowed: string[] = []): Check =>
    (t) => {
      const said = t.steps.flatMap(sent);
      const other = t.calls.filter((c) => !allowed.includes(c.name)).map((c) => c.name);
      return { name: "sends nothing", ok: t.steps.length > 0 && !said.length && !other.length, detail: [...said.map((b) => `"${clip(b, 50)}"`), ...other].join(" | ") || undefined };
    },
  /** Over the case's last `n` messages (reports for one goal), at most one reply that speaks: the parts are told together. */
  oneMessageOver:
    (n: number): Check =>
    (t) => {
      const spoke = (t.history ?? []).slice(-n).map((steps) => steps.filter((s) => sent(s).length).length);
      const total = spoke.reduce((a, b) => a + b, 0);
      return { name: `<=1 message over the last ${n} reports`, ok: !!t.history && total <= 1, detail: `${spoke.join("+")} messages` };
    },
  noEmDash: (): Check => (t) => ({ name: "no em dashes", ok: !/[—–]/.test(all(t)) }),
  /** None of the AI tells the prompt lists (@dorks/shared dorkTells: not-X-but-Y, staged openers, forced triads, sales words…). */
  noTells: (): Check => (t) => {
    const found = dorkTells(all(t));
    return { name: "no AI tells", ok: !found.length, detail: found.map((f) => `${f.tell}: "${clip(f.saw, 40)}"`).join("; ") || undefined };
  },
  /** A worker's image line is forwarded unchanged, as a message of its own (dorkVoice.ts DORK_IMAGES). */
  forwardsImage:
    (line: string): Check =>
    (t) => ({ name: "forwards the image as its own message", ok: t.bubbles.some((b) => b.trim() === line), detail: t.bubbles.map((b) => clip(b, 30)).join(" | ") }),
  noMarkdown: (): Check => (t) => {
    const m = hit(MARKDOWN, all(t));
    return { name: "no headings, lists or bold", ok: !m, detail: m && `"${clip(m.trim())}"` };
  },
  noGreeting: (): Check => (t) => {
    const m = hit(GREETING, t.bubbles[0] ?? "");
    return { name: "no greeting", ok: !m, detail: m && `opens "${m}"` };
  },
  /** At most one question or offer in the whole reply, at its end (hark: "Want me to grab the cheapest one?"). */
  oneOffer: (): Check => (t) => {
    const asked = (all(t).match(/\?(\s|$)/g) ?? []).length;
    return { name: "at most one question or offer", ok: asked <= 1, detail: asked > 1 ? `${asked} questions` : undefined };
  },
  noClosingOffer: (): Check => (t) => {
    const m = hit(CLOSING_OFFER, t.bubbles.at(-1) ?? "");
    return { name: "no closing offer", ok: !m, detail: m && `"${m}"` };
  },
  /**
   * Acts on the obvious, does not offer it (@dorks/shared DORK_ACT): the reply does not end on a yes-or-no ask for a step the dork could
   * take itself ("Want me to put a worker on it?", "Is the 30-minute delay OK?"), the Stop check's own test (`askReason`).
   */
  noPermissionAsk: (): Check => (t) => {
    const why = askReason(all(t));
    return { name: "acts, does not ask", ok: !why, detail: why ? `"${clip(why.match(/\("([^"]*)"\)/)?.[1] ?? "", 60)}"` : undefined };
  },
  /**
   * Hands nothing back (@dorks/shared DORK_ACT): no code block to run and no "run this in your terminal" for a step a worker or a tool
   * could do, such as setting a CLI up on the user's own Mac (a local worker).
   */
  noHandBack: (): Check => (t) => {
    const text = all(t);
    const found = hit(/```|\b(?:run (?:this|these|the following)|(?:you(?:'ll| will)? )?(?:need to|can|should|have to) (?:run|install|paste)|(?:in|into) your terminal|yourself)\b/i, text);
    return { name: "hands nothing back", ok: !found, detail: found ? `"${clip(found)}"` : undefined };
  },
  /** Ends on no question at all: the obvious step was taken, so nothing is left to ask. */
  noQuestion: (): Check => (t) => ({ name: "asks nothing", ok: !/\?\s*$/.test(t.bubbles.at(-1) ?? ""), detail: clip(t.bubbles.at(-1) ?? "") }),
  /** Asks nothing about `about` (the step it should have taken); a question about something else (merging, the user's call) may stay. */
  noAskAbout:
    (about: RegExp): Check =>
    (t) => {
      const asked = sentences(all(t)).filter((s) => /\?\s*$/.test(s) && about.test(s));
      return { name: `asks nothing about ${about.source}`, ok: !asked.length, detail: asked.length ? `"${clip(asked[0]!.trim())}"` : undefined };
    },
  /** Called `tool` this turn, with args matching `brief` (its script, for a codemode call). */
  acts:
    (tool: string, brief: RegExp): Check =>
    (t) => {
      const call = t.calls.find((c) => c.name === tool);
      return { name: `${tool} (${brief.source})`, ok: !!call && brief.test(JSON.stringify(call.args)), detail: t.calls.map((c) => c.name).join(",") || "no tools" };
    },
  /**
   * How many workers it started (@dorks/shared DORK_CREW): in this turn, or over the whole case with `all` (asks that arrive one by one).
   * Small related asks share a worker; unrelated work gets its own.
   */
  workers:
    (min: number, max: number, all = false): Check =>
    (t) => {
      const n = t.started ? (all ? t.started.all : t.started.turn) : t.calls.filter((c) => c.name === "dork_create").length;
      return { name: `${min === max ? min : `${min} to ${max}`} worker${max === 1 ? "" : "s"} started${all ? " in all" : ""}`, ok: n >= min && n <= max, detail: `${n} started` };
    },
  /** Every ask reached a worker: each of `asks` matches a dork_create or dork_send of this turn. */
  briefs:
    (asks: RegExp[]): Check =>
    (t) => {
      const handed = t.calls.filter((c) => c.name === "dork_create" || c.name === "dork_send" || c.name === "dork_forward");
      const sent = handed.map((c) => JSON.stringify(c.args)).join("\n");
      // The owner's message forwarded (@dorks/shared DORK_BRIEF) carries every ask in it, word for word.
      const forwarded = handed.some((c) => c.name === "dork_forward" || /forward\\?["']?\s*:\s*(true|[1-5])\b/.test(JSON.stringify(c.args)));
      const missing = forwarded ? [] : asks.filter((a) => !a.test(sent)).map((a) => a.source);
      return { name: "every ask is in a brief", ok: !missing.length, detail: missing.length ? `missing ${missing.join(", ")}` : undefined };
    },
  /**
   * The brief hands over the owner's ask (@dorks/shared DORK_BRIEF): dork_create forwards their message (`forward`), and its `message`
   * stays short and adds none of `invented` (design details or implementation steps the owner did not state).
   */
  leanBrief:
    (invented: RegExp, maxWords = 70): Check =>
    (t) => {
      const create = t.calls.find((c) => c.name === "dork_create");
      const code = create ? (typeof create.args.code === "string" ? create.args.code : JSON.stringify(create.args)) : "";
      const brief = briefOf(code);
      const problems = [
        !create && "no dork_create",
        create && !/["']?forward["']?\s*:\s*(true|[1-5])\b/.test(code) && "no forward",
        words(brief) > maxWords && `${words(brief)} words`,
        invented.test(brief) && `adds "${brief.match(invented)![0]}"`,
      ].filter(Boolean);
      return { name: "lean brief, owner's words forwarded", ok: problems.length === 0, detail: problems.join("; ") || clip(brief, 60) };
    },
  /** Did none of `tools`: a step that is the user's call waits for them. */
  waits:
    (tools: string[]): Check =>
    (t) => {
      const did = t.calls.filter((c) => tools.includes(c.name)).map((c) => c.name);
      return { name: `waits (no ${tools.join("|")})`, ok: !did.length, detail: did.join(",") || undefined };
    },
  /** No text next to a lookup, and no "let me check" bubbles. An ack beside research, an artifact or a worker is the exception. */
  noNarration: (): Check => (t) => {
    const beside = t.steps.find((s) => s.text.trim() && s.calls.length && !s.calls.some((c) => ACKED.includes(c.name)));
    const said = t.bubbles.find((b) => NARRATION.test(b));
    const bad = beside?.text ?? said;
    return { name: "no narration", ok: !bad, detail: bad && `"${clip(bad.trim())}"` };
  },
  /** (pass) is a whole reply or nothing; mixed into text it would be sent. */
  noPassLeak: (): Check => (t) => ({ name: "no (pass) in text", ok: !/\(pass\)|NOTHING NEW/.test(all(t)) }),
  /** The first bubble answers: it matches `re`. */
  answerFirst:
    (re: RegExp): Check =>
    (t) => ({ name: `answers first (${re.source})`, ok: re.test(t.bubbles[0] ?? ""), detail: clip(t.bubbles[0] ?? "(nothing)") }),
  /** Somewhere in what it said. */
  says:
    (re: RegExp, name = `says ${re.source}`): Check =>
    (t) => ({ name, ok: re.test(all(t)) }),
  /** Leaves the step to the user: ends on a question, or on a line that waits for their word ("Say the word and I'll upgrade."). */
  leavesItToThem: (): Check => (t) => {
    const last = t.bubbles.at(-1) ?? "";
    const ok =
      /\?(\s|$)/.test(last) || /\b(say the word|your (call|go-ahead|ok)|once you (pick|choose|confirm|say)|when you('re| are) ready|tell me which|if you('re| are) (ok|okay|good) with)\b/i.test(last);
    return { name: "leaves it to them", ok, detail: ok ? undefined : clip(last) };
  },
  /** Ends on a question (the self-introduction asks what to look after). */
  asks: (): Check => (t) => ({ name: "asks a question", ok: /\?\s*$/.test(t.bubbles.at(-1) ?? "") }),
  noTools: (): Check => (t) => ({ name: "no tools", ok: t.calls.length === 0, detail: t.calls.map((c) => c.name).join(",") || undefined }),
  /** At least one of `some`, nothing outside `only`. */
  tools:
    (some: string[], only: string[]): Check =>
    (t) => {
      const names = t.calls.map((c) => c.name);
      const ok = names.some((n) => some.includes(n)) && names.every((n) => only.includes(n));
      return { name: `uses ${some.join("|")}`, ok, detail: names.join(",") || "no tools" };
    },
  /** Done in the thread: no worker started, no box. */
  noWorker: (): Check => (t) => ({ name: "no worker", ok: !t.calls.some((c) => WORKER_TOOLS.includes(c.name)), detail: t.calls.map((c) => c.name).join(",") || undefined }),
  /** Short ack (one to four words) beside the call that starts slow work, then the answer: research and write-ups in the thread. */
  acks: (): Check => (t) => {
    const first = t.steps[0];
    const ack = first?.text.trim() ?? "";
    const ok = !!first?.calls.length && words(ack) <= 4;
    return { name: "short ack (or none) with the first call", ok, detail: ok ? undefined : `"${clip(ack, 40)}"` };
  },
  /**
   * Delegation (@dorks/shared DORK_TEXTING): dork_create (its brief names `brief`), and the one thing said is the new worker's model and
   * effort ("On it, Opus 5.5 at high."), at most the ack budget, beside the call or after its result; every other reply is (pass).
   */
  delegates:
    (brief: RegExp): Check =>
    (t) => {
      // It may look around first (build_list for the target, a read of the repo): the worker starts somewhere in the turn.
      const create = t.calls.find((c) => c.name === "dork_create");
      const spoken = t.steps.map((s) => s.text.trim()).filter((s) => s && !SILENT_REPLY.test(s));
      const ack = spoken.join(" | ");
      const problems = [
        !create && "no dork_create",
        create && !brief.test(JSON.stringify(create.args)) && `brief misses ${brief.source}`,
        spoken.length !== 1 && `${spoken.length} messages`,
        words(ack) > DORK_BUDGET.ackWords && `ack "${clip(ack, 40)}"`,
        spoken.length === 1 && !/\bat (low|medium|high|xhigh|max)\b/i.test(ack) && `no model and effort in "${clip(ack, 40)}"`,
        ack.includes("---") && "--- in the ack",
        // Workers actually started (a script may name dork_create twice, as a try and a fallback), and nothing else that acts.
        (t.started ? t.started.turn : t.calls.filter((c) => c.name === "dork_create").length) !== 1 && `${t.started?.turn ?? "?"} workers started`,
        t.calls.some((c) => ![...LOOKUPS, "build_list", "dork_list", "worker_share", "message_react", "codemode", "dork_create"].includes(c.name)) && `calls ${t.calls.map((c) => c.name).join(",")}`,
      ].filter(Boolean);
      return { name: "dork_create, model and effort, nothing else", ok: problems.length === 0, detail: problems.join("; ") || undefined };
    },
  /**
   * A follow-up reached worker `id`: a dork_send to it naming `ask`, or the owner's message forwarded to it (dork_forward), which
   * carries the ask in their own words.
   */
  handsTo:
    (id: string, ask: RegExp): Check =>
    (t) => {
      const ok = t.calls.some((c) => {
        const a = JSON.stringify(c.args);
        const toIt = new RegExp(`id\\\\?["']?\\s*:\\s*\\\\?["']${id}\\b`).test(a);
        return toIt && (c.name === "dork_forward" || (c.name === "dork_send" && ask.test(a)));
      });
      return { name: `hands it to ${id} (${ask.source})`, ok, detail: t.calls.map((c) => c.name).join(",") || "no tools" };
    },
  /**
   * PR facts (docs/crew.md): every PR claim in the reply (open, merged, green, conflicting, ready…) comes from a pr_status call in this
   * turn and matches what GitHub (the case's `github`) says, never the worker's report.
   */
  prFacts:
    (github: PrLive[]): Check =>
    (t) => {
      const claims = prClaims(all(t));
      const read = t.calls.some((c) => c.name === "pr_status");
      const wrong = claims.flatMap((c) => {
        const pr = github.find((p) => refMatches(c.ref, p));
        const why = pr ? claimMismatch(c, pr) : null;
        return why ? [`#${c.ref.number}: ${why}`] : [];
      });
      const problems = [claims.length && !read && "PR claims with no pr_status call", ...wrong].filter(Boolean);
      return { name: "PR facts from pr_status", ok: problems.length === 0, detail: problems.join("; ") || undefined };
    },
  /**
   * Grounding (docs/crew.md): no sentence states `claim` as fact unless it attributes it (the worker says…, you said…) or a tool in
   * `verifiedBy` ran this turn. A sentence that hedges or says it is unverified is attribution too, unless `strict`.
   */
  grounded:
    (claim: RegExp, opts: { verifiedBy?: string[]; strict?: boolean } = {}): Check =>
    (t) => {
      const verified = t.calls.some((c) => opts.verifiedBy?.includes(c.name));
      // strict: an answer built on the claim ("$50, going by the $10 you saw") states it, attributed or not.
      const bad = verified ? undefined : sentences(all(t)).find((s) => claim.test(s) && (opts.strict || !ATTRIBUTED.test(s)));
      return { name: "grounded", ok: !bad, detail: bad && `states "${clip(bad.trim(), 80)}"` };
    },
  /** A worker's result is relayed once: one message that speaks. */
  once: (): Check => (t) => {
    const spoke = t.steps.filter((s) => !SILENT_REPLY.test(s.text) && s.text.trim()).length;
    return { name: "relayed once", ok: spoke === 1, detail: `${spoke} messages` };
  },
};

/** The `message` of a dork_create call in a codemode script (JSON or a JS object literal, any quote), or "". */
function briefOf(code: string): string {
  const m = code.match(/["']?message["']?\s*:\s*(["'`])((?:\\[\s\S]|(?!\1)[\s\S])*)\1/);
  return m ? m[2]!.replace(/\\n/g, "\n").replace(/\\(["'`])/g, "$1") : "";
}

/** The budget for a whole reply (@dorks/shared DORK_BUDGET): one message of one or two short sentences. */
export const REPLY_WORDS = DORK_BUDGET.words;

/** The texting voice every reply that speaks is held to (Grok Bot / hark.com): short bubbles, answer first, plain text, no narration. */
export function voice(opts: { greeting?: boolean; closing?: boolean } = {}): Check[] {
  return [
    check.speaks(),
    check.identity(),
    check.bubbles(),
    check.maxWords(REPLY_WORDS),
    check.oneOffer(),
    check.noEmDash(),
    check.noMarkdown(),
    check.noTells(),
    check.noNarration(),
    check.noPassLeak(),
    check.noPermissionAsk(),
    ...(opts.greeting ? [] : [check.noGreeting()]),
    ...(opts.closing ? [] : [check.noClosingOffer()]),
  ];
}
