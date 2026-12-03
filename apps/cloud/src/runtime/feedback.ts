import { FEEDBACK_REPO, feedbackInput, feedbackIssue, MAX_FEEDBACK_PER_HOUR, scrubFeedback, type FeedbackResult } from "@dorks/shared";
import { GithubAppError, mintRepoToken, type GithubAppEnv } from "../github/app";
import type { RuntimeEnv } from "./env";
import type { SessionRow } from "./lifecycle";
import { getSecret, secretNames } from "./secrets";
import { ownSignInValues } from "./agentAccounts";

// `feedback`: a cloud session's feedback_send (handlemotion/dorks docs/feedback.md). The agent reports a problem with Dorks itself, and
// this files it as an issue in the Dorks repository as the Dorks GitHub App (dorks-agents[bot]), with a token narrowed to that one
// repository and `issues: write`. No org's own installation is used: the report is Dorks', whichever org's agent sent it. Every text
// field is scrubbed of the org's secret values and well-known token shapes first, because the issue is public.

const HOUR_MS = 60 * 60_000;
const MIN_SECRET = 8;

export class FeedbackError extends Error {
  constructor(
    readonly status: number,
    readonly code: "invalid" | "rate_limited" | "not_configured" | "github_error",
    message: string,
  ) {
    super(message);
  }
}

type FeedbackEnv = RuntimeEnv & GithubAppEnv & { DORKS_FEEDBACK_REPO?: string };

/** The org's secret values, longest first, replaced before anything leaves. */
async function orgScrubber(env: RuntimeEnv, orgId: string, own: string[]): Promise<(s: string) => string> {
  const values: string[] = own.filter((v) => v.length >= MIN_SECRET);
  for (const { name } of await secretNames(env, orgId)) {
    const v = await getSecret(env, orgId, name).catch(() => undefined);
    if (v && v.length >= MIN_SECRET) values.push(v);
  }
  values.sort((a, b) => b.length - a.length);
  return (s) => values.reduce((out, v) => (out.includes(v) ? out.split(v).join("[redacted]") : out), s);
}

export async function feedbackOp(env: FeedbackEnv, s: SessionRow, args: Record<string, unknown>): Promise<FeedbackResult> {
  const parsed = feedbackInput.safeParse(args);
  if (!parsed.success) throw new FeedbackError(400, "invalid", `feedback_send: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
  const now = Date.now();
  const recent = await env.DB.prepare("select count(*) as n, min(created_at) as first from runtime_feedback where session_id = ? and created_at > ?")
    .bind(s.id, now - HOUR_MS)
    .first<{ n: number; first: number | null }>();
  if ((recent?.n ?? 0) >= MAX_FEEDBACK_PER_HOUR) {
    const wait = Math.ceil(((recent?.first ?? now) + HOUR_MS - now) / 60_000);
    throw new FeedbackError(429, "rate_limited", `At most ${MAX_FEEDBACK_PER_HOUR} feedback reports an hour; try again in ${wait} min.`);
  }
  const row = await env.DB.prepare("select provider, mode, model, agent_model from runtime_sessions where id = ?")
    .bind(s.id)
    .first<{ provider: string; mode: string | null; model: string | null; agent_model: string | null }>();
  const issue = feedbackIssue(scrubFeedback(parsed.data, await orgScrubber(env, s.org_id, await ownSignInValues(env, s.org_id, s.account_user_id))), {
    via: "dork",
    provider: row?.provider ?? s.provider,
    model: row?.agent_model ?? row?.model ?? undefined,
    mode: row?.mode ?? undefined,
  });
  const repo = env.DORKS_FEEDBACK_REPO || FEEDBACK_REPO;
  let token: string;
  try {
    token = await mintRepoToken(env, repo, { issues: "write" });
  } catch (e) {
    if (e instanceof GithubAppError) {
      console.error("feedback: no token", e.status);
      throw new FeedbackError(503, "not_configured", "Dorks cannot file feedback right now (its GitHub App cannot reach the feedback repository). Tell the user what you wanted to report instead.");
    }
    throw e;
  }
  const res = await fetch(`${(env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "")}/repos/${repo}/issues`, {
    method: "POST",
    headers: { authorization: `token ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "dorks-cloud", "content-type": "application/json" },
    body: JSON.stringify(issue),
  });
  if (!res.ok) {
    console.error("feedback: issue refused", res.status);
    throw new FeedbackError(502, "github_error", `GitHub refused the issue (${res.status}); the feedback was not filed.`);
  }
  const created = (await res.json()) as { html_url?: unknown; number?: unknown };
  if (typeof created.html_url !== "string" || typeof created.number !== "number") throw new FeedbackError(502, "github_error", "GitHub answered without an issue.");
  await env.DB.prepare("insert into runtime_feedback (org_id, session_id, issue_url, created_at) values (?, ?, ?, ?)").bind(s.org_id, s.id, created.html_url, now).run();
  return { url: created.html_url, number: created.number };
}
