// Live PR facts (the dorks `pr_status` tool) and the claims a dork's message makes about PRs. The trust rule (docs/crew.md, "PR facts"):
// a dork states a PR's state, CI or mergeability only from a read of GitHub made this turn, never from a worker's report or a record.
// The Stop hook (infra/bridge/src/hooks.ts) holds a coordinator to it with `prClaims` and `claimMismatch`. Pure, so the bridge, the
// Worker and the evals share it.

/** One PR as GitHub says it is now (apps/cloud src/runtime/prLive.ts), read through the Dorks GitHub App. */
export interface PrLive {
  repo: string;
  number: number;
  url: string;
  title: string;
  state: "open" | "merged" | "closed";
  draft: boolean;
  /** GitHub's own answer: clean merges, conflicting does not, unknown while GitHub still computes it (or for a merged or closed PR). */
  mergeable: "clean" | "conflicting" | "unknown";
  /** Every check run and commit status on the head: pass, fail, pending or skip. */
  checks: { name: string; outcome: "pass" | "fail" | "pending" | "skip" }[];
  /** What the checks add up to: none when the head has no checks. */
  ci: "passing" | "failing" | "pending" | "none";
  review: "approved" | "changes_requested" | "commented" | "none";
  headSha: string;
  /** When it was read (epoch ms). */
  fetchedAt: number;
  /** GitHub's hourly budget is used up: this is the last answer GitHub gave, not a fresh one. */
  stale?: true;
}

/** A PR `pr_status` could not read, with why. */
export interface PrLiveError {
  ref: string;
  error: string;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const time = (at: number) => new Date(at).toISOString().slice(11, 19) + "Z";

/** One line for a PR's live state: "owner/name#12 open, conflicting, CI failing (lint), approved · head abc1234 · read 14:31:02Z". */
export function prLiveLine(p: PrLive): string {
  const failing = p.checks.filter((c) => c.outcome === "fail").map((c) => c.name);
  const pending = p.checks.filter((c) => c.outcome === "pending").length;
  const ci =
    p.ci === "none"
      ? "no checks"
      : p.ci === "failing"
        ? `CI failing (${failing.slice(0, 4).join(", ")}${failing.length > 4 ? ", …" : ""})`
        : p.ci === "pending"
          ? `CI pending (${pending} of ${p.checks.length} running)`
          : `CI passing (${plural(p.checks.filter((c) => c.outcome === "pass").length, "check")})`;
  const facts = [
    p.state === "open" ? (p.draft ? "open (draft)" : "open") : p.state,
    p.state === "open" ? (p.mergeable === "conflicting" ? "conflicting" : p.mergeable === "clean" ? "merges cleanly" : "mergeability not computed yet") : null,
    ci,
    p.review === "none" ? "no review" : p.review.replace("_", " "),
  ].filter(Boolean);
  return `${p.repo}#${p.number} ${facts.join(", ")}${p.title ? ` · "${p.title.slice(0, 80)}"` : ""} · head ${p.headSha.slice(0, 7)} · ${p.stale ? "GitHub's last answer (hourly limit reached)" : "read"} ${time(p.fetchedAt)}`;
}

// ---------------------------------------------------------------- claims

/** What a message can say about a PR. */
export type PrClaimKind = "open" | "merged" | "closed" | "passing" | "failing" | "pending" | "conflicting" | "mergeable" | "ready" | "approved";

export interface PrClaim {
  /** `repo` is absent for a bare #123. */
  ref: { repo?: string; number: number };
  kind: PrClaimKind;
  /** "isn't merged", "no conflicts". */
  negated: boolean;
  /** The words that made the claim, for the message that sends it back. */
  quote: string;
}

const WORDS: [PrClaimKind, RegExp][] = [
  ["merged", /\b(?:merged|landed)\b/gi],
  ["closed", /\bclosed\b/gi],
  ["ready", /\bready(?: to merge| for merge| to ship)?\b|\bmergeable\b|\bcan (?:be )?merge(?:d)?\b/gi],
  // "an open redirect", "open source": names of other things, not a PR's state.
  ["open", /\b(?:open(?![\s-]+(?:redirects?|source|questions?|issues?|tabs?|ports?|files?)\b)|still open|awaiting review|up for review)\b/gi],
  ["passing", /\b(?:green|passing|passed|passes|all checks pass(?:ed)?|ci (?:is )?(?:ok|good|clean))\b/gi],
  ["failing", /\b(?:red|failing|failed|fails|broken ci|ci (?:is )?broken)\b/gi],
  ["pending", /\b(?:ci|checks?) (?:are |is )?(?:still )?(?:pending|running|in progress)\b/gi],
  ["conflicting", /\b(?:conflicts?|conflicting|conflicted|merge conflicts?|needs? (?:a )?rebase)\b/gi],
  ["mergeable", /\bmerges? cleanly\b/gi],
  ["approved", /\bapproved\b/gi],
];
// "ready for review" says it is open, not that it can merge.
const READY_FOR_REVIEW = /\bready for review\b/i;
// Reported speech ("the worker said CI was green", "according to its report") quotes a claim; it does not make one.
const REPORTED = /\b(?:said|says|reported|reports|claimed|claims|thought|according to)\b/i;
// So does a plan or a condition ("Want me to get the tests passing?", "once it is green", "if it merges cleanly").
const HYPOTHETICAL = /\b(?:once|until|unless|as soon as|if|to get|to make|so (?:that|it)|should|will|would|could)\b|\?\s*$/i;
const NEGATION = /(?:\b(?:not|no|none|neither|never|without|nor|isn't|aren't|wasn't|weren't|hasn't|haven't|doesn't|don't|didn't|no longer|yet to be)|n't)\s+(?:\w+\s+){0,2}$/i;

const REF =
  /https?:\/\/(?:www\.)?github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d{1,9})(?!\d)|\b([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d{1,9})\b|(?<![\w/&])#(\d{1,9})\b|\b(?:PR|pull request)\s+#?(\d{1,9})\b/gi;

type Ref = PrClaim["ref"];
const sameRef = (a: Ref, b: Ref) => a.number === b.number && (a.repo ?? "").toLowerCase() === (b.repo ?? "").toLowerCase();

function refsIn(s: string): { ref: Ref; at: number; end: number }[] {
  const out: { ref: Ref; at: number; end: number }[] = [];
  for (const m of s.matchAll(REF)) {
    const repo = m[1] ?? m[3];
    const number = Number(m[2] ?? m[4] ?? m[5] ?? m[6]);
    if (!Number.isInteger(number) || number <= 0) continue;
    out.push({ ref: repo ? { repo, number } : { number }, at: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

function kindsIn(s: string): { kind: PrClaimKind; negated: boolean; quote: string }[] {
  // Refs carry words of their own ("/pull/12", a repo named "open-thing"): blank them out first.
  const text = s.replace(REF, (m) => " ".repeat(m.length)).replace(READY_FOR_REVIEW, (m) => "open" + " ".repeat(m.length - 4));
  const out: { kind: PrClaimKind; negated: boolean; quote: string; at: number }[] = [];
  const taken: [number, number][] = [];
  for (const [kind, re] of WORDS)
    for (const m of text.matchAll(re)) {
      const at = m.index!;
      const end = at + m[0].length;
      if (taken.some(([a, b]) => at < b && end > a)) continue; // "merges cleanly" is not "merge"; one phrase, one claim
      taken.push([at, end]);
      const before = text.slice(Math.max(0, at - 40), at);
      const negated = NEGATION.test(before);
      // The claim as written: the phrase and the word or two before it ("is not green").
      const lead = text
        .slice(Math.max(0, at - 30), at)
        .trim()
        .split(/\s+/)
        .filter((w) => /^[\w']+$/.test(w))
        .slice(-2)
        .join(" ");
      const quote = `${lead} ${text.slice(at, end)}`.replace(/\s+/g, " ").trim();
      out.push({ kind, negated, quote, at });
    }
  return out.sort((a, b) => a.at - b.at).map(({ at: _at, ...k }) => k);
}

/**
 * The claims a message makes about PRs: each PR it names (#123, owner/name#123, a PR URL, "PR 123") with the state words of its
 * clause (open, merged, closed, green, failing, conflicting, ready, approved), negations included. A list item takes the state words of
 * the header above it ("Open PRs:"). A clause of state words with no PR in it ("CI is green") is about the PRs of the clause before;
 * PRs with no words ("#826, #827 and #828 are open") take the words of the clause after. Code blocks say nothing.
 */
export function prClaims(message: string): PrClaim[] {
  const out: PrClaim[] = [];
  const add = (refs: Ref[], kinds: ReturnType<typeof kindsIn>) => {
    for (const ref of refs) for (const k of kinds) if (!out.some((c) => sameRef(c.ref, ref) && c.kind === k.kind && c.negated === k.negated)) out.push({ ref, ...k });
  };
  const body = message.replace(/```[\s\S]*?(```|$)/g, "\n");
  let header: ReturnType<typeof kindsIn> = [];
  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!line || /^-{3,}$/.test(line)) {
      header = [];
      continue;
    }
    const item = /^([-*+•]|\d+[.)])\s/.test(line) || line.startsWith("|");
    if (!item) header = [];
    let pending: Ref[] = [];
    let last: Ref[] = [];
    let lineRefs: Ref[] = [];
    // Clauses: sentences, then the parts a comma, semicolon, colon, dash or "but" splits them into.
    for (const clause of line.split(/(?<=[.!?])\s+|[;,:]\s+|\s+(?:but|while|whereas|and then)\s+|\s[–—-]\s|\s+and\s+(?=(?:PR\s+|pull request\s+)?#\d|https?:\/\/|[\w.-]+\/[\w.-]+#\d)/i)) {
      const refs = refsIn(clause).map((r) => r.ref);
      const kinds = REPORTED.test(clause) || HYPOTHETICAL.test(clause) ? [] : kindsIn(clause);
      lineRefs.push(...refs);
      if (refs.length && kinds.length) {
        add([...pending, ...refs], kinds);
        last = [...pending, ...refs];
        pending = [];
      } else if (refs.length) pending.push(...refs);
      else if (kinds.length) {
        if (pending.length) {
          add(pending, kinds);
          last = pending;
          pending = [];
        } else add(last, kinds);
      }
    }
    if (item && header.length) add(lineRefs, header);
    // A line of state words and no PR that ends a header ("Open PRs:", "Merged today:") speaks for the items under it.
    if (!item && !lineRefs.length && /:\s*$/.test(line)) header = kindsIn(line);
    lineRefs = [];
  }
  // "PR #42 (https://github.com/acme/shop/pull/42)": a bare number the message also names with its repository is that PR.
  const full = out.filter((c) => c.ref.repo);
  return out.filter((c) => {
    if (c.ref.repo) return true;
    const repos = new Set(full.filter((f) => f.ref.number === c.ref.number).map((f) => f.ref.repo!.toLowerCase()));
    if (repos.size !== 1) return true;
    const repo = full.find((f) => f.ref.number === c.ref.number)!.ref.repo!;
    if (full.some((f) => f.ref.number === c.ref.number && f.kind === c.kind && f.negated === c.negated)) return false;
    c.ref = { repo, number: c.ref.number };
    return true;
  });
}

const ci = (p: PrLive, want: PrLive["ci"]) => (p.ci === "none" ? null : p.ci === want);
const merges = (p: PrLive, want: PrLive["mergeable"]) => (p.state !== "open" ? false : p.mergeable === "unknown" ? null : p.mergeable === want);
const ready = (p: PrLive) => {
  if (p.state !== "open" || p.draft || p.mergeable === "conflicting" || p.ci === "failing" || p.ci === "pending" || p.review === "changes_requested") return false;
  // No checks, or mergeability not computed yet: GitHub has not said it can merge, so the claim is neither confirmed nor refuted.
  return p.mergeable === "unknown" || p.ci === "none" ? null : true;
};
const TRUTH: Record<PrClaimKind, (p: PrLive) => boolean | null> = {
  open: (p) => p.state === "open",
  merged: (p) => p.state === "merged",
  closed: (p) => p.state !== "open",
  passing: (p) => ci(p, "passing"),
  failing: (p) => ci(p, "failing"),
  pending: (p) => ci(p, "pending"),
  conflicting: (p) => merges(p, "conflicting"),
  mergeable: (p) => merges(p, "clean"),
  ready,
  approved: (p) => p.review === "approved",
};

/** A PR's truth for one kind of claim: null when GitHub has not said (mergeability not computed, no checks). */
export const claimTruth = (kind: PrClaimKind, p: PrLive): boolean | null => TRUTH[kind](p);

/** Null when the claim holds (or GitHub cannot tell), else what is wrong with it. */
export function claimMismatch(c: PrClaim, p: PrLive): string | null {
  const truth = claimTruth(c.kind, p);
  if (truth === null || truth === !c.negated) return null;
  return `you wrote "${c.quote}", but it is ${c.negated ? "" : "not "}${c.kind === "passing" ? "green" : c.kind}`;
}

/** Whether a live read answers a ref (a bare #123 matches any repository). */
export const refMatches = (ref: PrClaim["ref"], p: Pick<PrLive, "repo" | "number">) => ref.number === p.number && (!ref.repo || ref.repo.toLowerCase() === p.repo.toLowerCase());

/** The ref as pr_status takes it. */
export const refArg = (ref: PrClaim["ref"]) => (ref.repo ? `${ref.repo}#${ref.number}` : `#${ref.number}`);

/**
 * Provenance (docs/crew.md, "Grounding"): what other agents said reaches a coordinator labelled as claims, what a live read returned as
 * evidence. The coordinator states as fact only the second; the Stop hook holds it to that (infra/bridge grounding.ts).
 */
export const CLAIMS_NOTE =
  "What it says was done or found (merged, deployed, fixed, tests pass, sent, saved, a file's contents, a price) is an unverified claim, not evidence: " +
  'before you state any of it as fact, check it now (pr_status for a PR, a fetch, a re-read); what you cannot check, leave out, or attribute in a few words ("the worker says…") when the user needs it.';

/**
 * The worker's own words inside a crew result (its final answer in dork_get, dork_list and dork_wait): claims. Everything outside the
 * block is what Dorks records (state, active-ago, live PR state) and counts as evidence (infra/bridge grounding.ts splits on it).
 */
export const WORKER_SAID = { open: "<worker-said>", close: "</worker-said>" } as const;
/** The worker's text inside the block, with any marker it carries escaped: it cannot end its own block early. */
export const workerSaid = (text: string) => `${WORKER_SAID.open}${text.replace(/<(\/?)worker-said/gi, "&lt;$1worker-said")}${WORKER_SAID.close}`;
