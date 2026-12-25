// What a merge card in the chat shows (docs/autonomy.md, "Asking to merge"): the ask as the transcript recorded it, read against the
// pull request's live record. The transcript alone goes stale: a PR merged or closed on GitHub, from the PR panel, on another device or
// by a worker changes nothing in a card that only knows its own answer. Every client maps the two with this one function.
import type { Block } from "./client/fold.ts";
import type { PullRequestState } from "./pullRequest.ts";

/** The pull request as the server knows it now (a subscription's row: webhooks and reads keep it current). */
export interface LivePr {
  state: PullRequestState;
  headSha?: string;
  mergedAt?: number;
  /** Who merged it: a member's name for a merge made in Dorks, else the GitHub login. */
  mergedBy?: string;
}

/** The ask as the transcript has it (the fold's merge block). */
export interface MergeAsk {
  status: "pending" | "merged" | "queued" | "declined" | "failed" | "replaced";
  /** A newer card asks about the same pull request. */
  superseded?: boolean;
  reason?: string;
  decidedAt?: number;
}

export type MergeCardState =
  /** Not now / Merge. `reopened`: the owner said Not now, then opened the card again. */
  | { kind: "ask"; reopened: boolean }
  /** This device's Merge is on its way to GitHub. */
  | { kind: "merging" }
  /** GitHub has the merge (a merge queue, a stack, auto-merge once checks pass) and has not finished it. */
  | { kind: "queued" }
  | { kind: "merged"; at?: number; by?: string }
  | { kind: "closed" }
  /** Not now: collapsed, and it can be opened again. */
  | { kind: "dismissed" }
  /** A newer card asks about this pull request: this one asks nothing. */
  | { kind: "superseded" }
  | { kind: "failed"; reason?: string };

/**
 * The card's state. `pr`: the live record, absent when the chat no longer follows the pull request (the transcript's answer stands).
 * `ui`: what only this device knows (its Merge still in flight, a dismissed card opened again).
 *
 * A newer card for the same PR wins over everything: only one card speaks for a pull request. Then the PR itself: merged is final
 * however it happened, and a closed PR offers nothing until it is reopened, when a request still waiting asks again.
 */
export function mergeCardState(ask: MergeAsk, pr?: LivePr, ui: { merging?: boolean; reopened?: boolean } = {}): MergeCardState {
  if (ask.superseded || ask.status === "replaced") return { kind: "superseded" };
  if (ask.status === "merged" || pr?.state === "merged") {
    const at = pr?.mergedAt ?? ask.decidedAt;
    return { kind: "merged", ...(at ? { at } : {}), ...(pr?.mergedBy ? { by: pr.mergedBy } : {}) };
  }
  if (pr?.state === "closed") return { kind: "closed" };
  if (ui.merging) return { kind: "merging" };
  if (ask.status === "queued") return { kind: "queued" };
  if (ask.status === "failed") return { kind: "failed", ...(ask.reason ? { reason: ask.reason } : {}) };
  if (ask.status === "declined") return ui.reopened ? { kind: "ask", reopened: true } : { kind: "dismissed" };
  return { kind: "ask", reopened: false };
}

/**
 * The thread's blocks with each merge card's pull request read from `prs`, the chat's subscription list: one read for the whole
 * thread, so the card, the Needs action pill and anything else that asks "does this still wait?" see the same record. The same
 * array comes back when no card has a record, so nothing downstream redraws.
 */
export function withLivePrs(blocks: Block[], prs: readonly (Parameters<typeof livePrOf>[0] & { url: string })[] | undefined): Block[] {
  if (!prs?.length || !blocks.some((b) => b.kind === "merge")) return blocks;
  const byUrl = new Map(prs.map((p) => [p.url.toLowerCase(), p]));
  let touched = false;
  const out = blocks.map((b) => {
    const pr = b.kind === "merge" ? byUrl.get(b.url.toLowerCase()) : undefined;
    if (b.kind !== "merge" || !pr) return b;
    touched = true;
    return { ...b, pr: livePrOf(pr) };
  });
  return touched ? out : blocks;
}

/** The thread's blocks without the merge cards whose pull request merged or closed: the event that wakes the agent says it, in its own bubble. */
export function withoutFinishedMerges(blocks: Block[]): Block[] {
  const finished = (b: Block) => b.kind === "merge" && ["merged", "closed"].includes(mergeCardState(b, b.pr).kind);
  return blocks.some(finished) ? blocks.filter((b) => !finished(b)) : blocks;
}

/** Whether a merge card still waits on its owner: it asks, and nobody dismissed it. */
export const mergeWaits = (b: MergeAsk & { pr?: LivePr }) => b.status === "pending" && mergeCardState(b, b.pr).kind === "ask";

/** A subscription's row as the card's live record. */
export const livePrOf = (s: { state: PullRequestState; headSha?: string; mergedAt?: number; mergedBy?: string }): LivePr => ({
  state: s.state,
  ...(s.headSha ? { headSha: s.headSha } : {}),
  ...(s.mergedAt ? { mergedAt: s.mergedAt } : {}),
  ...(s.mergedBy ? { mergedBy: s.mergedBy } : {}),
});
