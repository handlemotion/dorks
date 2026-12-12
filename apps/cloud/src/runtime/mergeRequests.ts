// Asking to merge for cloud sessions (docs/autonomy.md, "Asking to merge"; the bridge op `merge` from the pr_merge_request tool).
// When one of its PRs is ready, the agent asks instead of stopping: the chat shows a Merge / Not now card, and Merge merges the head
// the agent asked about (pinned to that commit, so nothing pushed after the card appeared is merged unseen) with the repository's
// first allowed method, through the same path as the PR panel's Merge (src/runtime/pullRequest.ts mergePullRequest). The answer
// reaches the agent as its next turn (a notify command), so it carries on. When the owner tells the agent in the chat to merge a
// PR, the agent merges it itself with `gh pr merge` and asks nothing.
//
// The card and its outcome are the client events a Mac's dork writes (merge_request, merge_decision), sent as note commands
// (src/runtime/chatCards.ts); the web app answers through POST /v1/orgs/:org/api/dorks/:id/merge-requests/:requestId
// (src/runtime/appRoutes.ts). Any member of the workspace may answer, as any member may merge from the PR panel.
import { NOTIFY_TAG, type MergeMethod } from "@dorks/shared";
import { realtimeFromEnv } from "../realtime/index.ts";
import { sessionCard } from "./chatCards";
import type { RuntimeEnv } from "./env";
import { dispatch, type SessionRow } from "./lifecycle";
import { mergePullRequest, prRef, PrError, pullHead } from "./pullRequest";

export const MAX_NOTE_CHARS = 500;
/** A claim (`merging`) older than this was lost with its request (the isolate went away mid-merge): the card can be answered again. */
const CLAIM_LOST_MS = 2 * 60_000;

type Status = "pending" | "merging" | "merged" | "queued" | "declined" | "failed" | "replaced";
type Row = { id: string; session_id: string; org_id: string; repo: string; number: number; url: string; title: string; sha: string; status: Status };

export class MergeRequestError extends Error {
  readonly status: 400 | 404 | 409;
  constructor(
    readonly code: "invalid" | "not_found" | "conflict",
    message: string,
  ) {
    super(message);
    this.status = { invalid: 400, not_found: 404, conflict: 409 }[code] as MergeRequestError["status"];
  }
}

const label = (r: Pick<Row, "repo" | "number">) => `${r.repo}#${r.number}`;
const row = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from runtime_merge_requests where id = ?").bind(id).first<Row>();

async function publish(env: RuntimeEnv, r: Pick<Row, "org_id" | "session_id">) {
  try {
    await realtimeFromEnv(env)?.publishFeed(r.org_id, { t: "dork", dorkId: r.session_id });
  } catch (e) {
    console.error("merge: feed publish failed", e instanceof Error ? e.message : e);
  }
}

/** The card's outcome, once per request and status. */
async function decided(env: RuntimeEnv, r: Row, status: Exclude<Status, "pending" | "merging">, extra: { method?: MergeMethod; reason?: string } = {}) {
  await sessionCard(env, r.session_id, [{ type: "merge_decision", requestId: r.id, status, ...extra }], `merge|${r.id}|${status}`);
}

async function settle(env: RuntimeEnv, r: Row, status: Exclude<Status, "pending" | "merging">, by: string | null, extra: { method?: MergeMethod; reason?: string } = {}) {
  await env.DB.prepare("update runtime_merge_requests set status = ?, reason = ?, decided_at = ?, decided_by = coalesce(?, decided_by) where id = ?")
    .bind(status, extra.reason ?? null, Date.now(), by, r.id)
    .run();
  await decided(env, r, status, extra);
  await publish(env, r);
}

/**
 * The owner's answer, as the agent's next turn: a `notify` command, held while a turn runs and released at the turn boundary (as PR
 * notifications are), so the agent does not miss it as a side note of a running turn.
 */
async function tell(env: RuntimeEnv, r: Row, text: string) {
  const cid = `merge-${crypto.randomUUID().replaceAll("-", "")}`;
  const body = `<${NOTIFY_TAG} source="merge" prs="${label(r)}">${text}</${NOTIFY_TAG}>`;
  const prs = [{ repo: r.repo, number: r.number }];
  try {
    await dispatch(env, r.session_id, { t: "notify" }, { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text: body, kinds: [], prs }), by: "merge" } });
  } catch (e) {
    console.error("merge: could not tell the agent", e instanceof Error ? e.message : e);
  }
}

/** rpc merge {action: "request", url, note}: the agent asks to merge one of the PRs this session opened or follows. */
export async function mergeOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>) {
  if (args.action !== "request") throw new MergeRequestError("invalid", "unknown merge action");
  const note = args.note;
  if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE_CHARS)) throw new MergeRequestError("invalid", `note must be at most ${MAX_NOTE_CHARS} characters`);
  const text = typeof note === "string" ? note.trim() : "";
  let ref: { repo: string; number: number };
  try {
    ref = await prRef(env, s.id, typeof args.url === "string" ? args.url.replace(/\/$/, "") : null);
  } catch (e) {
    if (e instanceof PrError) throw new MergeRequestError("not_found", `${e.message} Subscribe to it with pr_subscribe, then ask again.`);
    throw e;
  }
  const pr = await pullHead(env, s.org_id, ref.repo, ref.number);
  if (pr.merged) throw new MergeRequestError("conflict", `${label(ref)} is already merged.`);
  if (pr.closed) throw new MergeRequestError("conflict", `${label(ref)} is closed.`);
  if (pr.draft) throw new MergeRequestError("conflict", `${label(ref)} is a draft. Mark it ready with \`gh pr ready\` first, then ask again.`);
  if (!pr.sha) throw new MergeRequestError("conflict", "GitHub did not say which commit the pull request is at.");
  // One card per PR: asking again (after a push, say) replaces the card still waiting, and one the owner dismissed (it could be opened again).
  const { results: old } = await env.DB.prepare("select * from runtime_merge_requests where session_id = ? and repo = ? and number = ? and status in ('pending', 'declined')")
    .bind(s.id, ref.repo, ref.number)
    .all<Row>();
  for (const o of old) await settle(env, o, "replaced", null);
  const id = crypto.randomUUID();
  const url = `https://github.com/${ref.repo}/pull/${ref.number}`;
  const r: Row = { id, session_id: s.id, org_id: s.org_id, repo: ref.repo, number: ref.number, url, title: pr.title, sha: pr.sha, status: "pending" };
  await env.DB.prepare("insert into runtime_merge_requests (id, session_id, org_id, repo, number, url, title, sha, note, status, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)")
    .bind(id, s.id, s.org_id, ref.repo, ref.number, url, pr.title, pr.sha, text || null, Date.now())
    .run();
  await sessionCard(
    env,
    s.id,
    [{ type: "merge_request", requestId: id, repo: ref.repo, number: ref.number, url, title: pr.title, sha: pr.sha, ...(text ? { note: text } : {}) }],
    `merge|${id}|request`,
  );
  await publish(env, r);
  return { requestId: id, status: "pending" };
}

/**
 * A member answers the card: `merge: true` merges the commit the agent asked about with the repository's first allowed method;
 * `false` declines. Either way the agent hears it as its next turn. Returns how it ended (`failed` carries GitHub's reason).
 */
export async function decideMerge(env: RuntimeEnv, s: SessionRow, requestId: string, merge: unknown, userId: string): Promise<{ status: Status; reason?: string }> {
  if (typeof merge !== "boolean") throw new MergeRequestError("invalid", "merge must be true or false");
  const r = await row(env, requestId);
  if (!r || r.session_id !== s.id) throw new MergeRequestError("not_found", "This request no longer exists.");
  // Claim it first, so a second click (or a second device) cannot merge twice. Not now is not final: the card collapses and can be
  // opened again, so a Merge on a declined request is taken as long as no newer card replaced it.
  const now = Date.now();
  const { meta } = await env.DB.prepare(
    "update runtime_merge_requests set status = ?, decided_at = ?, decided_by = ? where id = ? and (status = 'pending' or (? = 1 and status = 'declined') or (status = 'merging' and decided_at < ?))",
  )
    .bind(merge ? "merging" : "declined", now, userId, r.id, merge ? 1 : 0, now - CLAIM_LOST_MS)
    .run();
  if (meta.changes !== 1) throw new MergeRequestError("conflict", "This request was already answered.");
  if (!merge) {
    await decided(env, r, "declined");
    await publish(env, r);
    await tell(env, r, `The user chose not to merge ${label(r)} for now. Leave it open, and do not ask again unless something changes or they ask you to.`);
    return { status: "declined" };
  }
  let method: MergeMethod | undefined;
  try {
    method = (await pullHead(env, s.org_id, r.repo, r.number)).method;
    const out = await mergePullRequest(env, s.org_id, s.id, userId, method, r.sha, r.url);
    const status = out.merged ? "merged" : "queued";
    await settle(env, r, status, userId, { method });
    await tell(
      env,
      r,
      out.merged
        ? `The user approved: ${label(r)} is merged (${method}). Don't push to its branch again: follow-ups go in a new PR from the base branch. The server follows it to production and wakes you with a \`deployed\` or \`ship_failed\` event. Carry on with any other work you were asked to do; otherwise stop.`
        : `The user approved: ${label(r)} was handed to GitHub to merge (a merge queue, a stack, or auto-merge once the checks pass on the branch with the base brought in). You will hear when it lands. Carry on with any other work you were asked to do; otherwise stop.`,
    );
    return { status };
  } catch (e) {
    const reason = e instanceof PrError ? e.message : "Something went wrong while merging.";
    // Merged already (on GitHub, or by an earlier Merge that was cut off): that is what the user asked for.
    if (/already merged/i.test(reason)) {
      await settle(env, r, "merged", userId);
      return { status: "merged" };
    }
    await settle(env, r, "failed", userId, { ...(method ? { method } : {}), reason });
    await tell(
      env,
      r,
      `The user approved merging ${label(r)}, but it did not merge: ${reason} Fix what that names (pull in the base, resolve conflicts, get CI green, address the review), push, and ask again with pr_merge_request.`,
    );
    return { status: "failed", reason };
  }
}

/** A deleted session's requests (the destroy job). */
export async function deleteSessionMergeRequests(env: RuntimeEnv, sessionId: string) {
  await env.DB.prepare("delete from runtime_merge_requests where session_id = ?").bind(sessionId).run();
}
