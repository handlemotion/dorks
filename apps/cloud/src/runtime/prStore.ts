// D1 side of the PRs a cloud session follows (runtime_pr_subscriptions; the fields and their rules are in prState.ts).
import type { NotifyKind } from "@dorks/shared";
import { renderNotification } from "@dorks/core/notifyRender";
import { realtimeFromEnv } from "../realtime/index.ts";
import { sessionCard } from "./chatCards";
import type { RuntimeEnv } from "./env";
import { holdSessionEvent } from "./heldEvents";
import { dispatch } from "./lifecycle";
import { changed, nextState, prUrl, standingConflict, standingReady, transitionsOf, type PrPatch, type SubRow } from "./prState";
import { startShip } from "./ships";

/**
 * SQL that is true when subscription `s` wakes its agent: it leads the PR, or no live chat of its org does (the lead was archived or
 * unsubscribed), so nothing about the PR goes unheard. One chat leads each PR, as on the Mac (apps/server, electLeads): a worker owns
 * the PRs it opens, and its coordinator following one only watches it, hearing about it through the worker's reports.
 */
export const LEADS = `(s.lead = 1 or not exists (
  select 1 from runtime_pr_subscriptions o join runtime_sessions w on w.id = o.session_id
  where o.org_id = s.org_id and o.repo = s.repo and o.number = s.number and o.session_id != s.session_id and o.lead = 1
    and w.archived = 0 and w.deleting = 0))`;

/** Whether the session's subscription to the PR wakes its agent (LEADS). */
export async function leads(env: RuntimeEnv, sessionId: string, repo: string, number: number) {
  return !!(await env.DB.prepare(`select 1 from runtime_pr_subscriptions s where s.session_id = ? and s.repo = ? and s.number = ? and ${LEADS}`).bind(sessionId, repo, number).first());
}

async function recordPrEnd(env: RuntimeEnv, prev: SubRow, next: SubRow, now: number) {
  if (next.state === prev.state || (next.state !== "merged" && next.state !== "closed")) return;
  const url = prUrl(next.repo, next.number);
  if (next.state === "merged") {
    await sessionCard(env, next.session_id, [{ type: "pr_merged", url, number: next.number }], `pr_merged|${next.repo}#${next.number}`);
    const base = next.base_ref ? ` into ${next.base_ref}` : "";
    await holdPrEvent(
      env,
      next,
      `${next.repo}#${next.number} (${url}): PR #${next.number} was merged${base}. Don't push to this branch again; follow-ups go in a new PR from the default branch.`,
      "closed:merged",
      now,
    );
    return;
  }
  await holdPrEvent(env, next, `${next.repo}#${next.number} (${url}): PR #${next.number} was closed without merging.`, `closed:closed:${next.head_sha?.slice(0, 12) ?? ""}`, now);
}

/**
 * Applies a patch to the subscriptions of one PR: those of `orgId`'s sessions, or of the orgs linked to `installation` (a
 * webhook). Each session whose view changed gets its invalidations; one that sees the PR merge for the first time gets the
 * transcript's pr_merged card (once: the card's id is the PR's), and status-only moves (ready, merged, closed) are held quietly for
 * the agent's next wake instead of starting a turn. Actionable moves (conflict, base_changed) wake the agent. Returns the sessions
 * that changed.
 */
export async function applyPrPatch(env: RuntimeEnv, repo: string, number: number, patch: PrPatch, scope: { orgId: string } | { installation: number }, now = Date.now()) {
  const { results } = await (
    "orgId" in scope
      ? env.DB.prepare("select * from runtime_pr_subscriptions where repo = ? and number = ? and org_id = ?").bind(repo, number, scope.orgId)
      : env.DB.prepare(
          "select * from runtime_pr_subscriptions where repo = ? and number = ? and org_id in (select org_id from github_installations where installation_id = ? and suspended_at is null)",
        ).bind(repo, number, scope.installation)
  ).all<SubRow>();
  const touched: SubRow[] = [];
  for (const row of results) {
    const n = nextState(row, patch, now);
    const merged = { ...row, ...n };
    if (changed(row, n)) {
      await env.DB.prepare(
        "update runtime_pr_subscriptions set status = ?, state = ?, ci = ?, review = ?, mergeable = ?, title = ?, head_ref = ?, base_ref = ?, head_sha = ?, merged_at = ?, merged_by = ?, stack_number = ?, stack_position = ?, updated_at = ? where session_id = ? and repo = ? and number = ?",
      )
        .bind(
          n.status,
          n.state,
          n.ci,
          n.review,
          n.mergeable,
          n.title,
          n.head_ref,
          n.base_ref,
          n.head_sha,
          n.merged_at,
          n.merged_by ?? null,
          n.stack_number ?? null,
          n.stack_position ?? null,
          now,
          row.session_id,
          repo,
          number,
        )
        .run();
      touched.push(merged);
      await recordPrEnd(env, row, merged, now);
      // Conflicts and ready go out below, under their own keys, so a later read can offer them again without telling twice.
      const moved = transitionsOf(row, n, patch).filter((t) => t.kind !== "conflict" && t.kind !== "ready");
      if (moved.length) await notifySession(env, merged, moved, moved.map((t) => t.key).join(","));
    }
    // Told until heard: a conflict whose first notification did not reach the chat that leads the PR is offered on every read.
    const conflict = standingConflict(n);
    if (conflict) await notifySession(env, merged, [conflict], conflict.key);
    // Ready to merge is status-only: hold it quietly for the next wake instead of waking the agent to acknowledge it.
    const ready = standingReady(n, patch);
    if (ready) await holdPrEvent(env, merged, `${repo}#${number} (${prUrl(repo, number)}): ${ready.summary}`, ready.key, now);
    // A REST read can supply the merge SHA even after the panel has recorded the merge. The webhook uses the same insert.
    if ("orgId" in scope && patch.mergeSha && patch.baseRef) {
      await startShip(env, { sessionId: row.session_id, repo, number, title: n.title, baseRef: patch.baseRef, sha: patch.mergeSha, mergedAt: patch.mergedAt });
    }
  }
  await invalidate(env, touched);
  return touched;
}

/** Refresh the panel when conversation content changes without changing a subscription's summary. */
export async function publishPrActivity(env: RuntimeEnv, repo: string, number: number, installation: number) {
  const { results } = await env.DB.prepare(
    `select s.org_id, s.session_id from runtime_pr_subscriptions s join runtime_sessions r on r.id = s.session_id
     where s.repo = ? and s.number = ? and r.deleting = 0
       and exists (select 1 from github_installations g where g.installation_id = ? and g.org_id = s.org_id and g.suspended_at is null)`,
  )
    .bind(repo, number, installation)
    .all<{ org_id: string; session_id: string }>();
  await invalidate(env, results, false);
}

/** The org feed's invalidations for sessions whose PRs changed: their subscription list and the session (prState, prs). */
async function invalidate(env: RuntimeEnv, rows: { org_id: string; session_id: string }[], dorkChanged = true) {
  const rt = realtimeFromEnv(env);
  if (!rt) return;
  for (const key of new Set(rows.map((r) => r.org_id + "|" + r.session_id))) {
    const [orgId, dorkId] = key.split("|") as [string, string];
    try {
      await rt.publishFeed(orgId, { t: "subscriptions", dorkId });
      if (dorkChanged) await rt.publishFeed(orgId, { t: "dork", dorkId });
    } catch (e) {
      console.error("pr state: feed publish failed", e instanceof Error ? e.message.slice(0, 200) : e);
    }
  }
}

/** A session's subscriptions, oldest first (apps/server's order), each with whether it leads and, when it watches, the chat that leads. */
export async function sessionSubscriptions(env: RuntimeEnv, sessionId: string) {
  const { results } = await env.DB.prepare(
    `select s.*, case when ${LEADS} then 1 else 0 end as leading, l.id as lead_id, l.title as lead_title
     from runtime_pr_subscriptions s
     left join runtime_sessions l on l.id = (
       select o.session_id from runtime_pr_subscriptions o join runtime_sessions w on w.id = o.session_id
       where o.org_id = s.org_id and o.repo = s.repo and o.number = s.number and o.session_id != s.session_id and o.lead = 1
         and w.archived = 0 and w.deleting = 0
       limit 1)
     where s.session_id = ? order by s.created_at`,
  )
    .bind(sessionId)
    .all<SubRow>();
  return results;
}

/** Subscriptions of many sessions at once (the session list), by session. */
export async function subscriptionsBySession(env: RuntimeEnv, sessionIds: string[]) {
  const out = new Map<string, SubRow[]>();
  if (!sessionIds.length) return out;
  const { results } = await env.DB.prepare("select * from runtime_pr_subscriptions where session_id in (select value from json_each(?)) order by created_at")
    .bind(JSON.stringify(sessionIds))
    .all<SubRow>();
  for (const r of results) out.set(r.session_id, [...(out.get(r.session_id) ?? []), r]);
  return out;
}

/**
 * Wakes a session's agent about one PR: a notify command rendered as apps/server renders it (core notifyRender: the digest, then
 * what to do for each kind), and the notify input that wakes a sleeping box. The bridge writes it to the agent at the next turn
 * boundary. `key` makes the command id: the same key is one notification however many reads or redeliveries saw it. An archived or
 * deleted session hears nothing, and neither does one that only watches the PR (LEADS).
 */
export async function notifySession(env: RuntimeEnv, row: SubRow, items: { kind: NotifyKind; summary: string }[], key: string) {
  const live = await env.DB.prepare("select 1 from runtime_sessions where id = ? and archived = 0 and deleting = 0").bind(row.session_id).first();
  if (!live || !(await leads(env, row.session_id, row.repo, row.number))) return false;
  const n = renderNotification([
    {
      repo: row.repo,
      number: row.number,
      url: prUrl(row.repo, row.number),
      ...(row.title ? { title: row.title } : {}),
      ...(row.head_ref ? { headRef: row.head_ref } : {}),
      ...(row.base_ref ? { baseRef: row.base_ref } : {}),
      ciFixAttempts: 0,
      items,
    },
  ]);
  const cid = "gh-" + (await digest(`${row.session_id}|${row.repo}#${row.number}|${key}`));
  if (await env.DB.prepare("select 1 from runtime_command_outbox where cid = ?").bind(cid).first()) return false; // told already
  try {
    const r = await dispatch(
      env,
      row.session_id,
      { t: "notify" },
      { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text: n.text, kinds: n.kinds, prs: n.prs }), by: "github" } },
    );
    return !!r && !r.rejected;
  } catch (e) {
    console.error("pr: could not notify the agent", e instanceof Error ? e.message.slice(0, 200) : e);
    return false;
  }
}

/**
 * Records a status-only PR update for the leading session so it rides along on the next wake (`frame.held`) without waking an idle
 * worker to acknowledge it. Idempotent on `key`, including after delivery.
 */
export async function holdPrEvent(env: RuntimeEnv, row: SubRow, line: string, key: string, now = Date.now()) {
  const live = await env.DB.prepare("select 1 from runtime_sessions where id = ? and archived = 0 and deleting = 0").bind(row.session_id).first();
  if (!live || !(await leads(env, row.session_id, row.repo, row.number))) return false;
  const cid = "pr-" + (await digest(`${row.session_id}|${row.repo}#${row.number}|${key}`));
  try {
    return await holdSessionEvent(env, row.session_id, cid, line, now);
  } catch (e) {
    console.error("pr: could not hold PR update", e instanceof Error ? e.message.slice(0, 200) : e);
    return false;
  }
}

const digest = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .slice(0, 24)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
