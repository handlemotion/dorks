// GitHub for cloud sessions: personal sessions use the workspace owner's GitHub authorization. A team session uses the authorization
// of the member it runs for (account_user_id, saved in their personal workspace), and asks them to authorize when they have none;
// only a session run for nobody (an automation's) uses an installation token and the App's bot. The PRs a session follows (subscribe_pr)
// turn the App's webhooks about them into notify commands for that session, as apps/server's poller does
// (handlemotion/dorks docs/autonomy.md).
import { waitUntil } from "cloudflare:workers";
import { getGithubBot, GithubAppError, installationFor, mintInstallationToken, type GithubAppEnv } from "../github/app";
import { CONNECT_GITHUB, gitCommitEnv, memberGrant, memberLogin, ownGrant, personalOwner } from "../github/member";
import { workspaceRole } from "../teams";
import type { RuntimeEnv } from "./env";
import { sendCommands, type SessionRow } from "./lifecycle";
import { realtimeFromEnv } from "../realtime/index.ts";
import { prPatchOf, prUrl, refreshOf, type PrPayload, type Refresh, type SubRow } from "./prState";
import { applyPrPatch, holdPrEvent, notifySession, publishPrActivity } from "./prStore";
import { PrError, refreshPr } from "./pullRequest";

export class GithubOpError extends Error {}

/**
 * A member connected their GitHub account: their sessions (the personal workspace's, and the team sessions run for them) pick up the
 * new identity at the next turn boundary. Sleeping sessions configure on wake.
 */
export async function reloadGithubIdentity(env: GithubAppEnv, orgId: string, userId: string) {
  if (!realtimeFromEnv(env)) return;
  const { results } = await env.DB.prepare(
    `insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at)
     select 'cfg-' || lower(hex(randomblob(16))), id, org_id, ?, 'worker', ? from runtime_sessions
     where (org_id = ? or account_user_id = ?) and deleting = 0 and archived = 0 and state in ('creating','waking','working','idle')
     returning cid`,
  )
    .bind(JSON.stringify({ t: "fetch_configure" }), Date.now(), orgId, userId)
    .all<{ cid: string }>();
  if (results.length)
    await sendCommands(
      env,
      results.map(({ cid }) => cid),
    );
}

/**
 * Git and gh use the same authorization, with its matching commit identity when it belongs to a user. A team session run for a member
 * is always that member (github_user_id, recorded at configure); token refreshes keep to it and never fall back to the bot. Only a
 * session run for nobody gets the bot.
 */
export async function sessionGithub(
  env: GithubAppEnv,
  s: SessionRow & { repo?: string | null },
  options: { configure?: boolean; authorEmail?: unknown } = {},
): Promise<{ token: string; commitEnv?: Record<string, string> }> {
  const row =
    s.repo === undefined || s.account_user_id === undefined
      ? await env.DB.prepare("select repo, account_user_id from runtime_sessions where id = ?").bind(s.id).first<{ repo: string | null; account_user_id: string | null }>()
      : { repo: s.repo, account_user_id: s.account_user_id };
  const repo = s.repo === undefined ? row?.repo : s.repo;
  const owner = await personalOwner(env, s.org_id);
  if (owner) {
    if (!repo && !(await memberLogin(env, s.org_id, owner))) return { token: "" };
    const reconfigure = () => new GithubAppError(412, "This worker needs to load your GitHub account. Wake the worker again to continue.");
    if (!options.configure && !s.github_user_id) throw reconfigure();
    if (repo && !(await installationFor(env, s.org_id, repo.split("/")[0]!))) throw new GithubAppError(404, "Connect the Dorks GitHub App to this repository first.");
    const grant = await memberGrant(env, s.org_id, owner);
    const commitEnv = gitCommitEnv(grant.profile);
    if (options.configure) {
      if (s.github_user_id !== grant.profile.id) await env.DB.prepare("update runtime_sessions set github_user_id = ? where id = ?").bind(grant.profile.id, s.id).run();
    } else if (s.github_user_id !== grant.profile.id || (options.authorEmail !== undefined && options.authorEmail !== commitEnv.GIT_AUTHOR_EMAIL)) {
      throw reconfigure();
    }
    return { token: grant.token, commitEnv };
  }
  // A team session without a repository (a nerd, a chat) runs gh as its member too, so a coordinator reads and merges PRs as they do;
  // with no member, or none with GitHub, it simply has no token (nothing to clone, so no reason to refuse it).
  if (!repo) return (await teamMemberGithub(env, s, null, row?.account_user_id ?? null, options)) ?? { token: "" };
  const member = await teamMemberGithub(env, s, repo, row?.account_user_id ?? null, options);
  if (member) return member;
  try {
    const { token } = await mintInstallationToken(env, s.org_id, repo, { wholeInstallation: true });
    const bot = options.configure ? await getGithubBot(env, token) : undefined;
    return { token, ...(bot ? { commitEnv: gitCommitEnv(bot) } : {}) };
  } catch (e) {
    if (e instanceof GithubAppError) throw new GithubOpError(e.message);
    throw e;
  }
}

/**
 * A team session run for a member (account_user_id): always their own GitHub authorization and commit identity, so its commits,
 * pushes and PRs are theirs. Never the App's bot: without an authorization the session asks them to connect GitHub (412), and a
 * repository they cannot push to is GitHub's refusal on push, not a reason to push as someone else. Null only for a session run for
 * nobody (an automation's), which uses the bot.
 *
 * Without a repository (repo null: a nerd, a chat) the same authorization, scoped the same, but never a refusal: null when the member
 * has none or left the workspace. A session configured before it had one recorded no identity, so its refreshes get the member's
 * token as is; its next configure records the identity.
 */
async function teamMemberGithub(
  env: GithubAppEnv,
  s: SessionRow,
  repo: string | null,
  userId: string | null,
  options: { configure?: boolean; authorEmail?: unknown },
): Promise<{ token: string; commitEnv: Record<string, string> } | null> {
  if (!userId) return null;
  const reconfigure = () => new GithubAppError(412, "This worker needs to load your GitHub account. Wake the worker again to continue.");
  if (!repo) {
    if (!(await workspaceRole(env, s.org_id, userId))) return null;
    const grant = await ownGrant(env, userId);
    if (!grant) return null;
    const commitEnv = gitCommitEnv(grant.profile);
    if (options.configure) {
      if (s.github_user_id !== grant.profile.id) await env.DB.prepare("update runtime_sessions set github_user_id = ? where id = ?").bind(grant.profile.id, s.id).run();
    } else if (s.github_user_id && s.github_user_id !== grant.profile.id) {
      throw reconfigure();
    }
    return { token: grant.token, commitEnv };
  }
  if (!options.configure && !s.github_user_id) throw reconfigure();
  if (!(await workspaceRole(env, s.org_id, userId))) throw new GithubAppError(412, "The member this worker runs for is no longer in this workspace.");
  if (!(await installationFor(env, s.org_id, repo.split("/")[0]!))) throw new GithubAppError(404, "Connect the Dorks GitHub App to this repository first.");
  const grant = await ownGrant(env, userId);
  if (!grant) throw new GithubAppError(412, CONNECT_GITHUB);
  const commitEnv = gitCommitEnv(grant.profile);
  if (options.configure) {
    if (s.github_user_id !== grant.profile.id) await env.DB.prepare("update runtime_sessions set github_user_id = ? where id = ?").bind(grant.profile.id, s.id).run();
  } else if (s.github_user_id !== grant.profile.id || (options.authorEmail !== undefined && options.authorEmail !== commitEnv.GIT_AUTHOR_EMAIL)) {
    throw reconfigure();
  }
  return { token: grant.token, commitEnv };
}

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const prArgs = (a: Record<string, unknown>) => {
  const repo = typeof a.repo === "string" && REPO.test(a.repo) ? a.repo.toLowerCase() : null;
  const number = typeof a.number === "number" && Number.isInteger(a.number) && a.number > 0 ? a.number : null;
  if (!repo || !number) throw new GithubOpError("repo (owner/name) and number are required");
  return { repo, number };
};

/** How long subscribe_pr waits for GitHub to mint the token that proves access: well inside the bridge's 10 s wait (infra/bridge/src/prs.ts). */
const ACCESS_CHECK_MS = 5_000;

/**
 * subscribe_pr {repo, number, source}: the session follows the PR until it closes (then its subscription stays, ended, with how
 * the PR ended) or the session goes. Only a repository the
 * org's App installation can reach: minting a token for it is the proof (GitHub refuses a repository outside the installation).
 * It answers once the subscription is recorded; the first read of the PR's state runs after the answer.
 */
export async function subscribePr(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>) {
  const { repo, number } = prArgs(a);
  try {
    await mintInstallationToken(env as GithubAppEnv, s.org_id, repo, { signal: AbortSignal.timeout(ACCESS_CHECK_MS) });
  } catch (e) {
    if (e instanceof GithubAppError) throw new GithubOpError("The Dorks GitHub App has no access to " + repo + " for this team: " + e.message);
    if (e instanceof Error && e.name === "TimeoutError") throw new GithubOpError("GitHub did not answer while checking that the Dorks GitHub App can reach " + repo + ". Subscribe again in a moment.");
    throw e;
  }
  const source = a.source === "agent" || a.source === "user" ? a.source : "auto";
  // One chat leads each PR (prStore.ts, LEADS). The chat that opened it (`auto`: the bridge saw its `gh pr create`) or asked to
  // take it over (`lead`) leads it, and the others following it become watchers. Anyone else leads only a PR no live chat leads.
  const take = a.lead === true || source === "auto";
  const lead =
    take ||
    !(await env.DB.prepare(
      `select 1 from runtime_pr_subscriptions o join runtime_sessions w on w.id = o.session_id
     where o.org_id = ? and o.repo = ? and o.number = ? and o.session_id != ? and o.lead = 1 and w.archived = 0 and w.deleting = 0`,
    )
      .bind(s.org_id, repo, number, s.id)
      .first());
  await env.DB.prepare(
    "insert into runtime_pr_subscriptions (session_id, org_id, repo, number, source, created_at, lead) values (?, ?, ?, ?, ?, ?, ?)" +
      " on conflict (session_id, repo, number) do update set lead = max(lead, excluded.lead)",
  )
    .bind(s.id, s.org_id, repo, number, source, Date.now(), lead ? 1 : 0)
    .run();
  if (take) await env.DB.prepare("update runtime_pr_subscriptions set lead = 0 where org_id = ? and repo = ? and number = ? and session_id != ?").bind(s.org_id, repo, number, s.id).run();
  // The merge webhook may have arrived before this subscription. Read the current state after answering: those reads go through the
  // installation's gate (a token mint, then up to 10 s per read), so waiting on them could outlast the bridge's wait while the
  // subscription itself is already saved. The recorded state reaches the bridge as a `subscriptions` feed update (prStore.ts).
  waitUntil(
    refreshPr(env, s.org_id, repo, number).catch((e) => {
      console.error("pr subscribe: could not read " + repo + "#" + number, e instanceof Error ? e.message : e);
    }),
  );
  return {};
}

export async function unsubscribePr(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>) {
  const { repo, number } = prArgs(a);
  await env.DB.prepare("delete from runtime_pr_subscriptions where session_id = ? and repo = ? and number = ?").bind(s.id, repo, number).run();
  return {};
}

export const deleteSessionSubscriptions = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_pr_subscriptions where session_id = ?").bind(sessionId).run();

type User = { login?: string } | null | undefined;
type Payload = {
  action?: string;
  repository?: { full_name?: string };
  pull_request?: { number: number; title?: string; html_url?: string; merged?: boolean };
  issue?: { number: number; pull_request?: unknown };
  review?: { state?: string; user?: User; html_url?: string; body?: string | null };
  comment?: { user?: User; html_url?: string; body?: string | null };
  check_suite?: { conclusion?: string | null; head_branch?: string; pull_requests?: { number: number }[] };
};

export type PrEvent = { repo: string; numbers: number[]; kind: "review" | "comment" | "ci_failed"; line: string; body?: string; author?: string; silent?: boolean };

const QUOTE = 1200;
const quote = (s: string) =>
  s
    .slice(0, QUOTE)
    .split("\n")
    .map((l) => "> " + l)
    .join("\n");

/**
 * What a webhook says about subscribed PRs, as a notification kind (shared notifyKind) and a line for the agent; or null. Reviews
 * and comments by the App's bot wake nobody. Personal author logins are checked per workspace. Status-only events (passing CI,
 * merges/closes, body-less approvals) do not wake the agent: merges/closes and ready are held in applyPrPatch, and body-less
 * approvals are marked `silent` here so notifyOf holds them for the next wake.
 */
export function prEventOf(name: string, p: Payload, self?: string): PrEvent | null {
  const repo = p.repository?.full_name?.toLowerCase();
  if (!repo) return null;
  const mine = (u: User) => !!self && u?.login?.toLowerCase() === self.toLowerCase();
  if (name === "pull_request_review" && p.action === "submitted" && p.pull_request && p.review && !mine(p.review.user)) {
    const state = (p.review.state ?? "commented").toLowerCase();
    const body = p.review.body?.trim() ? p.review.body : undefined;
    // A body-less "commented" review wrapper arrives alongside individual inline review comments, which already wake the agent.
    if (state === "commented" && !body) return null;
    const login = p.review.user?.login ?? "someone";
    const silent = state === "approved" && !body;
    return {
      repo,
      numbers: [p.pull_request.number],
      kind: "review",
      line: silent
        ? "@" + login + " approved PR #" + p.pull_request.number + (p.review.html_url ? " (" + p.review.html_url + ")." : ".")
        : "@" + login + " reviewed PR #" + p.pull_request.number + ": " + state + " (" + (p.review.html_url ?? "") + ").",
      body,
      author: p.review.user?.login,
      ...(silent ? { silent: true } : {}),
    };
  }
  if ((name === "issue_comment" && p.action === "created" && p.issue?.pull_request) || (name === "pull_request_review_comment" && p.action === "created")) {
    const number = p.issue?.number ?? p.pull_request?.number;
    if (!number || !p.comment || mine(p.comment.user)) return null;
    return {
      repo,
      numbers: [number],
      kind: "comment",
      line: "@" + (p.comment.user?.login ?? "someone") + " commented on PR #" + number + " (" + (p.comment.html_url ?? "") + ").",
      body: p.comment.body ?? undefined,
      author: p.comment.user?.login,
    };
  }
  if (name === "check_suite" && p.action === "completed" && p.check_suite?.pull_requests?.length) {
    if (["success", "neutral", "skipped"].includes(p.check_suite.conclusion ?? "")) return null;
    const numbers = p.check_suite.pull_requests.map((x) => x.number);
    return { repo, numbers, kind: "ci_failed", line: "CI failed (" + (p.check_suite.conclusion ?? "unknown") + ") on " + numbers.map((n) => "PR #" + n).join(", ") + "." };
  }
  return null;
}

/** A PR conversation read can change even when no subscribed field (state, CI or review decision) did. */
function activityPrNumber(name: string, p: Payload): number | undefined {
  switch (name) {
    case "issue_comment":
      return p.issue?.pull_request ? p.issue.number : undefined;
    case "pull_request_review_comment":
      return p.pull_request?.number;
    case "pull_request_review":
      // Submitted and dismissed reviews already invalidate when the decision changes. Edits change only the text.
      return p.action === "edited" ? p.pull_request?.number : undefined;
    case "pull_request":
      return p.action === "edited" ? p.pull_request?.number : undefined;
  }
}

/**
 * A webhook about subscribed PRs. Each subscribed session whose PR it is about gets one notification (notifySession: rendered with
 * what to do, held to a turn boundary, waking a sleeping box). Then the subscriptions record what the webhook says about the PR
 * (src/runtime/prState.ts), and what it does not say is read from GitHub in the background (`defer`, refreshOf): a PR's
 * mergeability after its base moved (a merge into it, a push to it) or its head moved, and the whole CI after a suite completed.
 * Those reads wake the agent when the PR starts to conflict, changes base or becomes ready. A closed PR ends its subscriptions: they
 * stay, marked merged or closed, and get no more notifications. The delivery id makes the command id, so a redelivered webhook is
 * one notification.
 */
export async function notifyPrSubscribers(
  env: RuntimeEnv,
  name: string,
  payload: Payload & PrPayload & { installation?: { id?: number } },
  delivery: string | null,
  defer: (p: Promise<unknown>) => void = (p) => void p,
) {
  const installation = payload.installation?.id;
  if (!installation) return 0;
  const activityPr = activityPrNumber(name, payload);
  const repo = payload.repository?.full_name?.toLowerCase();
  if (repo && activityPr) {
    defer(
      publishPrActivity(env, repo, activityPr, installation).catch((e) => {
        console.error("pr activity: could not refresh the panel", e instanceof Error ? e.message.slice(0, 200) : e);
      }),
    );
  }
  const sent = await notifyOf(env, name, payload, installation, delivery);
  const change = prPatchOf(name, payload);
  if (change) for (const number of change.numbers) await applyPrPatch(env, change.repo, number, change.patch, { installation });
  const again = refreshOf(name, payload as never);
  if (again) defer(refreshFollowed(env, installation, again));
  return sent;
}

/** The open PRs that `r` names, of the sessions in orgs linked to the installation, each read again once per org. */
export async function refreshFollowed(env: RuntimeEnv, installation: number, r: Refresh) {
  const { results } = await env.DB.prepare(
    `select distinct s.org_id, s.number from runtime_pr_subscriptions s join runtime_sessions x on x.id = s.session_id
     where s.repo = ? and s.state = 'open' and s.status = 'active' and x.deleting = 0 and x.archived = 0
       and ${r.numbers ? "s.number in (select value from json_each(?))" : "s.base_ref = ? and s.number != ?"}
       and exists (select 1 from github_installations g where g.installation_id = ? and g.org_id = s.org_id and g.suspended_at is null)
     limit 50`,
  )
    .bind(r.repo, ...(r.numbers ? [JSON.stringify(r.numbers)] : [r.base ?? "", r.except ?? 0]), installation)
    .all<{ org_id: string; number: number }>();
  await Promise.all(
    results.map((x) =>
      refreshPr(env, x.org_id, r.repo, x.number, { checks: r.checks, wait: true, settle: r.settle, priority: "event" }).catch((e) =>
        // Held back for the installation's budget: the minute cron reads it once there is room.
        e instanceof PrError && e.status === 429 ? undefined : console.error("pr: could not read " + r.repo + "#" + x.number, e instanceof Error ? e.message.slice(0, 200) : e),
      ),
    ),
  );
  return results.length;
}

async function notifyOf(env: RuntimeEnv, name: string, payload: Payload, installation: number, delivery: string | null) {
  const slug = (env as GithubAppEnv).GITHUB_APP_SLUG;
  const e = prEventOf(name, payload, slug ? slug + "[bot]" : undefined);
  if (!e) return 0;
  let sent = 0;
  for (const number of e.numbers) {
    const { results } = await env.DB.prepare(
      // Only orgs linked to the installation this webhook is for (and not suspended): a subscription alone never receives
      // another installation's repository events, also after the org's link is removed.
      `select s.* from runtime_pr_subscriptions s join runtime_sessions r on r.id = s.session_id
       where s.repo = ? and s.number = ? and r.deleting = 0
         -- The session's own GitHub account: a personal workspace's owner, or the member a team session commits as.
         and not exists (select 1 from github_member_auth a where (a.org_id = s.org_id or (r.github_user_id is not null and a.user_id = r.account_user_id)) and lower(a.login) = lower(?))
         -- An ended subscription hears nothing more.
         and s.status != 'ended'
         and exists (select 1 from github_installations g where g.installation_id = ? and g.org_id = s.org_id and g.suspended_at is null)`,
    )
      .bind(e.repo, number, e.author ?? null, installation)
      .all<SubRow>();
    const summary = e.line + (e.body?.trim() ? "\n" + quote(e.body.trim()) : "");
    const key = "delivery:" + (delivery ?? crypto.randomUUID());
    for (const sub of results) {
      if (e.silent) await holdPrEvent(env, sub, `${sub.repo}#${sub.number} (${prUrl(sub.repo, sub.number)}): ${e.line}`, key);
      else if (await notifySession(env, sub, [{ kind: e.kind, summary }], key)) sent++;
    }
  }
  return sent;
}

/** PRs the minute cron reads again per tick, the least recently read first; each is read about once a minute while open. */
const TICK_PRS = 60;

/**
 * The minute cron's catch-up (src/runtime/timers.ts): reads open followed PRs from GitHub again, so a conflict that no webhook
 * announced (a push to the base when the App gets no push events, a webhook GitHub never delivered) still wakes the agent within
 * about a minute. The head's CI is read too while it is not known to be settled. The reads go through the installation's gate
 * (src/github/gate.ts) at `poll`: a PR that did not change costs nothing, and none is read while the installation's budget is low.
 */
export async function prTick(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare(
    `select s.org_id, s.repo, s.number, max(case when s.ci in ('unknown', 'pending') then 1 else 0 end) as unsettled
     from runtime_pr_subscriptions s join runtime_sessions x on x.id = s.session_id
     where s.state = 'open' and s.status = 'active' and x.deleting = 0 and x.archived = 0 and coalesce(s.checked_at, 0) < ?
     group by s.org_id, s.repo, s.number order by min(coalesce(s.checked_at, 0)) limit ?`,
  )
    .bind(now - 50_000, TICK_PRS)
    .all<{ org_id: string; repo: string; number: number; unsettled: number }>();
  let read = 0;
  let held = 0;
  await Promise.all(
    results.map(async (r) => {
      await env.DB.prepare("update runtime_pr_subscriptions set checked_at = ? where org_id = ? and repo = ? and number = ?").bind(now, r.org_id, r.repo, r.number).run();
      try {
        await refreshPr(env, r.org_id, r.repo, r.number, { checks: r.unsettled === 1, priority: "poll" });
        read++;
      } catch (e) {
        if (e instanceof PrError && e.status === 429) held++;
        else console.error("pr tick: could not read " + r.repo + "#" + r.number, e instanceof Error ? e.message.slice(0, 200) : e);
      }
    }),
  );
  if (held) console.log(`pr tick: ${held} PR read(s) held back for GitHub's rate limit`);
  return read;
}
