import { FEEDBACK_REPO, feedbackInput, feedbackIssue, MAX_FEEDBACK_PER_HOUR, type FeedbackOrigin, type FeedbackResult } from "@dorks/shared";
import { AppFail, fail, type App } from "../app";
import { getDork, type DorkRow } from "../data";
import { scrubberFor } from "./debugging";
import { githubToken } from "./settings";

// Feedback (docs/feedback.md): `feedback_send` from any agent with the dorks MCP server becomes an issue in the Dorks repository, filed
// with the owner's GitHub login. A dork calls it through its bridge (op `feedback`), the owner's other agents on `POST /mcp`. Every
// field is scrubbed of the dork's secrets and well-known token shapes first: the issue is public.

const HOUR_MS = 60 * 60_000;
/** Recent report times per caller (a dork id, or `owner`), per app: a runaway agent must not flood the tracker. */
const sent = new WeakMap<App, Map<string, number[]>>();

/** The caller's report times in the last hour, oldest first. */
function recentOf(app: App, caller: string): number[] {
  const byCaller = sent.get(app) ?? new Map<string, number[]>();
  sent.set(app, byCaller);
  const recent = (byCaller.get(caller) ?? []).filter((t) => t > app.now() - HOUR_MS);
  byCaller.set(caller, recent);
  return recent;
}

export type FeedbackCaller = { owner: true } | { dorkId: string };

/** Files one report. Refusals are `AppFail`s the agent reads: bad input, the hourly limit, GitHub not connected or refusing. */
export async function sendFeedback(app: App, caller: FeedbackCaller, args: unknown): Promise<FeedbackResult> {
  const parsed = feedbackInput.safeParse(args);
  if (!parsed.success) fail("invalid", `feedback_send: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}`);
  let dork: DorkRow | undefined;
  if ("dorkId" in caller) {
    dork = getDork(app.db, caller.dorkId);
    if (!dork || dork.deleting) fail("forbidden", "forbidden");
  }
  const token = await githubToken(app);
  if (!token) fail("not_configured", "GitHub is not connected in Dorks, so feedback cannot be filed. Tell the user what you wanted to report instead.");
  const recent = recentOf(app, dork?.id ?? "owner");
  if (recent.length >= MAX_FEEDBACK_PER_HOUR) {
    const retryAfterMs = recent[0] + HOUR_MS - app.now();
    throw new AppFail({ code: "rate_limited", message: `At most ${MAX_FEEDBACK_PER_HOUR} feedback reports an hour; try again in ${Math.ceil(retryAfterMs / 60_000)} min.`, retryAfterMs });
  }
  const scrub = await scrubberFor(app, dork);
  const f = parsed.data;
  const clean = {
    ...f,
    ...Object.fromEntries(Object.entries(f).flatMap(([k, v]) => (typeof v === "string" && k !== "kind" && k !== "impact" ? [[k, scrub(v)]] : []))),
    steps: f.steps?.map(scrub),
  } as typeof f;
  const origin: FeedbackOrigin = dork ? { via: "dork", provider: dork.provider, model: dork.agentModel ?? dork.model, mode: dork.mode } : { via: "external" };
  const issue = feedbackIssue(clean, origin);
  const repo = app.cfg.feedbackRepo ?? FEEDBACK_REPO;
  const res = await app
    .fetch(`https://api.github.com/repos/${repo}/issues`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "dorks",
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(issue),
      signal: AbortSignal.timeout(20_000),
    })
    .catch(() => fail("github_error", "GitHub could not be reached; the feedback was not filed. Try again later."));
  if (!res.ok) {
    console.error("feedback issue failed", res.status);
    fail("github_error", `GitHub refused the issue (${res.status}); the feedback was not filed.${res.status === 410 ? " Issues are off in that repository." : ""}`);
  }
  const created = (await res.json().catch(() => ({}))) as { html_url?: unknown; number?: unknown };
  if (typeof created.html_url !== "string" || typeof created.number !== "number") fail("github_error", "GitHub answered without an issue.");
  recent.push(app.now());
  return { url: created.html_url, number: created.number };
}

/** The bridge op `feedback`: a dork's `feedback_send`, its args as the agent gave them. */
export const feedbackOp = (app: App, dorkId: string, args: Record<string, unknown>) => sendFeedback(app, { dorkId }, args);
