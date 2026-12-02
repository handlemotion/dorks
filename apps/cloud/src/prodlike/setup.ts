// Prod-like testing, v1 (docs/prod-like-testing.md, "Setup"): where the Verification's masked copies of production come from.
//
// The org decides where copies are kept (Settings › Verification): hosted by Dorks (one Neon project per org in Dorks' Neon
// organization, in a region), or the team's own Neon (Connect Neon, src/prodlike/neonAuth.ts). Everything else is the build's (its
// page, Verification): its production (a read-only URL, sealed; or a Neon project with the team's own Neon), the masked parent its
// sessions branch from, the columns found and the masking rules. Two builds of one org are two apps with two productions.
//
//   1. The setup agent drafts the build's Verification (machine_draft previewEnv); on approval the session that drafted it shows a
//      secure form for production's read URL, and the URL goes to that build. The owner may also set it on the build's page.
//   2. The first copy (src/prodlike/build.ts) samples the columns, applies the default masks, checks, and becomes the build's parent;
//      the "Refresh Verification data nightly" automation rebuilds every build's copy. A session branches from its build's parent.
//
// Teams cloud sessions get verification database branches.
import { createAutomation, getAutomation, nextRunAt, updateAutomation, type AutomationRow } from "../automations/store";
import { entitlementsFor, isPaidPlan, planForOrg } from "../entitlements";
import type { RuntimeEnv } from "../runtime/env";
import { openOrg, sealOrg } from "../runtime/secrets";
import { buildParent, defaultBranch, deleteBranch, fdwOptions, scrubbedName, type BuildStats, type NeonSource, type Source } from "./build";
import { hostedConfigured, neonApiBase, neonBearer, NotConnected, oauthConfigured, revoke, sealToken, type NeonToken, type ProdlikeEnv } from "./neonAuth";
import { requestPlatformInput } from "../runtime/inputs";
import { sessionCard } from "../runtime/chatCards";
import { getSession } from "../runtime/lifecycle";
import { twinCents } from "../entitlements";
import { prodlikeAllowance, type ProdlikeAllowanceView } from "./limits";
import { neonApi, neonHttpSql, ProviderError, type NeonApi } from "./providers";
import { checkRules, draftRules, ScrubError, STRATEGY_TEXT, type Column, type Rule, type RuleView } from "./scrub";
import { devProvider } from "./store";

/** The org's row: where copies are kept, the Neon connection, the salt, the copy project, parents still to delete. */
type OrgRow = {
  org_id: string;
  token_enc: string | null;
  neon_org_id: string | null;
  connected_by: string | null;
  connected_at: number | null;
  salt_enc: string;
  retired: string;
  mode: "connect" | "hosted";
  region: string | null;
  project_id: string | null;
  usage_snapshot: string | null;
  updated_at: number;
};
/** A build's production: what it is copied from, and the masked parent its sessions branch from. */
type ProdRow = {
  org_id: string;
  build_id: string;
  source: string | null;
  source_url_enc: string | null;
  columns: string | null;
  rules: string | null;
  rules_by: string | null;
  rules_at: number | null;
  parent: string | null;
  updated_by: string | null;
  updated_at: number;
};
/** One copy run (prodlike_builds, the table's name from before copies were per build). */
type CopyRow = {
  id: string;
  org_id: string;
  build_id: string | null;
  state: "queued" | "running" | "ready" | "failed";
  trigger: "setup" | "manual" | "automation";
  by: string | null;
  automation_run_id: string | null;
  branch_id: string | null;
  branch_name: string | null;
  stats: string | null;
  error: string | null;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
};
type Parent = { branchId: string; name: string; buildId: string; builtAt: number };
/** A parent still to delete (Neon refuses while sessions branch from it). */
type Retired = { projectId: string; branchId: string; name: string };
/** What build_prodlike.source holds: a URL source's project is the org's copy project (project_id), filled in when it is used. */
type StoredSource = NeonSource | { kind: "url"; database: string };

export const REFRESH_SYSTEM = "prodlike_refresh";
export const REFRESH_NAME = "Refresh Verification data nightly";
/** A copy running longer than this died with its Worker: the next look marks it failed and deletes its branch. */
const STALE_MS = 20 * 60_000;
const SALT = "prodlike-salt";
const urlPurpose = (buildId: string) => `prodlike-source-url|${buildId}`;
const COPY_PROJECT = "dorks-prodlike";

export class SetupError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const refuse = (status: number, code: string, message: string): never => {
  throw new SetupError(status, code, message);
};

/** Verification is a Teams entitlement. */
export const prodlikeAllowed = async (env: RuntimeEnv, orgId: string) => isPaidPlan(await planForOrg(env, orgId));
export const PLAN_MESSAGE = "Production-like testing comes with Dorks Teams. Upgrade to set it up.";
export async function requirePlan(env: RuntimeEnv, orgId: string) {
  if (!(await prodlikeAllowed(env, orgId))) refuse(403, "plan_required", PLAN_MESSAGE);
}

const orgRow = (env: RuntimeEnv, orgId: string) => env.DB.prepare("select * from org_prodlike where org_id = ?").bind(orgId).first<OrgRow>();
const prodRow = (env: RuntimeEnv, orgId: string, buildId: string) => env.DB.prepare("select * from build_prodlike where org_id = ? and build_id = ?").bind(orgId, buildId).first<ProdRow>();
const parse = <T>(s: string | null, d: T): T => (s ? (JSON.parse(s) as T) : d);
const branchesOf = async (env: RuntimeEnv, orgId: string, buildId?: string) =>
  (buildId
    ? await env.DB.prepare("select count(*) as n from session_db_branches where org_id = ? and build_id = ?").bind(orgId, buildId).first<{ n: number }>()
    : await env.DB.prepare("select count(*) as n from session_db_branches where org_id = ?").bind(orgId).first<{ n: number }>()
  )?.n ?? 0;

async function ensureRow(env: RuntimeEnv, orgId: string): Promise<OrgRow> {
  const r = await orgRow(env, orgId);
  if (r) return r;
  const salt = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(24))));
  await env.DB.prepare("insert into org_prodlike (org_id, salt_enc, updated_at) values (?, ?, ?) on conflict (org_id) do nothing")
    .bind(orgId, await sealOrg(env, orgId, SALT, salt), Date.now())
    .run();
  return (await orgRow(env, orgId))!;
}

/** The build, when it is this org's. */
async function ownBuild(env: RuntimeEnv, orgId: string, buildId: string) {
  const b = await env.DB.prepare("select id, name from builds where id = ? and org_id = ?").bind(buildId, orgId).first<{ id: string; name: string }>();
  if (!b) refuse(404, "not_found", "No such build");
  return b!;
}

/** Neon's API as the org (DEV=1 may point it at a stand-in). */
async function neonFor(env: ProdlikeEnv, orgId: string): Promise<NeonApi> {
  let bearer: string;
  try {
    bearer = await neonBearer(env, orgId);
  } catch (e) {
    if (e instanceof NotConnected) refuse(409, "not_connected", e.message);
    throw e;
  }
  const api = neonApiBase(env);
  return neonApi(bearer!, { ...(api ? { api } : {}), ...(env.DEV === "1" && devProvider.fetch ? { fetch: devProvider.fetch } : {}) });
}

/** The full source of a build: a URL source lives in the org's copy project. Null without one (or before the project exists). */
function sourceOf(org: OrgRow | null, stored: StoredSource | null): Source | null {
  if (!stored) return null;
  if (stored.kind === "neon") return stored;
  return org?.project_id ? { kind: "url", projectId: org.project_id, database: stored.database } : null;
}

/** Parents of any build that are no longer used: deleted now, or kept on the org's list until Neon lets them go. */
async function retire(env: ProdlikeEnv, orgId: string, add: Retired[], neon?: NeonApi | null) {
  const org = await orgRow(env, orgId);
  if (!org) return;
  const all = [...parse<Retired[]>(org.retired, []).filter((x) => x.projectId), ...add];
  if (!all.length) return;
  neon ??= await neonFor(env, orgId).catch(() => null);
  const kept: Retired[] = [];
  for (const x of all) if (!neon || !(await deleteBranch(neon, x.projectId, x.branchId).catch(() => false))) kept.push(x);
  await env.DB.prepare("update org_prodlike set retired = ? where org_id = ?").bind(JSON.stringify(kept), orgId).run();
}

// ---------------------------------------------------------------- connect

/** Stores the org's Neon connection (an OAuth token from the callback, or an API key the owner chose to paste) after a check call. */
export async function connect(env: ProdlikeEnv, orgId: string, token: NeonToken, by: string) {
  const bearer = token.method === "oauth" ? token.access : token.apiKey;
  const api = neonApiBase(env);
  const neon = neonApi(bearer, { ...(api ? { api } : {}), ...(env.DEV === "1" && devProvider.fetch ? { fetch: devProvider.fetch } : {}) });
  // A personal key (or OAuth token) in several Neon organizations lists projects per organization: any one of them proves it works.
  const orgs = await neonOrgs(neon);
  const probe = await neon.call("GET", `/projects?limit=1${orgs.length ? `&org_id=${encodeURIComponent(orgs[0].id)}` : ""}`);
  if (probe.status === 401 || probe.status === 403) refuse(400, "invalid", "Neon did not accept this sign-in");
  if (probe.status !== 200) neon.fail("projects", probe);
  const existing = await ensureRow(env, orgId);
  if (existing.mode === "hosted" && existing.project_id) refuse(409, "conflict", "This team keeps its copies hosted by Dorks: delete them first to connect your own Neon");
  await env.DB.prepare("update org_prodlike set token_enc = ?, neon_org_id = ?, connected_by = ?, connected_at = ?, mode = 'connect', updated_at = ? where org_id = ?")
    .bind(await sealToken(env, orgId, token), orgs.length === 1 ? orgs[0].id : null, by, Date.now(), Date.now(), orgId)
    .run();
}

export function checkApiKey(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{16,256}$/.test(raw.trim())) refuse(400, "invalid", "That is not a Neon API key");
  return (raw as string).trim();
}

/** The Neon organizations the token sees; [] for an org API key (it sees its own org's projects directly). */
async function neonOrgs(neon: NeonApi): Promise<{ id: string; name: string }[]> {
  const r = await neon.call<{ organizations?: { id: string; name: string }[] }>("GET", "/users/me/organizations");
  return r.status === 200 ? (r.body.organizations ?? []) : [];
}

export type NeonProject = { id: string; name: string; region: string | null; orgId: string | null; orgName: string | null; createdAt: string | null; copy: boolean };

/** The projects the owner can pick a build's production from, across their Neon organizations. Dorks' own copy project is marked. */
export async function listProjects(env: ProdlikeEnv, orgId: string): Promise<NeonProject[]> {
  const neon = await neonFor(env, orgId);
  const orgs = await neonOrgs(neon);
  const lists = orgs.length ? orgs.map((o) => ({ q: `org_id=${encodeURIComponent(o.id)}&`, o })) : [{ q: "", o: null }];
  const out: NeonProject[] = [];
  for (const { q, o } of lists) {
    const r = await neon.call<{ projects: { id: string; name: string; region_id?: string; created_at?: string }[] }>("GET", `/projects?${q}limit=100`);
    if (r.status !== 200) neon.fail("projects", r);
    for (const p of r.body.projects)
      out.push({ id: p.id, name: p.name, region: p.region_id ?? null, orgId: o?.id ?? null, orgName: o?.name ?? null, createdAt: p.created_at ?? null, copy: p.name === COPY_PROJECT });
  }
  return out;
}

/**
 * The org's copy project, made on first use: hosted, the org's own project in Dorks' Neon organization (one per org, nothing shared
 * with another org), in its region; with its own Neon, a project of Dorks' in the team's account (the Neon organization they name,
 * else the only one, else the first their sign-in lists).
 */
async function ensureCopyProject(env: ProdlikeEnv, org: OrgRow, neonOrgId?: unknown): Promise<string> {
  if (org.project_id) return org.project_id;
  const neon = await neonFor(env, org.org_id);
  let id: string | null = null;
  if (org.mode === "hosted") {
    const made = await neon.call<{ project: { id: string }; operations?: { id: string; status: string }[] }>("POST", "/projects", {
      project: { name: `dorks-twin-${org.org_id}`, pg_version: 17, ...(org.region ? { region_id: org.region } : {}), ...(env.DORKS_NEON_ORG_ID ? { org_id: env.DORKS_NEON_ORG_ID } : {}) },
    });
    if (made.status !== 201 && made.status !== 200) neon.fail("create the team's project", made);
    await neon.settle(made.body.project.id, made.body.operations);
    id = made.body.project.id;
  } else {
    const orgs = await neonOrgs(neon);
    const neonOrg = typeof neonOrgId === "string" && orgs.some((o) => o.id === neonOrgId) ? neonOrgId : (org.neon_org_id ?? orgs[0]?.id ?? null);
    id = (await listProjects(env, org.org_id)).find((p) => p.copy && (!neonOrg || p.orgId === neonOrg))?.id ?? null;
    if (!id) {
      const made = await neon.call<{ project: { id: string }; operations?: { id: string; status: string }[] }>("POST", "/projects", {
        project: { name: COPY_PROJECT, pg_version: 17, ...(neonOrg ? { org_id: neonOrg } : {}) },
      });
      if (made.status !== 201 && made.status !== 200) neon.fail("create the copy's project", made);
      await neon.settle(made.body.project.id, made.body.operations);
      id = made.body.project.id;
    }
  }
  await env.DB.prepare("update org_prodlike set project_id = ?, updated_at = ? where org_id = ?").bind(id, Date.now(), org.org_id).run();
  return id!;
}

// ---------------------------------------------------------------- a build's production

/**
 * A build's production: {url} (any Postgres, read-only; hosted or the team's own Neon), or, with the team's own Neon, {projectId} (its
 * default branch and database unless they name others). Saves it, queues the build's first copy and turns the nightly refresh on.
 * An org that has not chosen where copies are kept gets hosted, in Neon's default region, when the server offers it. Returns the copy's id.
 */
export async function chooseSource(env: ProdlikeEnv, orgId: string, buildId: string, body: Record<string, unknown>, by: string): Promise<string> {
  await requirePlan(env, orgId);
  await ownBuild(env, orgId, buildId);
  if (typeof body.url === "string")
    try {
      fdwOptions(body.url);
    } catch (e) {
      refuse(400, "invalid", e instanceof Error ? e.message : String(e));
    }
  let org = await orgRow(env, orgId);
  const own = org?.mode === "connect" && !!org.token_enc;
  if (typeof body.url !== "string" && !own) refuse(409, "not_connected", "Connect Neon to copy a Neon project, or give production's read-only URL");
  if (!org || (org.mode !== "hosted" && !own)) {
    if (!hostedConfigured(env)) refuse(409, "not_connected", "Choose where copies are kept in Settings › Verification first");
    await chooseHosted(env, orgId, { by });
    org = (await orgRow(env, orgId))!;
  }
  let stored: StoredSource;
  let urlEnc: string | null = null;
  if (typeof body.url === "string") {
    await ensureCopyProject(env, org, body.neonOrgId);
    stored = { kind: "url", database: "neondb" };
    urlEnc = await sealOrg(env, orgId, urlPurpose(buildId), body.url);
  } else {
    if (typeof body.projectId !== "string" || !/^[a-z0-9-]{1,64}$/.test(body.projectId)) refuse(400, "invalid", "Choose a Neon project");
    const neon = await neonFor(env, orgId);
    const projectId = body.projectId as string;
    const branch = typeof body.branchId === "string" ? { id: body.branchId } : await defaultBranch(neon, projectId).catch(() => refuse(404, "not_found", "No such Neon project"));
    const dbs = await neon.call<{ databases: { name: string }[] }>("GET", `/projects/${encodeURIComponent(projectId)}/branches/${branch.id}/databases`);
    if (dbs.status !== 200) neon.fail("databases", dbs);
    const names = dbs.body.databases.map((d) => d.name);
    const database = typeof body.database === "string" ? body.database : (names.find((n) => n !== "postgres") ?? names[0]);
    if (!database || !names.includes(database)) refuse(400, "invalid", `No database ${String(body.database ?? "")} in that project`);
    stored = { kind: "neon", projectId, branchId: branch.id, database };
  }
  const r = await prodRow(env, orgId, buildId);
  // A new URL is always a new production (the old one is sealed, so it cannot be compared): what was built from the old one goes.
  const changed = !r || r.source !== JSON.stringify(stored) || urlEnc !== null;
  const oldParent = parse<Parent | null>(r?.parent ?? null, null);
  if (r && changed && oldParent) {
    const busy = await branchesOf(env, orgId, buildId);
    if (busy) refuse(409, "conflict", `${busy} session(s) still have a database branch of this build's copy; try again once they end`);
    const old = sourceOf(org, parse<StoredSource | null>(r.source, null));
    if (old) await retire(env, orgId, [{ projectId: old.projectId, branchId: oldParent.branchId, name: oldParent.name }]);
  }
  const sameKind = r && parse<StoredSource | null>(r.source, null)?.kind === stored.kind;
  await env.DB.prepare(
    `insert into build_prodlike (org_id, build_id, source, source_url_enc, updated_by, updated_at) values (?, ?, ?, ?, ?, ?)
     on conflict (org_id, build_id) do update set source = excluded.source, source_url_enc = excluded.source_url_enc, updated_by = excluded.updated_by, updated_at = excluded.updated_at
       ${changed ? ", parent = null" : ""}${changed && !sameKind ? ", columns = null, rules = null, rules_by = null, rules_at = null" : ""}`,
  )
    .bind(orgId, buildId, JSON.stringify(stored), urlEnc ?? r?.source_url_enc ?? null, by, Date.now())
    .run();
  // The session that asked for it has its answer: its form closes.
  await env.DB.prepare("update runtime_input_requests set status = 'dismissed', decided_at = ? where org_id = ? and custody = 'twin_url' and custody_ref = ? and status = 'pending'")
    .bind(Date.now(), orgId, buildId)
    .run();
  const id = await queueCopy(env, orgId, buildId, "setup", by);
  await ensureRefreshAutomation(env, orgId, typeof body.timezone === "string" ? body.timezone : "UTC");
  return id;
}

/** The owner's review of a build's masks: their strategies over the columns its last copy found. A new copy applies them (queued here). */
export async function saveRules(env: ProdlikeEnv, orgId: string, buildId: string, input: unknown, by: string): Promise<string> {
  await requirePlan(env, orgId);
  const r = await prodRow(env, orgId, buildId);
  const columns = parse<Column[]>(r?.columns ?? null, []);
  if (!r || !columns.length) refuse(409, "conflict", "Nothing to review yet: the first copy finds the columns");
  let rules: Rule[];
  try {
    rules = checkRules(columns, input);
  } catch (e) {
    if (e instanceof ScrubError) refuse(400, "invalid", e.message);
    throw e;
  }
  await env.DB.prepare("update build_prodlike set rules = ?, rules_by = ?, rules_at = ?, updated_at = ? where org_id = ? and build_id = ?")
    .bind(JSON.stringify(rules!), by, Date.now(), Date.now(), orgId, buildId)
    .run();
  return queueCopy(env, orgId, buildId, "manual", by);
}

/**
 * A build's production goes: its parent (deleted, or kept on the org's list until no session branches from it), the sealed URL, its
 * columns and rules, its copies. Refused while its sessions have branches, unless forced (the build itself was deleted).
 */
export async function removeBuildProduction(env: ProdlikeEnv, orgId: string, buildId: string, opts: { force?: boolean } = {}) {
  const r = await prodRow(env, orgId, buildId);
  if (!r) {
    if (!opts.force) refuse(404, "not_found", "This build has no production database");
    return;
  }
  if (!opts.force) {
    const busy = await branchesOf(env, orgId, buildId);
    if (busy) refuse(409, "conflict", `${busy} session(s) still have a database branch of this build's copy; it goes with each session. Try again after.`);
  }
  const org = await orgRow(env, orgId);
  const parent = parse<Parent | null>(r.parent, null);
  const source = sourceOf(org, parse<StoredSource | null>(r.source, null));
  const half = await env.DB.prepare("select branch_id from prodlike_builds where org_id = ? and build_id = ? and state in ('queued', 'running') and branch_id is not null")
    .bind(orgId, buildId)
    .all<{ branch_id: string }>();
  const gone: Retired[] = source
    ? [
        ...(parent ? [{ projectId: source.projectId, branchId: parent.branchId, name: parent.name }] : []),
        ...half.results.map((x) => ({ projectId: source.projectId, branchId: x.branch_id, name: "" })),
      ]
    : [];
  await env.DB.batch([
    env.DB.prepare("delete from build_prodlike where org_id = ? and build_id = ?").bind(orgId, buildId),
    // A copy still running finds no row to publish to and deletes its branch (runBuild).
    env.DB.prepare("delete from prodlike_builds where org_id = ? and build_id = ?").bind(orgId, buildId),
    env.DB.prepare("update runtime_input_requests set status = 'dismissed', decided_at = ? where org_id = ? and custody = 'twin_url' and custody_ref = ? and status = 'pending'").bind(
      Date.now(),
      orgId,
      buildId,
    ),
  ]);
  await retire(env, orgId, gone);
}

// ---------------------------------------------------------------- copies

/** Queues a copy of a build's production, or returns the one already queued or running. */
export async function queueCopy(env: ProdlikeEnv, orgId: string, buildId: string, trigger: CopyRow["trigger"], by: string | null, automationRunId?: string): Promise<string> {
  await requirePlan(env, orgId);
  const org = await orgRow(env, orgId);
  if (org?.mode !== "hosted" && !org?.token_enc) refuse(409, "not_connected", "Choose where copies are kept in Settings › Verification first");
  const r = await prodRow(env, orgId, buildId);
  if (!r?.source) refuse(409, "no_source", "Give this build's production database first");
  const busy = await env.DB.prepare("select id from prodlike_builds where org_id = ? and build_id = ? and state in ('queued', 'running') and created_at > ? order by created_at desc limit 1")
    .bind(orgId, buildId, Date.now() - STALE_MS)
    .first<{ id: string }>();
  if (busy) return busy.id;
  const id = crypto.randomUUID();
  await env.DB.prepare("insert into prodlike_builds (id, org_id, build_id, state, trigger, by, automation_run_id, created_at) values (?, ?, ?, 'queued', ?, ?, ?, ?)")
    .bind(id, orgId, buildId, trigger, by, automationRunId ?? null, Date.now())
    .run();
  await env.RUNTIME_JOBS.send({ prodlikeBuild: id });
  return id;
}

/** The nightly refresh (and Run now): a new copy of every build that has a production database. */
export async function queueRefresh(env: ProdlikeEnv, orgId: string, by: string | null, automationRunId?: string): Promise<string[]> {
  const { results } = await env.DB.prepare("select build_id from build_prodlike where org_id = ? and source is not null").bind(orgId).all<{ build_id: string }>();
  if (!results.length) refuse(409, "no_source", "No build has a production database");
  const ids: string[] = [];
  for (const r of results) ids.push(await queueCopy(env, orgId, r.build_id, "automation", by, automationRunId));
  return ids;
}

export type ProdlikeMessage = { prodlikeBuild: string };

/** The queue consumer's step: one copy, start to end (the consumer has 15 minutes of wall time). Never throws for a copy that fails. */
export async function runBuild(env: ProdlikeEnv, copyId: string) {
  const b = await env.DB.prepare("select * from prodlike_builds where id = ?").bind(copyId).first<CopyRow>();
  if (!b || b.state === "ready" || b.state === "failed") return;
  const now = Date.now();
  if (b.state === "running") {
    // Redelivered: still running elsewhere, or its Worker died (stale): then it is failed, and its half-made branch deleted.
    if ((b.started_at ?? 0) > now - STALE_MS) return;
    await finish(env, b, "failed", "The copy stopped before it finished (its Worker ended); the next refresh tries again.");
    await dropHalfBranch(env, b);
    return;
  }
  const claim = await env.DB.prepare("update prodlike_builds set state = 'running', started_at = ? where id = ? and state = 'queued'").bind(now, copyId).run();
  if (claim.meta.changes !== 1) return;
  try {
    if (!(await prodlikeAllowed(env, b.org_id))) throw new SetupError(403, "plan_required", PLAN_MESSAGE);
    if (!b.build_id) throw new SetupError(409, "no_source", "This copy is of no build");
    const org = await orgRow(env, b.org_id);
    const r = await prodRow(env, b.org_id, b.build_id);
    if (!org || !r?.source) throw new SetupError(409, "no_source", "This build has no production database");
    // A URL source's project went (the org moved region): made again now.
    if (parse<StoredSource>(r.source, null as never).kind === "url" && !org.project_id) org.project_id = await ensureCopyProject(env, org);
    const source = sourceOf(org, parse<StoredSource>(r.source, null as never))!;
    const neon = await neonFor(env, b.org_id);
    const salt = await openOrg(env, b.org_id, SALT, org.salt_enc);
    const sourceUrl = r.source_url_enc ? await openOrg(env, b.org_id, urlPurpose(b.build_id), r.source_url_enc) : undefined;
    const sql = neonHttpSql(env.DEV === "1" && devProvider.fetch ? devProvider.fetch : fetch);
    const built = await buildParent(
      {
        neon,
        sql,
        log: (l) => console.log(`prodlike copy ${copyId.slice(0, 8)}: ${l}`),
        onBranch: async (id, name) => void (await env.DB.prepare("update prodlike_builds set branch_id = ?, branch_name = ? where id = ?").bind(id, name, copyId).run()),
      },
      source,
      // Rules nobody reviewed are the defaults: worked out again each copy, so better defaults reach them.
      r.rules_by ? parse<Rule[]>(r.rules, []) : [],
      salt,
      { sourceUrl, name: `${scrubbedName()}-${b.build_id.slice(0, 4)}${copyId.slice(0, 4)}` },
    );
    // Published only while the build still has this production (removed or replaced meanwhile: the copy goes again).
    const old = parse<Parent | null>(r.parent, null);
    const parent: Parent = { branchId: built.branchId, name: built.branchName, buildId: copyId, builtAt: Date.now() };
    const { meta } = await env.DB.prepare("update build_prodlike set parent = ?, columns = ?, rules = ?, updated_at = ? where org_id = ? and build_id = ? and source = ?")
      .bind(JSON.stringify(parent), JSON.stringify(built.columns), JSON.stringify(built.rules), Date.now(), b.org_id, b.build_id, r.source)
      .run();
    if (meta.changes !== 1) {
      await retire(env, b.org_id, [{ projectId: source.projectId, branchId: built.branchId, name: built.branchName }], neon);
      throw new SetupError(409, "conflict", "The build's production database changed while it was copied");
    }
    // Sessions created from now on branch from it. The old parent can go once no session branches from it.
    await retire(env, b.org_id, old && old.branchId !== built.branchId ? [{ projectId: source.projectId, branchId: old.branchId, name: old.name }] : [], neon);
    await env.DB.prepare("update prodlike_builds set stats = ? where id = ?").bind(JSON.stringify(built.stats), copyId).run();
    await finish(env, b, "ready", null, built.stats);
  } catch (e) {
    const message = (e instanceof Error ? e.message : String(e)).slice(0, 1000);
    console.error(`prodlike copy ${copyId.slice(0, 8)} failed: ${message.slice(0, 300)}`);
    await finish(env, b, "failed", message);
  }
}

async function dropHalfBranch(env: ProdlikeEnv, b: CopyRow) {
  if (!b.branch_id || !b.build_id) return;
  const source = sourceOf(await orgRow(env, b.org_id), parse<StoredSource | null>((await prodRow(env, b.org_id, b.build_id))?.source ?? null, null));
  if (source) await retire(env, b.org_id, [{ projectId: source.projectId, branchId: b.branch_id, name: b.branch_name ?? "" }]);
}

async function finish(env: RuntimeEnv, b: CopyRow, state: "ready" | "failed", error: string | null, stats?: BuildStats) {
  await env.DB.prepare("update prodlike_builds set state = ?, error = ?, finished_at = ? where id = ?").bind(state, error, Date.now(), b.id).run();
  // The refresh automation's run shows how its copies went: failed with the reason, or a summary of each.
  if (b.automation_run_id)
    await (
      state === "failed"
        ? env.DB.prepare("update automation_runs set status = 'failed', error = ? where id = ?").bind(`The refresh failed: ${error}`, b.automation_run_id)
        : env.DB.prepare("update automation_runs set summary = substr(summary || ?, 1, 300) where id = ?").bind(
            `, rebuilt: ${stats!.tables} tables, ${stats!.masked} masked columns, ${Math.round(stats!.ms / 1000)} s`,
            b.automation_run_id,
          )
    ).run();
}

// ---------------------------------------------------------------- the refresh automation

async function refreshAutomation(env: RuntimeEnv, orgId: string): Promise<AutomationRow | null> {
  const r = await env.DB.prepare("select id from automations where org_id = ? and system = ?").bind(orgId, REFRESH_SYSTEM).first<{ id: string }>();
  return r ? getAutomation(env, orgId, r.id) : null;
}

/** "Refresh Verification data nightly": every day at 03:00 in the owner's time zone, on. Made once; the owner may turn it off. */
export async function ensureRefreshAutomation(env: RuntimeEnv, orgId: string, timezone: string): Promise<string> {
  const have = await refreshAutomation(env, orgId);
  if (have) return have.id;
  const input = (name: string, tz: string) => ({
    mode: "chat",
    name,
    enabled: true,
    triggers: [{ kind: "schedule", every: "day", day: 1, time: "03:00", timezone: tz }],
    instructions:
      "Verification: copies each build's production again (its page, Verification), masked and checked, then publishes it as what that build's sessions branch from. Runs no agent. Sessions already running keep the copy they started on.",
  });
  let id: string | null = null;
  for (const [name, tz] of [
    [REFRESH_NAME, timezone],
    [REFRESH_NAME, "UTC"],
    [`${REFRESH_NAME} (Dorks)`, "UTC"],
  ]) {
    try {
      id = await createAutomation(env, orgId, input(name, tz));
      break;
    } catch (e) {
      if (!(e instanceof Error && /conflict|time zone|already/i.test(`${(e as { code?: string }).code ?? ""} ${e.message}`))) throw e;
    }
  }
  if (!id) throw new Error("could not create the refresh automation");
  await env.DB.prepare("update automations set system = ? where id = ?").bind(REFRESH_SYSTEM, id).run();
  return id;
}

/** Turns the refresh on or off from the settings page (the Automations page does the same). */
export async function setRefresh(env: RuntimeEnv, orgId: string, enabled: boolean, timezone: string) {
  await requirePlan(env, orgId);
  const id = await ensureRefreshAutomation(env, orgId, timezone);
  await updateAutomation(env, orgId, id, { enabled });
}

// ---------------------------------------------------------------- remove everything

/**
 * Deletes everything: every build's production and parent, the hosted project (or, with the team's own Neon, the copy project Dorks
 * made there), the refresh, the token. Refused while sessions still have branches, unless forced (the org left Teams).
 */
export async function removeSetup(env: ProdlikeEnv, orgId: string, opts: { force?: boolean } = {}): Promise<void> {
  const org = await orgRow(env, orgId);
  if (!org) refuse(404, "not_found", "The Verification is not set up");
  const busy = await branchesOf(env, orgId);
  if (busy && !opts.force) refuse(409, "conflict", `${busy} session(s) still have a database branch; they go with each session. Try again after.`);
  const neon = org!.token_enc || org!.mode === "hosted" ? await neonFor(env, orgId).catch(() => null) : null;
  if (neon) {
    // The copy project is Dorks': in the team's own account (connect), or Dorks' own (hosted: retention ends here). Deleting it
    // deletes every parent and session branch in it.
    if (org!.project_id) {
      const del = await neon.call("DELETE", `/projects/${encodeURIComponent(org!.project_id)}`).catch(() => null);
      if (org!.mode === "hosted" && del && del.status !== 200 && del.status !== 404) refuse(502, "neon_error", `The hosted project could not be deleted (${del.status}); try again`);
    }
    // Builds whose production is a Neon project of the team's: their parents are branches of production.
    const { results } = await env.DB.prepare("select * from build_prodlike where org_id = ?").bind(orgId).all<ProdRow>();
    const parents: Retired[] = [];
    for (const r of results) {
      const s = parse<StoredSource | null>(r.source, null);
      const p = parse<Parent | null>(r.parent, null);
      if (s?.kind === "neon" && p) parents.push({ projectId: s.projectId, branchId: p.branchId, name: p.name });
    }
    for (const x of [...parse<Retired[]>(org!.retired, []), ...parents]) if (x.projectId && x.projectId !== org!.project_id) await deleteBranch(neon, x.projectId, x.branchId).catch(() => false);
  }
  if (org!.token_enc) await revoke(env, orgId, org!.token_enc);
  const auto = await refreshAutomation(env, orgId);
  await env.DB.batch([
    ...(auto ? [env.DB.prepare("delete from automation_runs where automation_id = ?").bind(auto.id), env.DB.prepare("delete from automations where id = ?").bind(auto.id)] : []),
    // Forced: the branches went with the project (or cannot be used); their rows go too, so destroy jobs do not wait on them.
    ...(opts.force ? [env.DB.prepare("delete from session_db_branches where org_id = ? and source is not null").bind(orgId)] : []),
    env.DB.prepare("delete from prodlike_builds where org_id = ?").bind(orgId),
    env.DB.prepare("delete from build_prodlike where org_id = ?").bind(orgId),
    env.DB.prepare("delete from org_prodlike where org_id = ?").bind(orgId),
    env.DB.prepare("update runtime_input_requests set status = 'dismissed', decided_at = ? where org_id = ? and custody = 'twin_url' and status = 'pending'").bind(Date.now(), orgId),
  ]);
}

// ---------------------------------------------------------------- hosted (Dorks runs the Neon project)

/** The data half of a build's Verification (src/prodlike/previewEnvSpec.ts): the variable, the ORM, the migrate command. */
export type TwinDraft = { envVar: string; orm?: string; migrations?: string; evidence?: string };

export type Region = { id: string; name: string; default: boolean };
/** Where a hosted project can live: Neon's own list. */
export async function hostedRegions(env: ProdlikeEnv): Promise<Region[]> {
  if (!hostedConfigured(env)) refuse(503, "not_configured", "The hosted production-like data is not configured on this server");
  const api = neonApiBase(env);
  const neon = neonApi(env.DORKS_NEON_API_KEY!, { ...(api ? { api } : {}), ...(env.DEV === "1" && devProvider.fetch ? { fetch: devProvider.fetch } : {}) });
  const r = await neon.call<{ regions: { region_id: string; name: string; default?: boolean }[] }>("GET", "/regions");
  if (r.status !== 200) neon.fail("regions", r);
  return r.body.regions.map((x) => ({ id: x.region_id, name: x.name, default: !!x.default }));
}

/**
 * The owner chose hosted (Settings, or a build's first production URL): this org's copies live in a Neon project of its own in
 * Dorks' Neon organization, in `region`, made when the first build's production arrives (chooseSource).
 */
export async function chooseHosted(env: ProdlikeEnv, orgId: string, opts: { region?: unknown; by: string | null }) {
  await requirePlan(env, orgId);
  if (!hostedConfigured(env)) refuse(503, "not_configured", "The hosted production-like data is not configured on this server");
  const r = await ensureRow(env, orgId);
  if (r.mode === "connect" && r.token_enc) refuse(409, "conflict", "This team connected its own Neon account: disconnect it first to use the hosted production-like data");
  let region = r.region;
  if (opts.region !== undefined) {
    const regions = await hostedRegions(env);
    if (typeof opts.region !== "string" || !regions.some((x) => x.id === opts.region)) refuse(400, "invalid", `region must be one of ${regions.map((x) => x.id).join(", ")}`);
    region = opts.region as string;
  }
  region ??= (await hostedRegions(env)).find((x) => x.default)?.id ?? null;
  // A project lives in one region: moving it starts a new one. The old one, and every build's copy in it, are deleted; each build
  // with a production is copied again into the new one.
  const moved = !!r.project_id && region !== r.region;
  if (moved) {
    const busy = await branchesOf(env, orgId);
    if (busy) refuse(409, "conflict", `${busy} session(s) still have a database branch in ${r.region}; try again once they end`);
    const neon = await neonFor(env, orgId);
    await neon.call("DELETE", `/projects/${encodeURIComponent(r.project_id!)}`);
    await env.DB.batch([
      env.DB.prepare("update org_prodlike set project_id = null, retired = '[]' where org_id = ?").bind(orgId),
      env.DB.prepare("update build_prodlike set parent = null where org_id = ?").bind(orgId),
    ]);
  }
  await env.DB.prepare("update org_prodlike set mode = 'hosted', region = ?, updated_at = ? where org_id = ?").bind(region, Date.now(), orgId).run();
  if (moved) await queueRefresh(env, orgId, opts.by).catch(() => []);
}

const URL_FIELD = "production_url";
export const URL_REQUEST_TITLE = "Production database for the Verification";

/**
 * A build's Verification with a database variable was approved (src/runtime/builds.ts: a setup agent's draft, or the owner on the
 * build's page): the org goes hosted unless it chose its own Neon, and the session that drafted it, if any, shows a secure form for
 * that build's production read URL. Its custody is the platform's: the value goes straight to the build (custody_ref), never to the
 * bridge or the agent. A build that already has a production is not asked again.
 */
export async function twinApproved(env: ProdlikeEnv, orgId: string, sessionId: string | null, buildId: string, twin: TwinDraft) {
  if (!(await prodlikeAllowed(env, orgId))) return void console.log(`prodlike ${orgId.slice(0, 8)}: Verification approved without a Teams plan; ignored`);
  const r = await ensureRow(env, orgId);
  // With its own Neon the owner picks the build's production on the build's page (a project, or a URL).
  if (r.mode === "connect" && r.token_enc) return;
  if (!hostedConfigured(env)) return void console.log("prodlike: Verification approved but the hosted production-like data is not configured");
  if (r.mode !== "hosted") await chooseHosted(env, orgId, { by: null });
  if (!sessionId || (await prodRow(env, orgId, buildId))?.source) return;
  const s = await getSession(env, sessionId);
  if (!s || s.deleting) return;
  const req = await requestPlatformInput(
    env,
    s,
    "twin_url",
    {
      title: URL_REQUEST_TITLE,
      description: `A read-only connection string to this build's production. Use a read-only user. Dorks masks personal data as it copies (real values are never stored) into a project of the team's own, and gives each session its own branch as ${twin.envVar}. Stored encrypted; the agent never sees it.`,
      fields: [{ name: URL_FIELD, label: "Production read URL", kind: "secret", description: "postgresql://readonly:…@host/db" }],
    },
    buildId,
  );
  await sessionCard(env, sessionId, [req.event], `twin-url|${req.requestId}`);
}

/**
 * The answer to a platform-custody request (src/runtime/inputs.ts answerInput): the value is used here and stored nowhere else.
 * `ref` is the build it was asked for; requests from before it was recorded go to the asking session's build.
 */
export async function custodyAnswered(env: ProdlikeEnv, orgId: string, custody: string, values: Map<string, string>, by: string, ref: string | null, sessionId: string) {
  if (custody !== "twin_url") throw new Error(`unknown custody ${custody}`);
  const url = values.get(URL_FIELD);
  if (!url) refuse(400, "invalid", "The production read URL is required");
  const buildId = ref ?? (await env.DB.prepare("select build_id from runtime_sessions where id = ?").bind(sessionId).first<{ build_id: string | null }>())?.build_id;
  if (!buildId) refuse(409, "conflict", "This session has no build to keep production's copy for");
  await chooseSource(env, orgId, buildId!, { url }, by);
}

/**
 * The minute cron's pass: an org no longer on Teams or above loses its hosted project (retention: nothing is kept for an org that
 * cannot use it); once an hour each hosted project's use since the last reading is recorded in twin_usage, and parents still to
 * delete are tried again.
 */
export async function twinSweep(env: ProdlikeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare("select * from org_prodlike where mode = 'hosted' or retired != '[]' limit 200").all<OrgRow>();
  let removed = 0;
  let recorded = 0;
  for (const r of results) {
    try {
      if (r.mode === "hosted" && !(await prodlikeAllowed(env, r.org_id))) {
        await removeSetup(env, r.org_id, { force: true });
        console.log(`prodlike ${r.org_id.slice(0, 8)}: left Teams; its hosted project was deleted`);
        removed++;
        continue;
      }
      if (new Date(now).getUTCMinutes() !== 7 && env.DEV !== "1") continue;
      if (r.retired !== "[]") await retire(env, r.org_id, []);
      if (r.mode === "hosted" && (await recordTwinUsage(env, r, now))) recorded++;
    } catch (e) {
      console.error(`prodlike sweep ${r.org_id.slice(0, 8)}:`, e instanceof Error ? e.message : e);
    }
  }
  return { removed, recorded };
}

/** storageBytes: the project's size at the reading (Neon's synthetic_storage_size), for the hosted storage allowance (limits.ts). */
type Consumption = { periodStart: string | null; computeSeconds: number; storageByteHours: number; storageBytes?: number };

/** One reading of a hosted project's counters (Neon keeps them per billing period), recorded as the delta since the last one. */
export async function recordTwinUsage(env: ProdlikeEnv, r: Pick<OrgRow, "org_id" | "project_id" | "usage_snapshot">, now = Date.now()): Promise<boolean> {
  const projectId = r.project_id;
  if (!projectId) return false;
  const neon = await neonFor(env, r.org_id);
  const p = await neon.call<{ project: { compute_time_seconds?: number; data_storage_bytes_hour?: number; consumption_period_start?: string; synthetic_storage_size?: number } }>(
    "GET",
    `/projects/${encodeURIComponent(projectId)}`,
  );
  if (p.status !== 200) neon.fail("project", p);
  const cur: Consumption = {
    periodStart: p.body.project.consumption_period_start ?? null,
    computeSeconds: p.body.project.compute_time_seconds ?? 0,
    storageByteHours: p.body.project.data_storage_bytes_hour ?? 0,
    storageBytes: p.body.project.synthetic_storage_size ?? 0,
  };
  const prev = parse<Consumption | null>(r.usage_snapshot, null);
  // A new period starts the counters again from zero.
  const base = prev && prev.periodStart === cur.periodStart ? prev : { computeSeconds: 0, storageByteHours: 0 };
  const compute = Math.max(0, cur.computeSeconds - base.computeSeconds);
  const storage = Math.max(0, cur.storageByteHours - base.storageByteHours);
  const hour = Math.floor(now / 3_600_000);
  await env.DB.batch([
    env.DB.prepare(
      "insert into twin_usage (org_id, idempotency_key, project_id, compute_seconds, storage_byte_hours, cents, recorded_at) values (?, ?, ?, ?, ?, ?, ?) on conflict (org_id, idempotency_key) do nothing",
    ).bind(r.org_id, `${projectId}:${hour}`, projectId, compute, storage, twinCents(compute, storage), now),
    env.DB.prepare("update org_prodlike set usage_snapshot = ? where org_id = ?").bind(JSON.stringify(cur), r.org_id),
  ]);
  return true;
}

/** The hosted project's recorded use this month (UTC), for the settings page. */
export async function twinUsageThisMonth(env: RuntimeEnv, orgId: string, now = new Date()) {
  const since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const u = await env.DB.prepare(
    "select count(*) as n, coalesce(sum(compute_seconds), 0) as c, coalesce(sum(storage_byte_hours), 0) as s, coalesce(sum(cents), 0) as cents from twin_usage where org_id = ? and recorded_at >= ?",
  )
    .bind(orgId, since)
    .first<{ n: number; c: number; s: number; cents: number }>();
  return {
    readings: u?.n ?? 0,
    computeHours: Math.round(((u?.c ?? 0) / 3600) * 100) / 100,
    storageGbMonths: Math.round(((u?.s ?? 0) / 1e9 / 730) * 1e4) / 1e4,
    cents: Math.round((u?.cents ?? 0) * 100) / 100,
    since,
  };
}

/** An org was deleted: its rows here (its Neon account and what is in it stay the customer's). */
export async function deleteOrgProdlike(env: RuntimeEnv, orgId: string) {
  await env.DB.batch([
    env.DB.prepare("delete from prodlike_builds where org_id = ?").bind(orgId),
    env.DB.prepare("delete from prodlike_oauth_states where org_id = ?").bind(orgId),
    env.DB.prepare("delete from build_prodlike where org_id = ?").bind(orgId),
    env.DB.prepare("delete from org_prodlike where org_id = ?").bind(orgId),
  ]);
}

// ---------------------------------------------------------------- the views

/** The org's part (Settings › Verification): where copies are kept, the allowance, the refresh. No production: that is each build's. */
export type SetupView = {
  allowed: boolean;
  plan: string;
  mode: "connect" | "hosted" | null;
  neon: { connected: boolean; method: "oauth" | "api_key" | null; oauthAvailable: boolean; connectedAt: number | null };
  hosted: { available: boolean; region: string | null; projectId: string | null; usage: Awaited<ReturnType<typeof twinUsageThisMonth>> | null };
  /** The plan's monthly allowance for production-like testing, what this org used of it, and what is paused (limits.ts). */
  allowance: ProdlikeAllowanceView;
  /** How many builds have a production database (each shown on its build's page). */
  productions: number;
  refresh: { automationId: string; enabled: boolean; nextRunAt: number | null; schedule: string } | null;
  sessionsWithBranches: number;
};

export async function setupView(env: ProdlikeEnv, orgId: string): Promise<SetupView> {
  const ent = await entitlementsFor(env, orgId);
  const r = await orgRow(env, orgId);
  const method = r?.token_enc ? ((JSON.parse(await openOrg(env, orgId, "prodlike-neon", r.token_enc)) as NeonToken).method ?? null) : null;
  const auto = await refreshAutomation(env, orgId);
  const n = await env.DB.prepare("select count(*) as n from build_prodlike where org_id = ? and source is not null").bind(orgId).first<{ n: number }>();
  return {
    allowed: isPaidPlan(ent.plan),
    plan: ent.plan,
    mode: r ? (r.mode === "hosted" ? "hosted" : r.token_enc ? "connect" : null) : null,
    neon: { connected: !!r?.token_enc, method, oauthAvailable: oauthConfigured(env), connectedAt: r?.connected_at ?? null },
    hosted: {
      available: hostedConfigured(env),
      region: r?.mode === "hosted" ? r.region : null,
      projectId: r?.mode === "hosted" ? r.project_id : null,
      usage: r?.mode === "hosted" ? await twinUsageThisMonth(env, orgId) : null,
    },
    productions: n?.n ?? 0,
    refresh: auto ? { automationId: auto.id, enabled: auto.enabled, nextRunAt: nextRunAt(auto), schedule: "Every day at 03:00" } : null,
    sessionsWithBranches: await branchesOf(env, orgId),
    allowance: await prodlikeAllowance(env, orgId),
  };
}

export type CopyView = {
  id: string;
  state: CopyRow["state"];
  trigger: CopyRow["trigger"];
  branch: string | null;
  stats: BuildStats | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
};
/**
 * A build's production (its page, Verification). state: none (no production given), awaiting (a session's secure form asks for it),
 * copying, ready (sessions branch from the parent), failed (the last copy's error; sessions keep the parent they had, if any).
 */
export type BuildProductionView = {
  buildId: string;
  state: "none" | "awaiting" | "copying" | "ready" | "failed";
  error: string | null;
  /** Where the copies are kept (the org's choice). */
  mode: "connect" | "hosted" | null;
  region: string | null;
  /** A URL source shows only its host: the credential in it stays sealed. */
  source: { kind: "neon"; projectId: string; branchId: string; database: string } | { kind: "url"; host: string } | null;
  parent: { branchId: string; name: string; builtAt: number } | null;
  copies: CopyView[];
  rules: { columns: RuleView[]; masked: number; flagged: number; reviewedBy: string | null; reviewedAt: number | null; strategies: typeof STRATEGY_TEXT } | null;
  awaitingUrl: { sessionId: string; requestId: string } | null;
  sessionsWithBranches: number;
};

const copyView = (b: CopyRow): CopyView => ({
  id: b.id,
  state: b.state,
  trigger: b.trigger,
  branch: b.branch_name,
  stats: parse<BuildStats | null>(b.stats, null),
  error: b.error,
  createdAt: b.created_at,
  finishedAt: b.finished_at,
});

export async function buildProductionView(env: ProdlikeEnv, orgId: string, buildId: string): Promise<BuildProductionView> {
  await ownBuild(env, orgId, buildId);
  const org = await orgRow(env, orgId);
  const r = await prodRow(env, orgId, buildId);
  const { results } = await env.DB.prepare("select * from prodlike_builds where org_id = ? and build_id = ? order by created_at desc limit 5").bind(orgId, buildId).all<CopyRow>();
  const columns = parse<Column[]>(r?.columns ?? null, []);
  const rules = draftRules(columns, parse<Rule[]>(r?.rules ?? null, []));
  const stored = parse<StoredSource | null>(r?.source ?? null, null);
  const parent = parse<Parent | null>(r?.parent ?? null, null);
  const awaiting = stored ? null : await awaitingUrl(env, orgId, buildId);
  const last = results[0];
  const state: BuildProductionView["state"] = !stored
    ? awaiting
      ? "awaiting"
      : "none"
    : last && (last.state === "queued" || last.state === "running")
      ? "copying"
      : last?.state === "failed"
        ? "failed"
        : parent
          ? "ready"
          : "copying";
  return {
    buildId,
    state,
    error: state === "failed" ? (last?.error ?? null) : null,
    mode: org ? (org.mode === "hosted" ? "hosted" : org.token_enc ? "connect" : null) : null,
    region: org?.mode === "hosted" ? org.region : null,
    source: !stored ? null : stored.kind === "neon" ? stored : { kind: "url", host: r?.source_url_enc ? hostOf(await openOrg(env, orgId, urlPurpose(buildId), r.source_url_enc)) : "(hidden)" },
    parent: parent ? { branchId: parent.branchId, name: parent.name, builtAt: parent.builtAt } : null,
    copies: results.map(copyView),
    rules: columns.length
      ? {
          columns: rules,
          masked: rules.filter((x) => x.strategy !== "keep").length,
          flagged: rules.filter((x) => x.flagged).length,
          reviewedBy: r?.rules_by ?? null,
          reviewedAt: r?.rules_at ?? null,
          strategies: STRATEGY_TEXT,
        }
      : null,
    awaitingUrl: awaiting,
    sessionsWithBranches: await branchesOf(env, orgId, buildId),
  };
}

async function awaitingUrl(env: RuntimeEnv, orgId: string, buildId: string) {
  const q = await env.DB.prepare(
    `select r.id, r.session_id from runtime_input_requests r left join runtime_sessions s on s.id = r.session_id
      where r.org_id = ? and r.custody = 'twin_url' and r.status = 'pending' and r.expires_at > ? and coalesce(r.custody_ref, s.build_id) = ? order by r.created_at desc limit 1`,
  )
    .bind(orgId, Date.now(), buildId)
    .first<{ id: string; session_id: string }>();
  return q ? { sessionId: q.session_id, requestId: q.id } : null;
}

const hostOf = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname}${u.port ? `:${u.port}` : ""}${u.pathname}`;
  } catch {
    return "(hidden)";
  }
};

export { ProviderError };
