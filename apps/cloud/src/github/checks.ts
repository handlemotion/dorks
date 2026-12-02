// Check runs of the Dorks GitHub App (docs/prod-like-testing.md, "Gate"): the `Dorks / Verification` check on a PR's head commit.
// Only an App can create check runs, so this needs the App's `checks: write` permission. GitHub asks every installation to approve a
// permission the App adds; until one does, posting answers 403 and the run's result stays in the chat (CheckError "not_permitted").
// The check has a fixed name so a repository can require it in branch protection (pinned to this App).
import { GithubAppError, mintInstallationToken, type GithubAppEnv } from "./app";

export const CHECK_NAME = "Dorks / Verification";
/** GitHub's limit for a check run's summary and text, each. */
const MAX_OUTPUT = 65_535;

export type CheckConclusion = "success" | "failure" | "neutral";
export type CheckRun = { conclusion: CheckConclusion; title: string; summary: string; text?: string; detailsUrl?: string; externalId?: string };

export class CheckError extends Error {
  readonly code: "no_installation" | "not_permitted" | "failed";
  constructor(
    code: CheckError["code"],
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.code = code;
  }
}

const clip = (s: string) => (s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT - 40)}\n\n…(cut to GitHub's limit)` : s);

type PublishedCheck = { id: number; url: string };

async function checkClient(env: GithubAppEnv, orgId: string, repo: string) {
  const signal = AbortSignal.timeout(10_000);
  let token: string;
  try {
    token = (await mintInstallationToken(env, orgId, repo, { signal })).token;
  } catch (e) {
    if (e instanceof GithubAppError && (e.status === 404 || e.status === 503)) throw new CheckError("no_installation", e.message);
    throw e;
  }
  return async <T>(method: "GET" | "POST" | "PATCH", path: string, body?: object): Promise<T> => {
    const res = await fetch(`${(env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "")}/repos/${repo}/${path}`, {
      method,
      signal,
      headers: {
        authorization: `token ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "dorks-cloud",
        "content-type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) {
      await res.body?.cancel();
      const limited = res.status === 429 || (res.status === 403 && (res.headers.has("retry-after") || res.headers.get("x-ratelimit-remaining") === "0"));
      if (res.status === 403 && !limited)
        throw new CheckError("not_permitted", `GitHub refused the check run (403): the installation on ${repo.split("/")[0]} has not approved the Dorks App's checks: write permission yet`);
      // A new commit can still be local when the bridge reports.
      const awaitingPush = method !== "PATCH" && (res.status === 404 || res.status === 422);
      throw new CheckError("failed", `GitHub ${method} check runs: ${res.status}`, limited || awaitingPush || res.status >= 500);
    }
    return (await res.json()) as T;
  };
}

type GitHubCheck = { id: number; html_url: string; external_id?: string };
const asCheck = (body: GitHubCheck): PublishedCheck => ({ id: body.id, url: body.html_url });

/** Recover a pending check if GitHub accepted a POST before the Worker could save its ID. */
export async function pendingCheckRun(env: GithubAppEnv, orgId: string, repo: string, headSha: string, run: { externalId: string; title: string; summary: string }): Promise<PublishedCheck> {
  const request = await checkClient(env, orgId, repo);
  const query = new URLSearchParams({ check_name: CHECK_NAME, filter: "all", per_page: "100" });
  if (env.GITHUB_APP_ID) query.set("app_id", env.GITHUB_APP_ID);
  const listed = await request<{ check_runs: GitHubCheck[] }>("GET", `commits/${headSha}/check-runs?${query}`);
  const existing = listed.check_runs.find((check) => check.external_id === run.externalId);
  if (existing) return asCheck(existing);
  return asCheck(
    await request<GitHubCheck>("POST", "check-runs", {
      name: CHECK_NAME,
      head_sha: headSha,
      status: "in_progress",
      external_id: run.externalId,
      output: { title: run.title, summary: clip(run.summary) },
    }),
  );
}

/** Completes an existing check, or posts a completed check for a synchronous report from an older bridge. */
export async function postCheckRun(env: GithubAppEnv, orgId: string, repo: string, headSha: string, run: CheckRun, checkId?: number): Promise<PublishedCheck> {
  if (!/^[0-9a-f]{40}$/.test(headSha)) throw new CheckError("failed", "head_sha must be a full commit sha");
  const request = await checkClient(env, orgId, repo);
  const body = await request<GitHubCheck>(checkId === undefined ? "POST" : "PATCH", checkId === undefined ? "check-runs" : `check-runs/${checkId}`, {
    ...(checkId === undefined ? { name: CHECK_NAME, head_sha: headSha } : {}),
    status: "completed",
    conclusion: run.conclusion,
    completed_at: new Date().toISOString(),
    ...(run.detailsUrl ? { details_url: run.detailsUrl } : {}),
    ...(run.externalId ? { external_id: run.externalId } : {}),
    output: { title: run.title.slice(0, 255), summary: clip(run.summary), ...(run.text ? { text: clip(run.text) } : {}) },
  });
  return asCheck(body);
}
