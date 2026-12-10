import { claimMismatch, prClaims, prLiveLine, refArg, refMatches, type PrClaim, type PrLive } from "@dorks/shared";

// PR facts (docs/crew.md, "PR facts"): a coordinator states a PR's state, CI or mergeability only from the pr_status tool called this
// turn. The ledger keeps what pr_status answered this turn (the bridge sees every crew call go by: previews.ts); the Stop hook
// (hooks.ts) reads the final message's claims (@dorks/shared prFacts.ts) and sends back one that names a PR not read this turn, or
// that GitHub contradicts, with the live state. A failed live read lets the message through: a GitHub outage never traps a dork.

/** What pr_status answered this turn. */
export class PrFactsLedger {
  private seen = new Map<string, PrLive>();

  /** A new turn: nothing has been read in it yet. */
  reset() {
    this.seen.clear();
  }

  /** A crew call's result went by: keep it when it is pr_status's. */
  note(result: unknown) {
    const r = result && typeof result === "object" ? (result as { tool?: unknown; prs?: unknown }) : {};
    if (r.tool !== "pr_status" || !Array.isArray(r.prs)) return;
    for (const p of r.prs as PrLive[])
      // A cached answer (GitHub's hourly budget used up) is not a fresh read.
      if (p && typeof p.repo === "string" && typeof p.number === "number" && !p.stale) this.seen.set(`${p.repo.toLowerCase()}#${p.number}`, p);
  }

  checked(): PrLive[] {
    return [...this.seen.values()];
  }
}

export interface PrFactsDeps {
  /** PRs pr_status read this turn. */
  checked: () => PrLive[];
  /** Reads PRs now (pr_status through the backend): null when it could not (GitHub or the backend is down). */
  fetch: (refs: string[]) => Promise<PrLive[] | null>;
  /** Whether another live read this turn returned this PR (gh pr view, gh api, curl api.github.com, a fetch: grounding.ts). */
  readLive?: (ref: PrClaim["ref"]) => boolean;
}

const MAX_SHOWN = 8;

/**
 * Null when every PR claim in the message was read this turn and holds; else what to tell the dork, with GitHub's state of each PR it
 * got wrong or did not read. Claims about a PR the live read cannot find are let through (fail open).
 */
export async function prFactsReason(message: string, d: PrFactsDeps): Promise<string | null> {
  const claims = prClaims(message);
  if (!claims.length) return null;
  const checked = d.checked();
  const find = (ref: PrClaim["ref"], from: PrLive[]) => {
    const hits = from.filter((p) => refMatches(ref, p));
    return hits.length === 1 ? hits[0] : undefined;
  };
  const unread = [...new Map(claims.filter((c) => !find(c.ref, checked)).map((c) => [refArg(c.ref).toLowerCase(), refArg(c.ref)])).values()];
  const fetched = unread.length ? ((await d.fetch(unread).catch(() => null)) ?? []) : [];
  const wrong = new Map<string, { pr: PrLive; why: string[]; unread: boolean }>();
  for (const c of claims) {
    const read = find(c.ref, checked);
    const pr = read ?? find(c.ref, fetched);
    if (!pr || pr.stale) continue; // not read now, and GitHub could not say anything fresh: fail open
    const key = `${pr.repo.toLowerCase()}#${pr.number}`;
    const why = claimMismatch(c, pr);
    // Read this turn (pr_status, or gh or curl) and true now: fine. The fact the read returned is checked against GitHub now.
    if (!why && (read || d.readLive?.(c.ref))) continue;
    const entry = wrong.get(key) ?? { pr, why: [], unread: !read };
    if (why) entry.why.push(why);
    wrong.set(key, entry);
  }
  if (!wrong.size) return null;
  const lines = [...wrong.values()]
    .slice(0, MAX_SHOWN)
    .map((w) => `- ${prLiveLine(w.pr)}${w.why.length ? ` (${w.why.join("; ")})` : w.unread ? " (you did not read it with pr_status this turn)" : ""}`);
  return [
    "Your message states PR facts you did not read with pr_status this turn, or that GitHub contradicts. What GitHub says now:",
    ...lines,
    "Rewrite your final message from these facts only, and call pr_status for any other PR you mention. A worker's report or an earlier " +
      "dork_list is a claim, not a fact. If nothing in it is new to the user, reply with exactly (pass).",
  ].join("\n");
}
