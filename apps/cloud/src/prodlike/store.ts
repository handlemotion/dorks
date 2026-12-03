// Prod-like testing (docs/prod-like-testing.md): where a session's database branch comes from, and the branch itself. The runtime
// calls three things: ensureBranch beside a create job (src/runtime/jobs.ts), branchEnv in the bridge's configure
// (src/runtime/bridge.ts), and dropBranch in the destroy job. A session's source is its build's production (build_prodlike, set up
// by src/prodlike/setup.ts: the masked parent, the org's Neon connection as the credential), else the org's hand-set v0 data source
// (org_data_sources, API only). Without either all three do nothing, and the session tests locally as before. The agent never sees
// the credential: only the session's own branch URL reaches its environment.
import { isPaidPlan, planForOrg } from "../entitlements";
import { hostedDataPaused } from "./limits";
import type { RuntimeEnv } from "../runtime/env";
import { openOrg, sealOrg } from "../runtime/secrets";
import { neonApiBase, neonBearer, type ProdlikeEnv } from "./neonAuth";
import { BOX_ROLE } from "./build";
import { branchName, checkCredential, neonProvider, parseConfig, ProviderError, templateProvider, type BranchProvider, type NeonConfig, type ProviderName, type TemplateConfig } from "./providers";

type SourceRow = { org_id: string; provider: ProviderName; config: string; env_var: string; credential_enc: string; enabled: number; updated_by: string | null; updated_at: number };
type BranchRow = {
  session_id: string;
  org_id: string;
  provider: ProviderName;
  ref: string | null;
  url_enc: string | null;
  state: "creating" | "ready" | "failed";
  error: string | null;
  create_ms: number | null;
  created_at: number;
  updated_at: number;
  build_id: string | null;
  /** The managed config the branch was made with (JSON NeonConfig); null for a v0 data source's branch. */
  source: string | null;
};
/** Where a session's branches come from: its build's production (managed), or the org's v0 data source. */
type Src = { provider: ProviderName; config: NeonConfig | TemplateConfig; envVar: string; buildId: string | null; managed: boolean; credentialEnc?: string };

export const ENV_VAR = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Names the agent's environment must keep: a branch URL may not replace the agent's token. */
const RESERVED_ENV = new Set(["CLAUDE_CODE_OAUTH_TOKEN", "GITHUB_TOKEN", "BRIDGE_SECRET", "DORK_ID"]);
/** A configure that finds the branch still being made (by the create job) waits this long for it before going on without. */
const CONFIGURE_WAIT_MS = 15_000;

const credPurpose = "data-source";
const urlPurpose = (sessionId: string) => `data-branch|${sessionId}`;

export type DataSourceView = { provider: ProviderName; config: NeonConfig | TemplateConfig; envVar: string; enabled: boolean; updatedAt: number; updatedBy: string | null; branches: number };
export type BranchView = { state: BranchRow["state"]; provider: ProviderName; ref: string | null; createMs: number | null; error: string | null; createdAt: number };

const sourceRow = (env: RuntimeEnv, orgId: string) => env.DB.prepare("select * from org_data_sources where org_id = ?").bind(orgId).first<SourceRow>();

const envVarOf = (wanted: unknown) => (typeof wanted === "string" && ENV_VAR.test(wanted) && !RESERVED_ENV.has(wanted) ? wanted : "DATABASE_URL");

/** A build's managed source: its masked parent, in its production's project (Neon) or the org's copy project (a URL). */
async function buildSource(env: RuntimeEnv, orgId: string, buildId: string): Promise<Src | null> {
  const r = await env.DB.prepare(
    `select p.source, p.parent, o.project_id, b.preview_env from build_prodlike p join builds b on b.id = p.build_id and b.org_id = p.org_id
       left join org_prodlike o on o.org_id = p.org_id where p.org_id = ? and p.build_id = ?`,
  )
    .bind(orgId, buildId)
    .first<{ source: string | null; parent: string | null; project_id: string | null; preview_env: string | null }>();
  if (!r?.source || !r.parent) return null;
  const source = JSON.parse(r.source) as { kind: "neon"; projectId: string; database: string } | { kind: "url"; database: string };
  const projectId = source.kind === "neon" ? source.projectId : r.project_id;
  if (!projectId) return null;
  const parent = JSON.parse(r.parent) as { branchId: string };
  const config: NeonConfig = { projectId, parentBranchId: parent.branchId, database: source.database, role: BOX_ROLE, managed: true };
  // The variable the build's Verification names (the setup agent found the app reading it), else DATABASE_URL.
  const envVar = envVarOf(r.preview_env ? (JSON.parse(r.preview_env) as { envVar?: string }).envVar : undefined);
  return { provider: "neon", config, envVar, buildId, managed: true };
}

const v0Source = (r: SourceRow | null): Src | null =>
  r && r.enabled ? { provider: r.provider, config: JSON.parse(r.config), envVar: r.env_var, buildId: null, managed: false, credentialEnc: r.credential_enc } : null;

/** What a session branches from now: its build's production, else the org's v0 data source. */
async function sessionSource(env: RuntimeEnv, orgId: string, sessionId: string): Promise<Src | null> {
  const s = await env.DB.prepare("select build_id from runtime_sessions where id = ? and org_id = ?").bind(sessionId, orgId).first<{ build_id: string | null }>();
  return (s?.build_id ? await buildSource(env, orgId, s.build_id) : null) ?? v0Source(await sourceRow(env, orgId));
}

/** What deletes a session's branches: the config they were made with (managed), else what the session would branch from now. */
async function droppingSource(env: RuntimeEnv, orgId: string, sessionId: string, r: BranchRow | null): Promise<Src | null> {
  if (r?.source) return { provider: "neon", config: JSON.parse(r.source) as NeonConfig, envVar: "DATABASE_URL", buildId: r.build_id, managed: true };
  // A v0 data source's branch (or none recorded): the org's hand-set source, else the session's build now.
  return v0Source(await sourceRow(env, orgId)) ?? (await sessionSource(env, orgId, sessionId));
}
const branchRow = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("select * from session_db_branches where session_id = ?").bind(sessionId).first<BranchRow>();

/** Setup: {provider, config, credential, envVar?, enabled?}. Validates the shapes, seals the credential. Returns the view. */
export async function setDataSource(env: RuntimeEnv, orgId: string, body: Record<string, unknown>, by: string | null): Promise<DataSourceView> {
  const { provider, config } = parseConfig(body.provider, body.config);
  const envVar = body.envVar === undefined ? "DATABASE_URL" : body.envVar;
  if (typeof envVar !== "string" || !ENV_VAR.test(envVar) || RESERVED_ENV.has(envVar)) throw new ProviderError("envVar must be an environment variable name (A-Z, 0-9, _) the runtime does not use");
  const existing = await sourceRow(env, orgId);
  // The credential may be left out to change the config only, when the provider stays the same.
  let credentialEnc: string;
  if (body.credential === undefined && existing && existing.provider === provider) credentialEnc = existing.credential_enc;
  else credentialEnc = await sealOrg(env, orgId, credPurpose, checkCredential(provider, body.credential));
  const enabled = body.enabled === undefined ? true : body.enabled === true;
  await env.DB.prepare(
    `insert into org_data_sources (org_id, provider, config, env_var, credential_enc, enabled, updated_by, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (org_id) do update set provider = excluded.provider, config = excluded.config, env_var = excluded.env_var, credential_enc = excluded.credential_enc,
       enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  )
    .bind(orgId, provider, JSON.stringify(config), envVar, credentialEnc, enabled ? 1 : 0, by, Date.now())
    .run();
  return (await dataSourceView(env, orgId))!;
}

export async function dataSourceView(env: RuntimeEnv, orgId: string): Promise<DataSourceView | null> {
  const r = await sourceRow(env, orgId);
  if (!r) return null;
  const n = await env.DB.prepare("select count(*) as n from session_db_branches where org_id = ?").bind(orgId).first<{ n: number }>();
  return { provider: r.provider, config: JSON.parse(r.config), envVar: r.env_var, enabled: !!r.enabled, updatedAt: r.updated_at, updatedBy: r.updated_by, branches: n?.n ?? 0 };
}

/** Removes the data source. Refused while sessions still have branches: deleting them needs its credential. */
export async function deleteDataSource(env: RuntimeEnv, orgId: string): Promise<"deleted" | "none" | { busy: number }> {
  const n = (await env.DB.prepare("select count(*) as n from session_db_branches where org_id = ?").bind(orgId).first<{ n: number }>())?.n ?? 0;
  if (n) return { busy: n };
  const { meta } = await env.DB.prepare("delete from org_data_sources where org_id = ?").bind(orgId).run();
  return meta.changes ? "deleted" : "none";
}

/** DEV=1 only: swaps the providers' fetch (unit and smoke tests never reach Neon). */
export const devProvider: { fetch?: typeof fetch } = {};

async function providerOf(env: RuntimeEnv, orgId: string, r: Src): Promise<BranchProvider> {
  const config = r.config;
  // A managed source (a build's production) uses the org's Neon connection: Dorks' key (hosted), an OAuth token, or its API key.
  const credential = r.managed ? await neonBearer(env as ProdlikeEnv, orgId) : await openOrg(env, orgId, credPurpose, r.credentialEnc!);
  const f = env.DEV === "1" ? devProvider.fetch : undefined;
  const api = neonApiBase(env as ProdlikeEnv);
  return r.provider === "neon" ? neonProvider(credential, config as NeonConfig, { ...(f ? { fetch: f } : {}), ...(api ? { api } : {}) }) : templateProvider(credential, config as TemplateConfig);
}

/** Setup's check: what boxes would branch from, or the provider's error. */
export async function checkDataSource(env: RuntimeEnv, orgId: string): Promise<{ ok: boolean; detail: string; ms: number }> {
  const r = await sourceRow(env, orgId);
  const src = v0Source(r);
  if (!src) return { ok: false, detail: "no data source", ms: 0 };
  const t0 = Date.now();
  try {
    return { ok: true, detail: await (await providerOf(env, orgId, src)).check(), ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 };
  }
}

/**
 * The session's branch: made once, beside its first box (the create job runs this and createFromSnapshot together), or lazily by
 * configure. Never throws: a failure is recorded (state failed) and the session falls back to testing without a branch. A branch made
 * for a session deleted meanwhile is deleted again rather than leaked.
 */
export async function ensureBranch(env: RuntimeEnv, orgId: string, sessionId: string): Promise<BranchView | null> {
  const src = await sessionSource(env, orgId, sessionId);
  if (!src || !isPaidPlan(await planForOrg(env, orgId))) return null;
  // Hosted data past the month's allowance (limits.ts): no new branch; the session tests without production data.
  const paused = await hostedDataPaused(env, orgId);
  if (paused) return (void console.log(`prodlike ${sessionId.slice(0, 8)}: no branch: ${paused}`), viewOf(await branchRow(env, sessionId)));
  const now = Date.now();
  // Claim: one creator at a time. A failed row is retried (configure on the next wake); a creating row older than a minute is
  // taken over (its Worker died). The claim is conditional, so two callers never both create.
  const claim = await env.DB.prepare(
    `insert into session_db_branches (session_id, org_id, provider, build_id, source, state, created_at, updated_at) values (?, ?, ?, ?, ?, 'creating', ?, ?)
     on conflict (session_id) do update set state = 'creating', provider = excluded.provider, build_id = excluded.build_id, source = excluded.source, error = null, updated_at = excluded.updated_at
       where session_db_branches.state = 'failed' or (session_db_branches.state = 'creating' and session_db_branches.updated_at < ?)`,
  )
    .bind(sessionId, orgId, src.provider, src.buildId, src.managed ? JSON.stringify(src.config) : null, now, now, now - 60_000)
    .run();
  if (claim.meta.changes !== 1) return viewOf(await branchRow(env, sessionId));
  const t0 = Date.now();
  try {
    const provider = await providerOf(env, orgId, src);
    const b = await provider.create(branchName(sessionId));
    const ms = Date.now() - t0;
    const urlEnc = await sealOrg(env, orgId, urlPurpose(sessionId), b.url);
    const alive = await env.DB.prepare("select 1 as ok from runtime_sessions where id = ? and deleting = 0").bind(sessionId).first();
    if (!alive) {
      await provider.remove(b.ref);
      await env.DB.prepare("delete from session_db_branches where session_id = ?").bind(sessionId).run();
      console.log(`prodlike ${sessionId.slice(0, 8)}: branch ${b.ref} made for a deleted session; removed`);
      return null;
    }
    await env.DB.prepare("update session_db_branches set state = 'ready', ref = ?, url_enc = ?, create_ms = ?, error = null, updated_at = ? where session_id = ?")
      .bind(b.ref, urlEnc, ms, Date.now(), sessionId)
      .run();
    console.log(`prodlike ${sessionId.slice(0, 8)}: ${src.provider} branch ${b.ref} ready in ${ms} ms`);
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
    await env.DB.prepare("update session_db_branches set state = 'failed', error = ?, updated_at = ? where session_id = ?").bind(message, Date.now(), sessionId).run();
    console.error(`prodlike ${sessionId.slice(0, 8)}: branch failed, local testing instead: ${message.slice(0, 200)}`);
  }
  return viewOf(await branchRow(env, sessionId));
}

const viewOf = (r: BranchRow | null): BranchView | null => (r ? { state: r.state, provider: r.provider, ref: r.ref, createMs: r.create_ms, error: r.error, createdAt: r.created_at } : null);

export const branchView = async (env: RuntimeEnv, sessionId: string) => viewOf(await branchRow(env, sessionId));

/**
 * For configure: the session's branch URL under the data source's variable (DATABASE_URL by default), plus PREVIEW_ENV_DB_BRANCH with its
 * name so the agent knows it is on a branch. Makes the branch if nothing has (a data source added after the session started, a failed
 * try), and waits for one the create job is still making. Empty without a data source or when no branch can be had.
 */
export async function branchEnv(env: RuntimeEnv, orgId: string, sessionId: string): Promise<Record<string, string>> {
  let r = await branchRow(env, sessionId);
  const src = await sessionSource(env, orgId, sessionId);
  if (!src || !isPaidPlan(await planForOrg(env, orgId))) return {};
  if (!r || r.state === "failed") {
    await ensureBranch(env, orgId, sessionId);
    r = await branchRow(env, sessionId);
  }
  for (const end = Date.now() + CONFIGURE_WAIT_MS; r?.state === "creating" && Date.now() < end;) {
    await new Promise((res) => setTimeout(res, 250));
    r = await branchRow(env, sessionId);
  }
  if (r?.state !== "ready" || !r.url_enc || !r.ref) return {};
  return { [src.envVar]: await openOrg(env, orgId, urlPurpose(sessionId), r.url_enc), PREVIEW_ENV_DB_BRANCH: r.ref };
}

/** For the destroy job: deletes the session's branch at the provider, then its row. Throws to have the job retried (a leak costs money). */
export async function dropBranch(env: RuntimeEnv, orgId: string, sessionId: string) {
  // Branches of A/B runs that never reported (the agent stopped mid-run) go with the session.
  const { results: runs } = await env.DB.prepare("select id, branches from prodlike_runs where session_id = ? and branches is not null").bind(sessionId).all<{ id: string; branches: string }>();
  for (const run of runs) {
    await dropRunBranches(env, orgId, sessionId, Object.values(JSON.parse(run.branches) as Record<string, string>));
    await env.DB.prepare("update prodlike_runs set branches = null where id = ?").bind(run.id).run();
  }
  const r = await branchRow(env, sessionId);
  if (!r) return;
  // Still being made: its creator records the ref (or, seeing the session deleting, removes it itself). Retry until then; a creator
  // silent for a minute died, and the branch is found by its name.
  if (r.state === "creating" && !r.ref && r.updated_at > Date.now() - 60_000) throw new Error(`prodlike: branch of session ${sessionId} is still being made`);
  const src = await droppingSource(env, orgId, sessionId, r);
  const ref = r.ref ?? (r.state === "failed" || !src ? null : await (await providerOf(env, orgId, src)).find(branchName(sessionId)));
  if (ref) {
    if (!src) throw new Error(`prodlike: branch ${ref} of session ${sessionId} has no data source to delete it with`);
    await (await providerOf(env, orgId, src)).remove(ref);
    console.log(`prodlike ${sessionId.slice(0, 8)}: branch ${ref} deleted`);
  }
  await env.DB.prepare("delete from session_db_branches where session_id = ?").bind(sessionId).run();
}

// ---- an A/B run's own branches (gate.ts)

/** The names of an A/B run's branches: the session's, then the run and the half, so each run starts from the parent afresh. */
export const runBranchNames = (sessionId: string, runId: string) => {
  const name = (half: "base" | "head") => `${branchName(sessionId)}_${runId.replaceAll("-", "").slice(0, 8)}${half[0]}`;
  return { base: name("base"), head: name("head") };
};

export type RunBranches = { envVar: string; base: { ref: string; url: string }; head: { ref: string; url: string } };

/**
 * Two fresh branches of the parent for an A/B run, made in parallel: base and head each start from scrubbed production, untouched by
 * the agent's own branch or by the other half. Null without an enabled data source, or with hosted data paused (the run then shares the
 * box's branch). The caller records `runBranchNames` before this, so whatever a failure leaves behind (a half made, or one that failed
 * after its branch existed) is found by name and deleted by `dropRunBranches`.
 */
export async function runBranches(env: RuntimeEnv, orgId: string, sessionId: string, runId: string): Promise<RunBranches | null> {
  const src = await sessionSource(env, orgId, sessionId);
  if (!src || (await hostedDataPaused(env, orgId))) return null;
  const provider = await providerOf(env, orgId, src);
  const names = runBranchNames(sessionId, runId);
  const t0 = Date.now();
  const [base, head] = await Promise.all([provider.create(names.base), provider.create(names.head)]);
  console.log(`prodlike ${sessionId.slice(0, 8)}: run ${runId.slice(0, 8)} branches ${base.ref}, ${head.ref} in ${Date.now() - t0} ms`);
  return { envVar: src.envVar, base: { ref: base.ref, url: base.url }, head: { ref: head.ref, url: head.url } };
}

/** Deletes an A/B run's branches by name (looked up at the provider: a half may have been made by a create that then failed). Throws if the provider cannot: the caller keeps the names to retry. */
export async function dropRunBranches(env: RuntimeEnv, orgId: string, sessionId: string, names: string[]) {
  if (!names.length) return;
  const src = await droppingSource(env, orgId, sessionId, await branchRow(env, sessionId));
  if (!src) throw new Error("prodlike: run branches without a data source to delete them with");
  const provider = await providerOf(env, orgId, src);
  await Promise.all(
    names.map(async (name) => {
      const ref = await provider.find(name);
      if (ref) await provider.remove(ref);
    }),
  );
}

/** One branch from the masked parent for a candidate. The run records the name before provisioning. */
export async function candidateDatabase(env: RuntimeEnv, orgId: string, sessionId: string, name: string) {
  const src = await sessionSource(env, orgId, sessionId);
  if (!src) return null;
  if (await hostedDataPaused(env, orgId)) throw new Error("Hosted verification data is paused");
  const db = await (await providerOf(env, orgId, src)).create(name);
  return { envVar: src.envVar, url: db.url };
}
