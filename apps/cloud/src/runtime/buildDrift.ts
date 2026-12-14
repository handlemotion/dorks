// Keeping a build's image in step with its repositories (docs/builds.md, "Drift"). A build's image is a snapshot of its
// repositories as they were cloned and set up. When a pull request merged into a branch a build clones changes a setup file (a lockfile,
// a toolchain pin, a container file), the image installs yesterday's dependencies and every new session pays to catch up. The webhook
// records that drift on the build; the minute cron (refreshDriftedBuilds, buildRuns.ts) rebuilds the image once merges settle and no run
// is in progress, when the owner left "Rebuild when setup files change" on and the build's spec is the one they approved (an image run of
// it needs no new approval). An image run that started after the latest such merge clears the drift; a merge during a run leaves it, so
// one more rebuild follows. Only failures back off (refreshDue): an hour, three times, then a day.
import type { BuildRepo } from "@dorks/shared";
import { pullRequestFiles, type GithubAppEnv } from "../github/app";

/** Merges this close together are one refresh: the cron waits this long after the latest. */
export const SETTLE_MS = 10 * 60_000;
/** After a failed or refused automatic rebuild, the next try waits this long, RETRY_SOON times in a row... */
export const RETRY_MS = 3600_000;
export const RETRY_SOON = 3;
/** ...then this long, so a broken build can't loop. */
export const RETRY_LATER_MS = 24 * 3600_000;

/** How long after its last try a build that failed `failures` automatic rebuilds in a row waits. */
export const retryDelay = (failures: number) => (failures <= 0 ? 0 : failures <= RETRY_SOON ? RETRY_MS : RETRY_LATER_MS);

/** What the cron knows of a drifted build (the toggle on, the spec approved). `refreshAt`: its last automatic try or failure. */
export interface RefreshState {
  driftAt: number | null;
  refreshAt: number | null;
  failures: number;
  /** An image or trial run is queued or running. */
  running: boolean;
}

/** When the next automatic rebuild may start: merges settled, and after a failure its backoff. Null: nothing to rebuild. */
export function refreshAt(s: Omit<RefreshState, "running">): number | null {
  if (s.driftAt == null) return null;
  const settled = s.driftAt + SETTLE_MS;
  return s.failures > 0 && s.refreshAt != null ? Math.max(settled, s.refreshAt + retryDelay(s.failures)) : settled;
}

/** The cron starts an automatic rebuild now: drift settled, no run in progress, and no failure backoff pending. */
export function refreshDue(s: RefreshState, now: number): boolean {
  const at = refreshAt(s);
  return !s.running && at != null && at <= now;
}
const MAX_LISTED = 20;

const SETUP_NAMES = new Set([
  // Dependencies
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "cargo.lock",
  "go.mod",
  "go.sum",
  "gemfile.lock",
  "poetry.lock",
  "uv.lock",
  "pipfile.lock",
  "composer.lock",
  "mix.lock",
  "flake.lock",
  "package.resolved",
  "podfile.lock",
  "brewfile",
  // Toolchain pins
  ".nvmrc",
  ".node-version",
  ".tool-versions",
  ".python-version",
  ".ruby-version",
  "rust-toolchain",
  "rust-toolchain.toml",
  "mise.toml",
  ".mise.toml",
]);

/** Whether a changed path can change what a build's setup installs. Source, docs and tests never do. */
export function isSetupFile(path: string): boolean {
  const p = path.toLowerCase();
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (SETUP_NAMES.has(base)) return true;
  if (/^requirements[\w.-]*\.txt$/.test(base)) return true;
  if (base === "dockerfile" || base.startsWith("dockerfile.") || base.endsWith(".dockerfile")) return true;
  if (/^(docker-)?compose(\.[\w-]+)?\.ya?ml$/.test(base)) return true;
  return p.startsWith(".devcontainer/");
}

export interface Drift {
  /** "<owner/name>: <path>", at most MAX_LISTED. */
  files: string[];
  /** "<owner/name>#<number>", at most MAX_LISTED. */
  prs: string[];
}

export const parseDrift = (raw: unknown): Drift | null => {
  if (typeof raw !== "string") return null;
  try {
    const d = JSON.parse(raw) as Partial<Drift>;
    return { files: Array.isArray(d.files) ? d.files : [], prs: Array.isArray(d.prs) ? d.prs : [] };
  } catch {
    return null;
  }
};

/** The drift in words, for the build's page and machine_get. */
export function driftReason(d: Drift): string {
  const names = [
    ...new Set(
      d.files.map((f) =>
        f
          .slice(f.indexOf(": ") + 2)
          .split("/")
          .pop()!,
      ),
    ),
  ];
  const what = names.length <= 2 ? names.join(" and ") : `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
  const prs = d.prs.length === 1 ? "a merged pull request" : `${d.prs.length >= MAX_LISTED ? `${MAX_LISTED}+` : d.prs.length} merged pull requests`;
  return `${what || "Setup files"} changed in ${prs} since this image was made.`;
}

const merge = (a: string[], b: string[]) => [...new Set([...a, ...b])].slice(0, MAX_LISTED);

type Payload = {
  action?: string;
  installation?: { id?: number };
  repository?: { full_name?: string; default_branch?: string };
  pull_request?: { number: number; merged?: boolean; merged_at?: string | null; base?: { ref?: string } };
};

const tracks = (r: BuildRepo, repo: string, branch: string, defaultBranch: string | undefined) => r.repo.toLowerCase() === repo && (r.branch ? r.branch === branch : branch === defaultBranch);

/**
 * pull_request closed and merged: every build (of the orgs that linked the installation) that has an image and clones the PR's base
 * branch records the setup files it changed. Reads the PR's files only when some build tracks that branch. Returns how many builds drifted.
 */
export async function driftWebhook(env: GithubAppEnv, name: string, p: Payload): Promise<number> {
  const pr = p.pull_request;
  const full = p.repository?.full_name;
  const installation = p.installation?.id;
  if (name !== "pull_request" || p.action !== "closed" || !pr?.merged || !full || !installation || !pr.base?.ref) return 0;
  const repo = full.toLowerCase();
  const branch = pr.base.ref;
  const { results } = await env.DB.prepare(
    `select b.id, b.repos, b.drift, b.drift_at from builds b
       where b.image is not null and lower(b.repos) like ?
         and b.org_id in (select org_id from github_installations where installation_id = ? and suspended_at is null)`,
  )
    .bind(`%"${repo}"%`, installation)
    .all<{ id: string; repos: string; drift: string | null; drift_at: number | null }>();
  const builds = results.filter((b) => (JSON.parse(b.repos) as BuildRepo[]).some((r) => tracks(r, repo, branch, p.repository?.default_branch)));
  if (!builds.length) return 0;
  const changed = (await pullRequestFiles(env, installation, full, pr.number)).filter(isSetupFile);
  if (!changed.length) return 0;
  const mergedAt = pr.merged_at && !Number.isNaN(Date.parse(pr.merged_at)) ? Date.parse(pr.merged_at) : Date.now();
  for (const b of builds) {
    const was = parseDrift(b.drift) ?? { files: [], prs: [] };
    const next: Drift = {
      files: merge(
        was.files,
        changed.map((f) => `${repo}: ${f}`),
      ),
      prs: merge(was.prs, [`${repo}#${pr.number}`]),
    };
    await env.DB.prepare("update builds set drift = ?, drift_at = max(coalesce(drift_at, 0), ?) where id = ?").bind(JSON.stringify(next), mergedAt, b.id).run();
  }
  console.log(`builds: ${repo}#${pr.number} changed ${changed.length} setup file(s); ${builds.length} build(s) drifted`);
  return builds.length;
}
