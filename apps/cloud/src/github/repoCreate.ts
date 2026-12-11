// Creating a GitHub repository for a member (repo_create, docs/github.md "Creating repositories"). It uses the member's own GitHub App
// user token (ghu_...), so the repository is theirs, and then makes sure the Dorks App can reach it. GitHub only lets a user token
// create repositories when the App has the Administration: write permission; without it GitHub answers 403 "Resource not accessible
// by integration", and the caller gets ADMIN_PERMISSION_MESSAGE to hand to the owner.
import { getInstallation, GithubAppError, installationFor, manageUrl, type GithubAppEnv } from "./app";

export const REPO_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;
export const OWNER_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
export const TEMPLATE_NAME = /^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/;

/** What the owner approves in GitHub, in the words of its settings pages (docs/github.md). */
export const ADMIN_PERMISSION_MESSAGE =
  "GitHub refused: the Dorks GitHub App does not have the Administration permission, which creating a repository needs. Tell the owner: open github.com/settings/apps/dorks-agents › Permissions & events › Repository permissions, set Administration to Read and write, save, then approve the new permission under Settings › Applications › Installed GitHub Apps › Dorks Agents (for an organization: its Settings › GitHub Apps) and try again. Create no repository by other means.";

const GITIGNORE = [".DS_Store", "node_modules/", ".env", ".env.*", "!.env.example", "*.log", "dist/", "build/", ".idea/", ".vscode/", ""].join("\n");

export type RepoCreateArgs = { name: string; owner: string; private: boolean; description?: string; template?: string };

export type RepoCreateResult = {
  /** created: the repository exists now. permission_missing, exists, no_installation and refused: nothing was created. */
  status: "created" | "permission_missing" | "exists" | "no_installation" | "refused";
  repo?: string;
  url?: string;
  private?: boolean;
  /** Whether the Dorks App reaches it: yes (all repositories, or added just now) or no (the owner adds it in GitHub, see `manage`). */
  app?: "yes" | "no";
  seeded?: string[];
  manage?: string;
  message: string;
};

async function call(env: GithubAppEnv, token: string, method: string, path: string, body?: unknown) {
  const res = await fetch((env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/$/, "") + path, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "dorks-cloud",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string; id?: number; full_name?: string; html_url?: string; private?: boolean; errors?: { message?: string }[] };
  return { status: res.status, json };
}

const BY_INTEGRATION = /not accessible by integration/i;

/**
 * Creates the repository as the member (`token`: their user token, `login`: their GitHub login) under `a.owner` (themselves or an
 * organization), after checking the Dorks App is installed on that owner. Seeds a README (and a .gitignore when there is no template) so
 * the repository is not empty, and adds it to the installation when that one lists repositories by hand. Never throws for a GitHub
 * refusal: the status says what happened.
 */
export async function createRepository(env: GithubAppEnv, orgId: string, token: string, login: string, a: RepoCreateArgs): Promise<RepoCreateResult> {
  const installationId = await installationFor(env, orgId, a.owner);
  if (installationId === null)
    return {
      status: "no_installation",
      message: `The Dorks GitHub App is not installed on ${a.owner}, so workers could not use a repository there. Tell the owner to install it on ${a.owner} (Settings › Organization › GitHub installations), then try again.`,
    };

  const self = a.owner.toLowerCase() === login.toLowerCase();
  const repo = `${a.owner}/${a.name}`;
  const base = { name: a.name, private: a.private, ...(a.description ? { description: a.description } : {}) };
  const made = a.template
    ? await call(env, token, "POST", `/repos/${a.template}/generate`, { ...base, owner: a.owner, include_all_branches: false })
    : await call(env, token, "POST", self ? "/user/repos" : `/orgs/${encodeURIComponent(a.owner)}/repos`, { ...base, auto_init: true });

  if (made.status === 403 && BY_INTEGRATION.test(made.json.message ?? "")) return { status: "permission_missing", message: ADMIN_PERMISSION_MESSAGE };
  if (made.status === 422) {
    const why = [made.json.message, ...(made.json.errors ?? []).map((e) => e.message)].filter(Boolean).join("; ");
    const taken = /already exists/i.test(why);
    return {
      status: taken ? "exists" : "refused",
      ...(taken ? { repo } : {}),
      message: taken ? `${repo} already exists: use it as it is, or choose another name.` : `GitHub refused the repository: ${why}`,
    };
  }
  if (made.status === 401) return { status: "refused", message: "GitHub no longer accepts the owner's authorization. Tell them to authorize their GitHub account again in Settings › Organization." };
  if (made.status === 403 || made.status === 404) {
    return {
      status: "refused",
      message:
        a.template && made.status === 404
          ? `GitHub could not find the template ${a.template}, or it is not a template repository the owner can read.`
          : `GitHub refused: the owner's account cannot create repositories under ${a.owner} (${made.json.message ?? made.status}).`,
    };
  }
  if (made.status < 200 || made.status >= 300 || !made.json.id) throw new GithubAppError(502, `GitHub POST repository: ${made.status} ${made.json.message ?? ""}`.trim());

  const done: RepoCreateResult = {
    status: "created",
    repo: made.json.full_name ?? repo,
    url: made.json.html_url ?? `https://github.com/${repo}`,
    private: made.json.private ?? a.private,
    app: "yes",
    seeded: a.template ? [] : ["README.md"],
    message: "",
  };

  // An installation on "selected repositories" does not see a new repository until it is added (the user token may do it when the
  // member administers the installation).
  const inst = await getInstallation(env, installationId).catch(() => null);
  if (inst && inst.repository_selection === "selected") {
    const added = await call(env, token, "PUT", `/user/installations/${installationId}/repositories/${made.json.id}`);
    if (added.status < 200 || added.status >= 300) {
      done.app = "no";
      done.manage = manageUrl(env, { id: installationId, account: inst.account?.login ?? a.owner, accountType: inst.account?.type ?? null });
    }
  }

  if (!a.template && done.app === "yes") {
    const path = `/repos/${repo}/contents/.gitignore`;
    const have = await call(env, token, "GET", path);
    if (have.status === 404) {
      const put = await call(env, token, "PUT", path, { message: "Add .gitignore", content: btoa(GITIGNORE) });
      if (put.status >= 200 && put.status < 300) done.seeded!.push(".gitignore");
    }
  }

  done.message = `Created ${done.repo} (${done.private ? "private" : "public"})${done.seeded?.length ? `, with ${done.seeded.join(" and ")}` : ""}. ${
    done.app === "yes"
      ? "The Dorks GitHub App reaches it: start workers in it with dork_create repo."
      : `The Dorks GitHub App does not reach it yet: tell the owner to add ${done.repo} to the installation at ${done.manage}, then start workers in it.`
  }`;
  return done;
}
