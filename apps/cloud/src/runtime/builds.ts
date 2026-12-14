// Builds for cloud orgs (docs/org-runtime.md phase 10; handlemotion/dorks docs/builds.md): apps/server services/builds.ts per org, on
// D1. A build's image is a Boat saved snapshot layered on the org's base snapshot; the run that makes it is buildRuns.ts. This file owns
// the definition, its variables (sealed under the org's key, src/runtime/secrets.ts) and agents' drafts.
//
// The spec (size, setup script, repos, services, names of build-time variables) decides the image; its hash is what an owner or admin
// approves. Their edit approves itself. An agent never edits the build: it edits a draft, which only an owner or admin turns into it.
import type { BuildRepo, BuildService, BuildSpec, BuildVarView, BuildView, DraftVar, DraftView, MachineType } from "@dorks/shared";
import { draftChangesOf, MACHINE_TYPES, VAR_NAME } from "@dorks/shared";
import { cleanName, draftInput, hashSpec, MAX_BUILDS, MAX_VARS, mergeChanges, mergeVars, parse, refuse, servicesOf, specInput, specOf, uniqueRepos, uniqueServices, varsDigest } from "./buildSpec";
import type { RuntimeEnv } from "./env";
import { sameBase } from "./baseSnapshotId";
import { dispatch } from "./lifecycle";
import { sessionCard } from "./chatCards";
import { MAX_SECRET_BYTES, openOrg, sealOrg } from "./secrets";
import { removeBuildProduction, twinApproved } from "../prodlike/setup";
import { parseBuildPreviewEnv, PreviewEnvSpecError, type BuildPreviewEnv } from "../prodlike/previewEnvSpec";
import { MAX_BUILD_NAME_CHARS } from "@dorks/shared";
import { driftReason, parseDrift, refreshAt, type Drift } from "./buildDrift";

export interface BuildRow {
  id: string;
  orgId: string;
  name: string;
  machineType: MachineType;
  setupScript: string;
  repos: BuildRepo[];
  services: BuildService[];
  /** The build's Verification (src/prodlike/previewEnvSpec.ts): not part of the spec hash, nothing in it runs at build time. */
  previewEnv: BuildPreviewEnv | null;
  rev: number;
  specHash: string;
  approvedHash: string | null;
  image: string | null;
  imageHash: string | null;
  imageBase: string | null;
  imageVars: string | null;
  imageAt: number | null;
  imageProvider: string | null;
  /** Setup files merged into a cloned branch since the image (buildDrift.ts), or null. */
  drift: Drift | null;
  /** The latest drifting merge. */
  driftAt: number | null;
  /** Rebuild the image by itself when it drifts. */
  autoRefresh: boolean;
  /** The last automatic rebuild's try or failure, the failures in a row since the last good image, and the last one's reason. */
  refreshAt: number | null;
  refreshFailures: number;
  refreshError: string | null;
  /** Grow on demand (src/runtime/resize.ts): on or off for the build's boxes, and the largest size they may reach (null: one size up). */
  growOnDemand: boolean;
  maxMachineType: MachineType | null;
  createdAt: number;
  updatedAt: number;
}

export interface VarRow {
  name: string;
  valueEnc: string | null;
  secret: boolean;
  buildTime: boolean;
}

const parseJson = <T>(v: unknown, fallback: T): T => {
  try {
    return typeof v === "string" ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
};

const buildOf = (r: Record<string, unknown>): BuildRow => ({
  id: r.id as string,
  orgId: r.org_id as string,
  name: r.name as string,
  machineType: r.machine_type as MachineType,
  setupScript: r.setup_script as string,
  repos: parseJson<BuildRepo[]>(r.repos, []),
  services: parseJson<BuildService[]>(r.services, []),
  previewEnv: parseJson<BuildPreviewEnv | null>(r.preview_env, null),
  rev: r.rev as number,
  specHash: r.spec_hash as string,
  approvedHash: (r.approved_hash as string | null) ?? null,
  image: (r.image as string | null) ?? null,
  imageHash: (r.image_hash as string | null) ?? null,
  imageBase: (r.image_base as string | null) ?? null,
  imageVars: (r.image_vars as string | null) ?? null,
  imageAt: (r.image_at as number | null) ?? null,
  imageProvider: (r.image_provider as string | null) ?? null,
  drift: parseDrift(r.drift),
  driftAt: (r.drift_at as number | null) ?? null,
  autoRefresh: r.auto_refresh !== 0,
  refreshAt: (r.refresh_at as number | null) ?? null,
  refreshFailures: (r.refresh_failures as number | null) ?? 0,
  refreshError: (r.refresh_error as string | null) ?? null,
  growOnDemand: r.grow_on_demand !== 0,
  maxMachineType: MACHINE_TYPES.includes(r.max_machine_type as MachineType) ? (r.max_machine_type as MachineType) : null,
  createdAt: r.created_at as number,
  updatedAt: r.updated_at as number,
});

export async function getBuild(env: RuntimeEnv, orgId: string, id: string): Promise<BuildRow | undefined> {
  const r = await env.DB.prepare("select * from builds where id = ? and org_id = ?").bind(id, orgId).first<Record<string, unknown>>();
  return r ? buildOf(r) : undefined;
}

export async function ownBuild(env: RuntimeEnv, orgId: string, id: string): Promise<BuildRow> {
  return (await getBuild(env, orgId, id)) ?? refuse("not_found", "This build no longer exists.");
}

export async function varsOf(env: RuntimeEnv, buildId: string): Promise<VarRow[]> {
  const { results } = await env.DB.prepare("select * from build_vars where build_id = ? order by name").bind(buildId).all<Record<string, unknown>>();
  return results.map((r) => ({ name: r.name as string, valueEnc: (r.value_enc as string | null) ?? null, secret: r.secret === 1, buildTime: r.build_time === 1 }));
}

const purpose = (buildId: string, name: string) => `build-var|${buildId}|${name}`;
const open = (env: RuntimeEnv, orgId: string, buildId: string, v: VarRow) => openOrg(env, orgId, purpose(buildId, v.name), v.valueEnc!);

/** The key of the keyed hash of build-time values: per org, from the org secrets' key (never stored, never a plain hash). */
export const digestVars = (env: RuntimeEnv, orgId: string, buildId: string, values: Record<string, string>) => varsDigest(`${env.ORG_SECRETS_KEK ?? ""}|${orgId}`, buildId, values);

// ---------------------------------------------------------------- owner and admin: builds
async function nameTaken(env: RuntimeEnv, orgId: string, name: string, except?: string) {
  const other = await env.DB.prepare("select id from builds where org_id = ? and lower(name) = lower(?)").bind(orgId, name).first<{ id: string }>();
  if (other && other.id !== except) refuse("conflict", `A build named "${name}" already exists.`);
}

async function countBuilds(env: RuntimeEnv, orgId: string) {
  return (await env.DB.prepare("select count(*) as n from builds where org_id = ?").bind(orgId).first<{ n: number }>())?.n ?? 0;
}

const insertBuild = (
  env: RuntimeEnv,
  orgId: string,
  id: string,
  name: string,
  row: { machineType: string; setupScript: string; repos: BuildRepo[]; services: BuildService[] },
  hash: string,
  approved: string | null,
) => {
  const now = Date.now();
  return env.DB.prepare(
    "insert into builds (id, org_id, name, machine_type, setup_script, repos, services, rev, spec_hash, approved_hash, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
  ).bind(id, orgId, name, row.machineType, row.setupScript, JSON.stringify(row.repos), JSON.stringify(row.services), hash, approved, now, now);
};

export async function createBuild(env: RuntimeEnv, orgId: string, input: Record<string, unknown>): Promise<string> {
  const name = cleanName(input.name);
  const spec = parse(specInput, { machineType: input.machineType, setupScript: input.setupScript, repos: input.repos, services: input.services });
  uniqueRepos(spec.repos ?? []);
  uniqueServices(spec.services ?? []);
  if ((await countBuilds(env, orgId)) >= MAX_BUILDS) refuse("limit", `At most ${MAX_BUILDS} builds.`);
  await nameTaken(env, orgId, name);
  const id = crypto.randomUUID();
  const row = { machineType: spec.machineType ?? "default", setupScript: spec.setupScript ?? "", repos: spec.repos ?? [], services: spec.services ?? [] };
  const hash = await hashSpec(specOf(row as never, []));
  try {
    await insertBuild(env, orgId, id, name, row, hash, hash).run();
  } catch (e) {
    if (String(e).includes("UNIQUE")) refuse("conflict", `A build named "${name}" already exists.`);
    throw e;
  }
  return id;
}

/** Recomputes the spec after an owner or admin change: bumps the revision when it changed, and approves it (they made it). */
async function respec(env: RuntimeEnv, orgId: string, buildId: string) {
  const b = await ownBuild(env, orgId, buildId);
  const hash = await hashSpec(specOf(b, await varsOf(env, buildId)));
  await env.DB.prepare("update builds set approved_hash = ?, spec_hash = ?, rev = rev + ?, updated_at = ? where id = ?")
    .bind(hash, hash, hash !== b.specHash ? 1 : 0, Date.now(), buildId)
    .run();
}

const COLUMNS: Record<string, string> = { name: "name", machineType: "machine_type", setupScript: "setup_script", repos: "repos", services: "services" };

/** A Verification from a request, checked against the build's services; a PreviewEnvSpecError becomes the usual `invalid` refusal. */
function previewEnvOf(raw: unknown, services: readonly BuildService[]): BuildPreviewEnv | null {
  try {
    return parseBuildPreviewEnv(raw, services);
  } catch (e) {
    if (e instanceof PreviewEnvSpecError) refuse("invalid", e.message);
    throw e;
  }
}

export async function updateBuild(env: RuntimeEnv, orgId: string, buildId: string, input: Record<string, unknown>) {
  const patch: Record<string, unknown> = {};
  if (input.name !== undefined) patch.name = cleanName(input.name);
  if (input.autoRefresh !== undefined && typeof input.autoRefresh !== "boolean") refuse("invalid", "autoRefresh must be true or false");
  if (input.growOnDemand !== undefined && typeof input.growOnDemand !== "boolean") refuse("invalid", "growOnDemand must be true or false");
  if (input.maxMachineType !== undefined && input.maxMachineType !== null && !MACHINE_TYPES.includes(input.maxMachineType as MachineType))
    refuse("invalid", `maxMachineType must be one of ${MACHINE_TYPES.join(", ")}, or null for one size up`);
  const spec = parse(specInput, { machineType: input.machineType, setupScript: input.setupScript, repos: input.repos, services: input.services });
  if (spec.repos) uniqueRepos(spec.repos);
  if (spec.services) uniqueServices(spec.services);
  Object.assign(patch, Object.fromEntries(Object.entries(spec).filter(([, v]) => v !== undefined)));
  const current = await ownBuild(env, orgId, buildId);
  if (typeof patch.name === "string") await nameTaken(env, orgId, patch.name, buildId);
  // The Verification: set (or cleared with null) by the owner on the build's page. Outside the spec: it never makes the image stale.
  if (input.previewEnv !== undefined) {
    const previewEnv = previewEnvOf(input.previewEnv, (patch.services as BuildService[] | undefined) ?? current.services);
    await env.DB.prepare("update builds set preview_env = ?, updated_at = ? where id = ?")
      .bind(previewEnv ? JSON.stringify(previewEnv) : null, Date.now(), buildId)
      .run();
    if (previewEnv?.envVar && previewEnv.envVar !== current.previewEnv?.envVar)
      await twinApproved(env, orgId, null, buildId, previewEnv as BuildPreviewEnv & { envVar: string }).catch((e) =>
        console.error("builds: previewEnv setup failed", e instanceof Error ? e.message : e),
      );
  } else if (patch.services && current.previewEnv?.service && !(patch.services as BuildService[]).some((s) => s.name === current.previewEnv!.service && s.port))
    refuse("invalid", `The Verification runs the service "${current.previewEnv.service}": choose another one for it first.`);
  // Outside the spec, like the Verification: turning it on or off never makes the image stale.
  if (typeof input.autoRefresh === "boolean")
    await env.DB.prepare("update builds set auto_refresh = ?, updated_at = ? where id = ?")
      .bind(input.autoRefresh ? 1 : 0, Date.now(), buildId)
      .run();
  // Grow on demand: outside the spec too (it changes how a box runs, not its image). A ceiling under the build's size means "no
  // bigger than the build", which growPolicy (packages/core resize.ts) reads as off.
  if (typeof input.growOnDemand === "boolean")
    await env.DB.prepare("update builds set grow_on_demand = ?, updated_at = ? where id = ?")
      .bind(input.growOnDemand ? 1 : 0, Date.now(), buildId)
      .run();
  if (input.maxMachineType !== undefined)
    await env.DB.prepare("update builds set max_machine_type = ?, updated_at = ? where id = ?")
      .bind(input.maxMachineType as string | null, Date.now(), buildId)
      .run();
  const keys = Object.keys(patch);
  if (keys.length)
    await env.DB.prepare(`update builds set ${keys.map((k) => `${COLUMNS[k]} = ?`).join(", ")} where id = ?`)
      .bind(...keys.map((k) => (typeof patch[k] === "string" ? patch[k] : JSON.stringify(patch[k]))), buildId)
      .run();
  await respec(env, orgId, buildId);
}

/**
 * Deletes the build; its saved snapshot is deleted at Boat in the background (build_forgets, buildRuns.ts). Sessions on it keep their
 * boxes; a new box of theirs starts from the base.
 */
export async function deleteBuild(env: RuntimeEnv, orgId: string, buildId: string): Promise<{ image: string | null; active: string[] }> {
  const b = await ownBuild(env, orgId, buildId);
  const { results: active } = await env.DB.prepare("select id from build_runs where build_id = ? and status in ('queued', 'running')").bind(buildId).all<{ id: string }>();
  const now = Date.now();
  await env.DB.batch([
    // Runs are kept (cancelled, their sandbox deleted by their next message) until they are cleaned up, then go with the org.
    env.DB.prepare("update build_runs set status = 'cancelled', error = 'The build was deleted.', finished_at = ? where build_id = ? and status in ('queued', 'running')").bind(now, buildId),
    env.DB.prepare("delete from builds where id = ?").bind(buildId),
    env.DB.prepare("delete from build_vars where build_id = ?").bind(buildId),
    env.DB.prepare("delete from build_drafts where build_id = ?").bind(buildId),
    env.DB.prepare("delete from build_defaults where org_id = ? and build_id = ?").bind(orgId, buildId),
    ...(b.image ? [env.DB.prepare("insert or replace into build_forgets (image, org_id, provider, created_at) values (?, ?, ?, ?)").bind(b.image, orgId, b.imageProvider ?? "teams", now)] : []),
  ]);
  // Its production database (src/prodlike/setup.ts): the parent goes now, or once its sessions' branches have.
  await removeBuildProduction(env, orgId, buildId, { force: true }).catch((e) => console.error("builds: production not removed", e instanceof Error ? e.message : e));
  return { image: b.image, active: active.map((r) => r.id) };
}

export async function setDefaultBuild(env: RuntimeEnv, orgId: string, buildId: string, on: boolean) {
  const b = await ownBuild(env, orgId, buildId);
  if (!on) {
    await env.DB.prepare("delete from build_defaults where org_id = ?").bind(orgId).run();
    return;
  }
  if (!b.image) refuse("not_configured", "Build this machine before making it the default.");
  await env.DB.prepare("insert into build_defaults (org_id, build_id) values (?, ?) on conflict (org_id) do update set build_id = excluded.build_id").bind(orgId, buildId).run();
}

/**
 * A build moved from a Mac ("Move to cloud", imports.ts): its definition and variables, values already opened. Keeps `id` when no build
 * anywhere has it, else a fresh one; a name the org already has gets " 2", " 3"… (as proposeBuild). Approved only when the owner had
 * approved it on the Mac (`approved`: the same spec hashes the same here); its image does not move. Answers the id and name it got.
 */
export async function importBuild(
  env: RuntimeEnv,
  orgId: string,
  b: { id: string; name: string; machineType: MachineType; setupScript: string; repos: BuildRepo[]; services: BuildService[]; approved: boolean },
  vars: { name: string; secret: boolean; buildTime: boolean; value: string | null }[],
): Promise<{ id: string; name: string }> {
  if ((await countBuilds(env, orgId)) >= MAX_BUILDS) refuse("limit", `At most ${MAX_BUILDS} builds.`);
  if (vars.length > MAX_VARS) refuse("limit", `At most ${MAX_VARS} variables per build.`);
  const taken = await env.DB.prepare("select 1 as x from builds where id = ?").bind(b.id).first();
  const id = taken ? crypto.randomUUID() : b.id;
  const base = b.name.trim().replace(/\s+/g, " ").slice(0, MAX_BUILD_NAME_CHARS) || "Machine";
  let name = base;
  for (let i = 2; await env.DB.prepare("select 1 as x from builds where org_id = ? and lower(name) = lower(?)").bind(orgId, name).first(); i++)
    name = `${base.slice(0, MAX_BUILD_NAME_CHARS - 1 - String(i).length).trimEnd()} ${i}`;
  const row = { machineType: b.machineType, setupScript: b.setupScript, repos: b.repos, services: b.services };
  const hash = await hashSpec(specOf(row, vars));
  const stmts = [insertBuild(env, orgId, id, name, row, hash, b.approved ? hash : null)];
  for (const v of vars) stmts.push(upsertVar(env, id, v.name, v.value === null ? null : await sealOrg(env, orgId, purpose(id, v.name), v.value), v.secret, v.buildTime));
  await env.DB.batch(stmts);
  return { id, name };
}

/** The org's default build, unless it has one already (a move into an org that runs here keeps that org's choice). */
export const setDefaultIfNone = (env: RuntimeEnv, orgId: string, buildId: string) =>
  env.DB.prepare("insert into build_defaults (org_id, build_id) values (?, ?) on conflict (org_id) do nothing").bind(orgId, buildId).run();

export const defaultBuildId = async (env: RuntimeEnv, orgId: string): Promise<string | null> =>
  (await env.DB.prepare("select build_id from build_defaults where org_id = ?").bind(orgId).first<{ build_id: string }>())?.build_id ?? null;

// ---------------------------------------------------------------- owner and admin: variables
export async function setBuildVar(env: RuntimeEnv, orgId: string, buildId: string, name: string, input: Record<string, unknown>) {
  if (!VAR_NAME.test(name)) refuse("invalid", "Variable names are UPPER_SNAKE_CASE, at most 64 characters.");
  if (input.value !== undefined && typeof input.value !== "string") refuse("invalid", "value must be a string");
  if (typeof input.value === "string" && new TextEncoder().encode(input.value).length > MAX_SECRET_BYTES) refuse("invalid", "Values are at most 16 KB.");
  await ownBuild(env, orgId, buildId);
  const vars = await varsOf(env, buildId);
  const existing = vars.find((v) => v.name === name);
  if (!existing && vars.length >= MAX_VARS) refuse("limit", `At most ${MAX_VARS} variables per build.`);
  const secret = typeof input.secret === "boolean" ? input.secret : (existing?.secret ?? false);
  const buildTime = typeof input.buildTime === "boolean" ? input.buildTime : (existing?.buildTime ?? false);
  const valueEnc = typeof input.value === "string" ? await sealOrg(env, orgId, purpose(buildId, name), input.value) : (existing?.valueEnc ?? null);
  await upsertVar(env, buildId, name, valueEnc, secret, buildTime).run();
  await respec(env, orgId, buildId);
}

const upsertVar = (env: RuntimeEnv, buildId: string, name: string, valueEnc: string | null, secret: boolean, buildTime: boolean) =>
  env.DB.prepare(
    "insert into build_vars (build_id, name, value_enc, secret, build_time) values (?, ?, ?, ?, ?) on conflict (build_id, name) do update set value_enc = excluded.value_enc, secret = excluded.secret, build_time = excluded.build_time",
  ).bind(buildId, name, valueEnc, secret ? 1 : 0, buildTime ? 1 : 0);

export async function deleteBuildVar(env: RuntimeEnv, orgId: string, buildId: string, name: string) {
  await ownBuild(env, orgId, buildId);
  await env.DB.prepare("delete from build_vars where build_id = ? and name = ?").bind(buildId, name).run();
  await respec(env, orgId, buildId);
}

/** Opened values. `buildTimeOnly`: what the setup script receives. Unfilled requests are skipped. */
export async function buildVarValues(env: RuntimeEnv, orgId: string, buildId: string, buildTimeOnly = false): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const v of await varsOf(env, buildId)) {
    if (!v.valueEnc || (buildTimeOnly && !v.buildTime)) continue;
    out[v.name] = await open(env, orgId, buildId, v);
  }
  return out;
}

/** The secret values, for redacting logs and scanning images. */
export async function secretValues(env: RuntimeEnv, orgId: string, buildId: string): Promise<string[]> {
  const out: string[] = [];
  for (const v of await varsOf(env, buildId)) if (v.secret && v.valueEnc) out.push(await open(env, orgId, buildId, v));
  return out;
}

// ---------------------------------------------------------------- views
/** Why an image no longer matches its build, in words, or null when it is current. `base`: the org's base snapshot and provider now. */
export async function staleness(env: RuntimeEnv, b: BuildRow, base: { snapshot: string; from?: string; provider: string } | null): Promise<string | null> {
  if (!b.image) return null;
  if (base && b.imageProvider && b.imageProvider !== base.provider) return "This image was made on another Boat account (the team changed plans): build it again.";
  if (b.imageHash !== b.specHash) return "The build changed since this image was made.";
  if (base && !sameBase(b.imageBase, base)) return "The base snapshot was updated since this image was made.";
  if (b.imageVars !== (await digestVars(env, b.orgId, b.id, await buildVarValues(env, b.orgId, b.id, true)))) return "A variable used while building changed.";
  if (b.drift) return driftReason(b.drift);
  return null;
}

export type RunRow = {
  id: string;
  org_id: string;
  build_id: string;
  dork_id: string | null;
  kind: "image" | "trial";
  spec: string;
  spec_hash: string;
  started_by: string;
  provider: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  step: string | null;
  error: string | null;
  attempt: number;
  sandbox_id: string | null;
  process_id: number | null;
  command_id: string | null;
  out_offset: number;
  err_offset: number;
  scan_pid: number | null;
  scan_at: number | null;
  save_started: number;
  exit_code: number | null;
  log: string;
  log_bytes: number;
  beat_at: number | null;
  started_at: number | null;
  finished_at: number | null;
  created_at: number;
};

export const runViewOf = (r: RunRow) => ({
  id: r.id,
  buildId: r.build_id,
  kind: r.kind,
  status: r.status,
  step: r.step as never,
  startedBy: r.started_by,
  error: r.error,
  exitCode: r.exit_code,
  specHash: r.spec_hash,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  logBytes: r.log_bytes,
});

const runsOf = async (env: RuntimeEnv, buildId: string, limit: number) =>
  (await env.DB.prepare("select * from build_runs where build_id = ? order by created_at desc limit ?").bind(buildId, limit).all<RunRow>()).results;

export async function buildView(
  env: RuntimeEnv,
  b: BuildRow,
  base: { snapshot: string; from?: string; provider: string } | null,
  defaultId?: string | null,
): Promise<BuildView & { previewEnv: BuildPreviewEnv | null }> {
  const vars = await varsOf(env, b.id);
  const plain: Record<string, string> = {};
  for (const v of vars) if (!v.secret && v.valueEnc) plain[v.name] = await open(env, b.orgId, b.id, v);
  const [last] = await runsOf(env, b.id, 1);
  const active = await env.DB.prepare("select * from build_runs where build_id = ? and status in ('queued', 'running') order by created_at desc limit 1").bind(b.id).first<RunRow>();
  const stale = await staleness(env, b, base);
  const dorks = await env.DB.prepare("select count(*) as n from runtime_sessions where org_id = ? and build_id = ? and deleting = 0 and archived = 0").bind(b.orgId, b.id).first<{ n: number }>();
  return {
    id: b.id,
    name: b.name,
    machineType: b.machineType,
    setupScript: b.setupScript,
    repos: b.repos,
    services: b.services,
    previewEnv: b.previewEnv,
    autoRefresh: b.autoRefresh,
    growOnDemand: b.growOnDemand,
    maxMachineType: b.maxMachineType,
    vars: vars.map((v): BuildVarView => ({ name: v.name, secret: v.secret, buildTime: v.buildTime, requested: !v.valueEnc, ...(!v.secret && v.name in plain ? { value: plain[v.name] } : {}) })),
    rev: b.rev,
    specHash: b.specHash,
    approved: b.approvedHash === b.specHash,
    image: b.image && b.imageAt ? { name: b.image, at: b.imageAt, stale: !!stale, staleReason: stale } : null,
    autoRebuild: autoRebuildOf(b, stale),
    lastRun: last ? runViewOf(last) : null,
    activeRun: active ? runViewOf(active) : null,
    drafts: (await draftsOf(env, b)).filter((d) => d.status === "submitted" || d.status === "editing"),
    dorkCount: dorks?.n ?? 0,
    isDefault: (defaultId === undefined ? await defaultBuildId(env, b.orgId) : defaultId) === b.id,
    createdAt: b.createdAt,
    updatedAt: b.updatedAt,
  };
}

/**
 * The automatic rebuild a stale image is waiting for: only when drift is all that is stale (another cause needs a person), the toggle is
 * on and the spec approved. `failed` while a failure's backoff runs (refreshDriftedBuilds, buildRuns.ts).
 */
function autoRebuildOf(b: BuildRow, stale: string | null): BuildView["autoRebuild"] {
  if (!b.image || !b.drift || stale !== driftReason(b.drift) || !b.autoRefresh || b.approvedHash !== b.specHash) return null;
  const at = refreshAt({ driftAt: b.driftAt, refreshAt: b.refreshAt, failures: b.refreshFailures });
  if (at == null) return null;
  return b.refreshFailures > 0 ? { state: "failed", at, error: b.refreshError } : { state: "waiting", at, error: null };
}

export async function listBuilds(env: RuntimeEnv, orgId: string, base: { snapshot: string; from?: string; provider: string } | null): Promise<(BuildView & { previewEnv: BuildPreviewEnv | null })[]> {
  const { results } = await env.DB.prepare("select * from builds where org_id = ? order by lower(name)").bind(orgId).all<Record<string, unknown>>();
  const def = await defaultBuildId(env, orgId);
  const out: (BuildView & { previewEnv: BuildPreviewEnv | null })[] = [];
  for (const r of results) out.push(await buildView(env, buildOf(r), base, def));
  return out;
}

export async function listRuns(env: RuntimeEnv, orgId: string, buildId: string) {
  await ownBuild(env, orgId, buildId);
  return (await runsOf(env, buildId, 20)).map(runViewOf);
}

// ---------------------------------------------------------------- drafts (an agent's proposed change to its session's build)
interface DraftRow {
  id: string;
  build_id: string;
  dork_id: string;
  base_rev: number;
  spec: string;
  vars: string;
  note: string | null;
  status: DraftView["status"];
  updated_at: number;
  /** build_drafts.twin: the proposed Verification (the column keeps its first name). */
  twin?: string | null;
}

async function draftViewOf(env: RuntimeEnv, d: DraftRow, build?: BuildRow): Promise<DraftView> {
  const stored = JSON.parse(d.spec) as BuildSpec;
  const spec = { ...stored, services: servicesOf(stored) };
  const title = await env.DB.prepare("select title from runtime_sessions where id = ?").bind(d.dork_id).first<{ title: string }>();
  return {
    id: d.id,
    buildId: d.build_id,
    dorkId: d.dork_id,
    dorkTitle: title?.title ?? "",
    status: d.status,
    spec,
    specHash: await hashSpec(spec),
    vars: JSON.parse(d.vars) as DraftVar[],
    note: d.note,
    stale: !!build && build.rev !== d.base_rev,
    updatedAt: d.updated_at,
    // The Verification the agent proposed (shown to the owner with the rest of the draft).
    ...(d.twin ? { previewEnv: JSON.parse(d.twin) as BuildPreviewEnv } : {}),
  };
}

async function draftsOf(env: RuntimeEnv, b: BuildRow): Promise<DraftView[]> {
  const { results } = await env.DB.prepare("select * from build_drafts where build_id = ? order by updated_at desc").bind(b.id).all<DraftRow>();
  return Promise.all(results.map((d) => draftViewOf(env, d, b)));
}

const draftOfDork = (env: RuntimeEnv, buildId: string, dorkId: string) => env.DB.prepare("select * from build_drafts where build_id = ? and dork_id = ?").bind(buildId, dorkId).first<DraftRow>();

/** The session's own build: the only one its agent can ever reach. */
export async function dorkBuild(env: RuntimeEnv, s: { id: string; org_id: string }): Promise<BuildRow | null> {
  const r = await env.DB.prepare("select build_id from runtime_sessions where id = ?").bind(s.id).first<{ build_id: string | null }>();
  return r?.build_id ? ((await getBuild(env, s.org_id, r.build_id)) ?? null) : null;
}

export async function draftView(env: RuntimeEnv, b: BuildRow, dorkId: string): Promise<DraftView | null> {
  const d = await draftOfDork(env, b.id, dorkId);
  return d ? draftViewOf(env, d, b) : null;
}

/** A build an agent proposed from the base machine that nobody has approved or built: rejecting its draft deletes it. */
export const isProposal = (b: BuildRow) => b.approvedHash === null && !b.image;

/**
 * A session on the base machine proposes a new build (docs/builds.md, decision 8): an empty build that is not approved, so nothing can
 * be imaged from it until an owner or admin approves the draft, and the session moves onto it so its draft, trials and submit work.
 */
async function proposeBuild(env: RuntimeEnv, s: { id: string; org_id: string }, requested: string | undefined): Promise<BuildRow> {
  const row = await env.DB.prepare("select repo from runtime_sessions where id = ?").bind(s.id).first<{ repo: string | null }>();
  const base = requested !== undefined ? cleanName(requested) : ((row?.repo ?? "").split("/").pop() || "Machine").slice(0, MAX_BUILD_NAME_CHARS);
  if (requested !== undefined) await nameTaken(env, s.org_id, base);
  let name = base;
  for (let i = 2; await env.DB.prepare("select 1 as x from builds where org_id = ? and lower(name) = lower(?)").bind(s.org_id, name).first(); i++)
    name = `${base.slice(0, MAX_BUILD_NAME_CHARS - 4)} ${i}`;
  if ((await countBuilds(env, s.org_id)) >= MAX_BUILDS) refuse("limit", `At most ${MAX_BUILDS} builds.`);
  const id = crypto.randomUUID();
  const empty = { machineType: "default" as MachineType, setupScript: "", repos: [], services: [] };
  await env.DB.batch([
    insertBuild(env, s.org_id, id, name, empty, await hashSpec(specOf(empty, [])), null),
    env.DB.prepare("update runtime_sessions set build_id = ?, version = version + 1 where id = ?").bind(id, s.id),
  ]);
  return (await getBuild(env, s.org_id, id))!;
}

/**
 * Writes (creates or edits) the session's draft. Fields left out keep the draft's (or, for a new draft, the build's) value. On the base
 * machine it first proposes a new build, named `name` (otherwise after the session's repo); `name` is ignored on an existing build.
 */
export async function writeDraft(env: RuntimeEnv, s: { id: string; org_id: string }, input: unknown): Promise<DraftView> {
  // The Verification settings are validated separately from the machine draft.
  // An older bridge's machine_draft names it `twin`.
  const key = input && typeof input === "object" ? ("previewEnv" in input ? "previewEnv" : "twin" in input ? "twin" : null) : null;
  const rawPreviewEnv = key ? (input as Record<string, unknown>)[key] : undefined;
  const patch = parse(draftInput, input && typeof input === "object" ? Object.fromEntries(Object.entries(input).filter(([k]) => k !== "previewEnv" && k !== "twin")) : (input ?? {}));
  if (patch.repos) uniqueRepos(patch.repos);
  if (patch.services) uniqueServices(patch.services);
  for (const v of patch.vars ?? []) if (v.secret && v.value !== undefined) refuse("invalid", `${v.name} is a secret: never put its value in a draft. Leave it out; the owner types it in.`);
  const b = (await dorkBuild(env, s)) ?? (await proposeBuild(env, s, patch.name));
  const existing = await draftOfDork(env, b.id, s.id);
  // A submitted draft is frozen until an owner or admin decides: what they review is what they approve.
  if (existing?.status === "submitted") refuse("conflict", "Your draft is waiting for the owner's decision; it cannot change until they approve or reject it.");
  const live = existing && existing.status === "editing" ? existing : undefined;
  const buildVars = await varsOf(env, b.id);
  const prev: BuildSpec = live ? JSON.parse(live.spec) : specOf(b, buildVars);
  const prevVars: DraftVar[] = live ? JSON.parse(live.vars) : [];
  const vars = patch.vars ? mergeChanges(prevVars, patch.vars) : prevVars;
  const spec = specOf(
    { machineType: patch.machineType ?? prev.machineType, setupScript: patch.setupScript ?? prev.setupScript, repos: patch.repos ?? prev.repos, services: patch.services ?? servicesOf(prev) },
    mergeVars(buildVars, vars),
  );
  const now = Date.now();
  // The previewEnv: fields left out keep the draft's (or the build's) value, null clears it; checked against the draft's services.
  // build_drafts.twin: null when the draft leaves the build's as it is, else the proposed one (JSON null clears it).
  const prevPreviewEnv: BuildPreviewEnv | null = live?.twin ? (JSON.parse(live.twin) as BuildPreviewEnv | null) : b.previewEnv;
  if (rawPreviewEnv !== undefined && rawPreviewEnv !== null && (typeof rawPreviewEnv !== "object" || Array.isArray(rawPreviewEnv)))
    refuse("invalid", "previewEnv must be an object, or null to remove it");
  const previewEnv = rawPreviewEnv === undefined ? prevPreviewEnv : rawPreviewEnv === null ? null : previewEnvOf({ ...(prevPreviewEnv ?? {}), ...(rawPreviewEnv as object) }, servicesOf(spec));
  if (rawPreviewEnv === undefined && previewEnv?.service && patch.services && !servicesOf(spec).some((s) => s.name === previewEnv.service && s.port))
    refuse("invalid", `The Verification runs the service "${previewEnv.service}": keep it in services, or change previewEnv.service.`);
  // Stored only when it differs from the build's, so a draft without a Verification change approves none.
  const previewEnvJson = JSON.stringify(previewEnv) === JSON.stringify(b.previewEnv) ? null : JSON.stringify(previewEnv);
  if (existing) {
    await env.DB.prepare(`update build_drafts set spec = ?, vars = ?, twin = ?, status = 'editing', updated_at = ?${live ? "" : ", base_rev = ?, note = null"} where id = ?`)
      .bind(...[JSON.stringify(spec), JSON.stringify(vars), previewEnvJson, now, ...(live ? [] : [b.rev]), existing.id])
      .run();
  } else {
    await env.DB.prepare("insert into build_drafts (id, build_id, dork_id, base_rev, spec, vars, twin, status, updated_at) values (?, ?, ?, ?, ?, ?, ?, 'editing', ?)")
      .bind(crypto.randomUUID(), b.id, s.id, b.rev, JSON.stringify(spec), JSON.stringify(vars), previewEnvJson, now)
      .run();
  }
  return draftViewOf(env, (await draftOfDork(env, b.id, s.id))!, b);
}

const ON_BASE = "This worker runs on the base machine, not on a build. Propose one with machine_draft first.";

/** The agent asks an owner or admin to approve its draft (on the build's page; chat cards are not on cloud sessions yet). */
export async function submitDraft(env: RuntimeEnv, s: { id: string; org_id: string }, note: unknown): Promise<DraftView> {
  if (note !== undefined && (typeof note !== "string" || note.length > 2000)) refuse("invalid", "note must be at most 2000 characters");
  const b = (await dorkBuild(env, s)) ?? refuse("not_configured", ON_BASE);
  const d = await draftOfDork(env, b.id, s.id);
  if (!d || d.status !== "editing") refuse("invalid", "There is no draft to submit. Write one with machine_draft first.");
  const text = typeof note === "string" ? note.trim() : "";
  const now = Date.now();
  await env.DB.prepare("update build_drafts set status = 'submitted', note = ?, updated_at = ? where id = ?")
    .bind(text || null, now, d!.id)
    .run();
  // The chat card keeps what the draft changes as submitted: once approved the build is the draft, and a diff against it is empty.
  const spec = JSON.parse(d!.spec) as BuildSpec;
  const changes = draftChangesOf(
    b!,
    { ...spec, services: servicesOf(spec) },
    JSON.parse(d!.vars) as DraftVar[],
    (await varsOf(env, b!.id)).map((v) => v.name),
    // build_drafts.twin is set only when the draft changes the Verification (JSON null removes it).
    d!.twin ? { was: b!.previewEnv, now: JSON.parse(d!.twin) as BuildPreviewEnv | null } : undefined,
  );
  await sessionCard(env, s.id, [{ type: "build_draft", draftId: d!.id, buildId: b!.id, buildName: b!.name, ...(text ? { note: text } : {}), changes }], `draft|${d!.id}|${now}`);
  return draftViewOf(env, (await draftOfDork(env, b.id, s.id))!, b);
}

async function ownDraft(env: RuntimeEnv, buildId: string, draftId: string): Promise<DraftRow> {
  const d = await env.DB.prepare("select * from build_drafts where id = ? and build_id = ?").bind(draftId, buildId).first<DraftRow>();
  if (!d) return refuse("not_found", "This draft no longer exists.");
  if (d.status !== "submitted" && d.status !== "editing") refuse("conflict", "This draft was already decided.");
  return d;
}

/** Tells the agent: the same words as its next turn (a message on its command stream, as a member's message is). */
async function decide(env: RuntimeEnv, d: DraftRow, buildName: string, approved: boolean, reason: string, dropped = false) {
  await env.DB.prepare("update build_drafts set status = ?, updated_at = ? where id = ?")
    .bind(approved ? "approved" : "rejected", Date.now(), d.id)
    .run();
  await sessionCard(env, d.dork_id, [{ type: "build_decision", draftId: d.id, buildId: dropped ? null : d.build_id, buildName, approved, ...(reason ? { reason } : {}) }], `decision|${d.id}`);
  const text = approved
    ? `<dorks-event>The owner approved your machine draft for the build "${buildName}"; it is now the build${reason ? ` (${reason})` : ""}. An image build may be running: check it with machine_logs and fix it if it fails.</dorks-event>`
    : `<dorks-event>The owner rejected your machine draft for the build "${buildName}"${reason ? `: ${reason}` : "."}${dropped ? " That proposed build was deleted and this worker is back on the base machine." : ""} Do not resubmit it unchanged.</dorks-event>`;
  const cid = crypto.randomUUID().replaceAll("-", "");
  await dispatch(env, d.dork_id, { t: "user_message" }, { queued: true, command: { cid, body: JSON.stringify({ t: "user_message", id: cid, text }), by: "worker" } }).catch((e) =>
    console.error("builds: could not tell the session", e instanceof Error ? e.message : e),
  );
}

/**
 * An owner or admin approves a draft: its spec and variable changes become the build's (approved, since they chose it). New secret or
 * empty variables appear for them to fill in. Returns whether an image run can start now (no build-time value is missing).
 */
export async function approveDraft(env: RuntimeEnv, orgId: string, buildId: string, draftId: string, reviewed: unknown): Promise<{ missing: string[]; dorkId: string }> {
  const b = await ownBuild(env, orgId, buildId);
  const d = await ownDraft(env, buildId, draftId);
  if (d.status !== "submitted") refuse("conflict", "The agent has not submitted this draft yet.");
  // They approve the version they saw (DraftView.updatedAt), never whatever the row holds by the time the request lands.
  if (reviewed !== d.updated_at) refuse("conflict", "This draft changed since you opened it. Review it again.");
  const changes = JSON.parse(d.vars) as DraftVar[];
  const spec = JSON.parse(d.spec) as BuildSpec;
  const existing = await varsOf(env, buildId);
  const stmts: D1PreparedStatement[] = [
    // Applied only if the draft is still the one reviewed: the claim below is the batch's first statement, the rest check it.
    env.DB.prepare("update build_drafts set status = 'approved', updated_at = ? where id = ? and status = 'submitted' and updated_at = ?").bind(Date.now(), d.id, d.updated_at),
  ];
  const claimed = "(select status from build_drafts where id = ?) = 'approved'";
  stmts.push(
    env.DB.prepare(`update builds set machine_type = ?, setup_script = ?, repos = ?, services = ? where id = ? and ${claimed}`).bind(
      spec.machineType,
      spec.setupScript,
      JSON.stringify(spec.repos),
      JSON.stringify(servicesOf(spec)),
      buildId,
      d.id,
    ),
  );
  for (const v of changes) {
    if (v.remove) {
      stmts.push(env.DB.prepare(`delete from build_vars where build_id = ? and name = ? and ${claimed}`).bind(buildId, v.name, d.id));
      continue;
    }
    const prior = existing.find((x) => x.name === v.name);
    const valueEnc = !v.secret && v.value !== undefined ? await sealOrg(env, orgId, purpose(buildId, v.name), v.value) : prior && prior.secret === v.secret ? prior.valueEnc : null;
    stmts.push(
      env.DB.prepare(
        `insert into build_vars (build_id, name, value_enc, secret, build_time) select ?, ?, ?, ?, ? where ${claimed} on conflict (build_id, name) do update set value_enc = excluded.value_enc, secret = excluded.secret, build_time = excluded.build_time`,
      ).bind(buildId, v.name, valueEnc, v.secret ? 1 : 0, v.buildTime ? 1 : 0, d.id),
    );
  }
  const [claim] = await env.DB.batch(stmts);
  if (claim.meta.changes !== 1) refuse("conflict", "The agent changed this draft while you were approving it. Review it again.");
  await respec(env, orgId, buildId);
  // decide() marks it approved again (harmless) and tells the agent.
  await decide(env, d, b.name, true, "");
  // Approved with a Verification: it becomes the build's, and a new database variable sets up the org's data (hosted unless it connected
  // its own Neon), with production's read URL asked for in the agent's chat.
  if (d.twin) {
    const previewEnv = JSON.parse(d.twin) as BuildPreviewEnv | null;
    await env.DB.prepare("update builds set preview_env = ? where id = ?")
      .bind(previewEnv ? JSON.stringify(previewEnv) : null, buildId)
      .run();
    if (previewEnv?.envVar && previewEnv.envVar !== b.previewEnv?.envVar)
      await twinApproved(env, orgId, d.dork_id, buildId, previewEnv as BuildPreviewEnv & { envVar: string }).catch((e) =>
        console.error("builds: previewEnv setup failed", e instanceof Error ? e.message : e),
      );
  }
  const missing = (await varsOf(env, buildId)).filter((v) => v.buildTime && !v.valueEnc).map((v) => v.name);
  return { missing, dorkId: d.dork_id };
}

export async function rejectDraft(env: RuntimeEnv, orgId: string, buildId: string, draftId: string, reason: unknown) {
  if (reason !== undefined && (typeof reason !== "string" || reason.length > 1000)) refuse("invalid", "reason must be at most 1000 characters");
  const d = await ownDraft(env, buildId, draftId);
  const b = await ownBuild(env, orgId, buildId);
  // A proposed build turned down never existed for them: delete it, and its session is back on the base machine.
  const dropped = isProposal(b);
  await decide(env, d, b.name, false, typeof reason === "string" ? reason.trim() : "", dropped);
  if (dropped) {
    await deleteBuild(env, orgId, buildId);
    await env.DB.prepare("update runtime_sessions set build_id = null, version = version + 1 where org_id = ? and build_id = ?").bind(orgId, buildId).run();
  }
}
