// "Move to cloud", the cloud's side (handlemotion/dorks docs/move-to-cloud.md; schemas and sealing from @dorks/shared cloudExport.ts,
// via the pinned dorks copy). A Mac opens an import, uploads its manifest and every session's events in parts, and commits; the commit
// writes the org here: session rows in D1, builds, automations with fresh schedules, MCP servers, skills and shared variables (as org
// secrets). Two kinds (docs/org-runtime.md, "Move to cloud"):
// - takeover: the Mac is a server of the target org (a team, or the personal workspace on a paid plan). A team's Mac then leaves it
//   (back to its owner's personal org); the personal workspace keeps its Mac.
// - copy: the caller's own personal Mac copies its workspace into another org they manage. The Mac is untouched.
// Either way the org may already run here (a second Mac, or a copy into a team): what it has already wins on a name clash.
//
// Transcripts go straight into each session's s2 events stream as they arrive, as "note" records (one client event each, with the
// export's seq and time as headers): the stream is the staging area and the final place. Appends are conditional on
// match_seq_num = seq - 1, so a part is stored exactly once, an overlap is trimmed and a gap answers where to resume. An import never
// committed changes nothing visible (no session rows); the expiry sweep deletes the streams it wrote.
import { exportEventsPart, exportImageData, exportManifest, importCreate, newImportKey, openImportSealed, type ExportEvent, type ExportManifest, type Jwk } from "@dorks/shared";
import { createAutomation } from "../automations/store";
import { entitlementsFor } from "../entitlements";
import { ensurePersonalOrg, personalOrgId } from "../personal-org";
import { sessionStreams } from "../realtime/names.ts";
import { encodeNote, meteredBytes } from "@dorks/shared/s2Records";
import { realtimeFromEnv, S2Error, type Realtime } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import { startRun } from "./buildRuns";
import { importBuild, setDefaultIfNone } from "./builds";
import { BuildError } from "./buildSpec";
import { McpInvalid, putMcpServer } from "./mcp";
import { openOrg, sealOrg, SECRET_NAME, setSecret } from "./secrets";

export const MAX_PART_BYTES = 512 * 1024;
export const IMPORT_TTL_MS = 24 * 3_600_000;
/** D1 keeps a value up to 2 MB; the manifest (skills included) must fit one, and so must an image. */
export const MAX_MANIFEST_BYTES = 1_900_000;
export const MAX_IMAGE_BYTES = 1_900_000;
const RECORD_MAX = 1024 * 1024 - 4096;

export class ImportError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}
const refuse = (status: number, code: string, message: string, extra?: Record<string, unknown>): never => {
  throw new ImportError(status, code, message, extra);
};

export type ImportKind = "takeover" | "copy";

type Row = {
  id: string;
  org_id: string;
  created_by: string;
  mac_id: string | null;
  kind: ImportKind;
  status: "open" | "committed";
  key_kid: string;
  private_jwk_enc: string;
  manifest: string | null;
  result: string | null;
  expires_at: number;
};

const rt = (env: RuntimeEnv): Realtime => realtimeFromEnv(env) ?? refuse(412, "not_configured", "Realtime (s2) is not configured");

// ---------------------------------------------------------------- open

export async function createImport(env: RuntimeEnv, orgId: string, userId: string, body: unknown) {
  const r = importCreate.safeParse(body);
  if (!r.success) refuse(400, "invalid", "Not an import request: " + r.error.message.slice(0, 300));
  rt(env);
  // No "already runs in the cloud" refusal: a second import (another Mac, or a copy into an org that runs here) merges into it.
  const macId = r.data!.source.macId;
  const kind = macId ? await importKind(env, orgId, userId, macId) : "takeover";
  const id = "imp_" + crypto.randomUUID().replaceAll("-", "");
  const { key, privateJwk } = await newImportKey("key-" + id);
  const now = Date.now();
  const expiresAt = now + IMPORT_TTL_MS;
  await env.DB.prepare("insert into runtime_imports (id, org_id, created_by, mac_id, kind, status, key_kid, private_jwk_enc, created_at, expires_at) values (?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)")
    .bind(id, orgId, userId, macId, kind, key.kid, await sealOrg(env, orgId, "import|" + id, JSON.stringify(privateJwk)), now, expiresAt)
    .run();
  return { importId: id, key, maxPartBytes: MAX_PART_BYTES, expiresAt };
}

/**
 * Which import this is (the admin middleware already checked the caller's role and the org's plan): a take-over when the Mac serves the
 * org, a copy when it is the caller's own Mac in their personal org and the target is another org. Anything else: 403.
 */
async function importKind(env: RuntimeEnv, orgId: string, userId: string, macId: string): Promise<ImportKind> {
  const mac = await env.DB.prepare("select org_id, user_id from macs where id = ? and revoked_at is null").bind(macId).first<{ org_id: string | null; user_id: string }>();
  if (mac && mac.org_id === orgId) return "takeover";
  if (mac && mac.user_id === userId && mac.org_id && mac.org_id === (await personalOrgId(env.DB, userId))) return "copy";
  return refuse(403, "forbidden", "That Mac is not a server of this organization, nor your own personal Mac");
}

export async function getImport(env: RuntimeEnv, orgId: string, id: string): Promise<Row> {
  const row = await env.DB.prepare("select * from runtime_imports where id = ? and org_id = ?").bind(id, orgId).first<Row>();
  if (!row) return refuse(404, "not_found", "No such import");
  if (row.status === "open" && row.expires_at <= Date.now()) return refuse(404, "not_found", "This import expired; start the move again");
  return row;
}

const manifestOf = (row: Row): ExportManifest => (row.manifest ? (JSON.parse(row.manifest) as ExportManifest) : refuse(409, "conflict", "Upload the manifest first"));
const open = (row: Row) => {
  if (row.status !== "open") refuse(409, "conflict", "This import was already committed");
  return row;
};

// ---------------------------------------------------------------- manifest

export async function putManifest(env: RuntimeEnv, row: Row, body: unknown, size: number) {
  open(row);
  if (size > MAX_MANIFEST_BYTES) refuse(413, "too_large", "The manifest is larger than " + MAX_MANIFEST_BYTES + " bytes (skills included)");
  const r = exportManifest.safeParse(body);
  if (!r.success) refuse(400, "invalid", "Not a valid manifest: " + r.error.message.slice(0, 300));
  const m = r.data!;
  if (m.orgId !== row.org_id || m.importId !== row.id) refuse(400, "invalid", "Manifest for another import");
  if (m.sealing.kid !== row.key_kid) refuse(400, "invalid", "Secrets are sealed to another import's key");
  for (const s of m.sessions) {
    try {
      sessionStreams(row.org_id, s.id);
    } catch {
      refuse(400, "invalid", "Session id " + s.id.slice(0, 80) + " is not usable here");
    }
  }
  // In chunks: D1 binds at most 100 parameters per statement.
  for (let i = 0; i < m.sessions.length; i += 90) {
    const ids = m.sessions.slice(i, i + 90).map((s) => s.id);
    const taken = await env.DB.prepare("select id from runtime_sessions where id in (" + ids.map(() => "?").join(",") + ") limit 1")
      .bind(...ids)
      .first<{ id: string }>();
    if (taken) refuse(409, "conflict", "Session " + taken.id + " already exists in the cloud");
  }
  await env.DB.prepare("update runtime_imports set manifest = ? where id = ? and status = 'open'").bind(JSON.stringify(m), row.id).run();
  return { ok: true };
}

// ---------------------------------------------------------------- events

/** The s2 seq_num after the session's stored events, i.e. how many it has (0 when the stream does not exist yet). */
async function storedCount(env: RuntimeEnv, orgId: string, sessionId: string) {
  try {
    return (await rt(env).s2.checkTail(sessionStreams(orgId, sessionId).events)).seq_num;
  } catch (e) {
    if (e instanceof S2Error && e.status === 404) return 0;
    throw e;
  }
}

/** One event as a "note" record: the client event, with the export's seq and time (the stream's own clock is arrival time). */
function recordOf(e: ExportEvent) {
  const headers: [string, string][] = [
    ["seq", String(e.seq)],
    ["ts", String(e.ts)],
  ];
  const note = encodeNote(JSON.stringify([e.body]), 0, { cursor: 0, ackedAhead: [] });
  const rec = { headers: [...(note.headers ?? []), ...headers], body: note.body };
  if (meteredBytes(rec) <= RECORD_MAX) return rec;
  return { ...rec, body: JSON.stringify([{ type: e.body.type, truncated: true }]) }; // an event past s2's 1 MiB record
}

export async function putEvents(env: RuntimeEnv, row: Row, sessionId: string, body: unknown) {
  open(row);
  const m = manifestOf(row);
  const s = m.sessions.find((x) => x.id === sessionId) ?? refuse(404, "not_found", "Upload the manifest first, then this session's events");
  const r = exportEventsPart.safeParse(body);
  if (!r.success) refuse(400, "invalid", "Not an events part: " + r.error.message.slice(0, 300));
  const events = r.data!.events;
  const realtime = rt(env);
  const streams = await realtime.openSession(row.org_id, sessionId);
  const s2 = realtime.s2.withKey((await realtime.keyFor(row.org_id, sessionId)) ?? undefined);
  let next = (await storedCount(env, row.org_id, sessionId)) + 1;
  const fresh = events.filter((e) => e.seq >= next);
  if (fresh.length && fresh[0].seq !== next) refuse(409, "conflict", "Events " + next + " to " + (fresh[0].seq - 1) + " are missing", { expectedSeq: next });
  if (fresh.some((e, i) => e.seq !== next + i)) refuse(400, "invalid", "Events must be consecutive");
  if (fresh.length && fresh.at(-1)!.seq > s.events.lastSeq) refuse(400, "invalid", "Event past the session's lastSeq (" + s.events.lastSeq + ")");
  // Batches within s2's limits, each conditional on where it must land.
  let batch: ReturnType<typeof recordOf>[] = [];
  let bytes = 0;
  const flush = async () => {
    if (!batch.length) return;
    try {
      await s2.append(streams.events, batch, { matchSeqNum: next - 1 });
    } catch (e) {
      // A concurrent part landed first: tell the Mac where the stream stands now.
      if (e instanceof S2Error && e.status === 412 && typeof e.body?.seq_num_mismatch === "number")
        refuse(409, "conflict", "Another upload of this session got there first", { expectedSeq: e.body.seq_num_mismatch + 1 });
      throw e;
    }
    next += batch.length;
    batch = [];
    bytes = 0;
  };
  for (const e of fresh) {
    const rec = recordOf(e);
    const n = meteredBytes(rec);
    if (batch.length >= 1000 || bytes + n > 1024 * 1024 - 8192) await flush();
    batch.push(rec);
    bytes += n;
  }
  await flush();
  return { expectedSeq: next };
}

// ---------------------------------------------------------------- images

/** One chat image's bytes, for an image the manifest lists; kept under its id, served once the import is committed. */
export async function putImage(env: RuntimeEnv, row: Row, imageId: string, body: unknown) {
  open(row);
  const m = manifestOf(row);
  const meta = (m.images ?? []).find((i) => i.id === imageId) ?? refuse(400, "invalid", "The manifest lists no image " + imageId.slice(0, 64));
  const r = exportImageData.safeParse(body);
  if (!r.success) refuse(400, "invalid", "Not {mime, data}: " + r.error.message.slice(0, 200));
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(r.data!.data), (c) => c.charCodeAt(0));
  } catch {
    return refuse(400, "invalid", "data is not base64");
  }
  if (bytes.length > MAX_IMAGE_BYTES) refuse(413, "too_large", "Images here are at most " + MAX_IMAGE_BYTES + " bytes");
  const other = await env.DB.prepare("select i.import_id, r.status from org_images i left join runtime_imports r on r.id = i.import_id where i.org_id = ? and i.id = ?")
    .bind(row.org_id, imageId)
    .first<{ import_id: string | null; status: string | null }>();
  // An image of the org already served (no import, or a committed one) stays; one an earlier, uncommitted import uploaded moves to
  // this import (a move started again), so that import's expiry does not take it.
  if (other && other.import_id !== row.id && (other.import_id === null || other.status === "committed")) refuse(409, "conflict", "The organization already has an image " + imageId);
  await env.DB.prepare(
    `insert into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)
     on conflict (org_id, id) do update set import_id = excluded.import_id, dork_id = excluded.dork_id, mime = excluded.mime, bytes = excluded.bytes, data = excluded.data`,
  )
    .bind(row.org_id, imageId, meta.dorkId, row.id, r.data!.mime || meta.mime, bytes.length, bytes, meta.createdAt)
    .run();
  return { ok: true };
}

/** An org image for a member: one uploaded outside an import, or by an import that was committed. */
export async function orgImage(env: RuntimeEnv, orgId: string, imageId: string) {
  return env.DB.prepare(
    `select i.mime, i.data from org_images i left join runtime_imports r on r.id = i.import_id
     where i.org_id = ? and i.id = ? and (i.import_id is null or r.status = 'committed')`,
  )
    .bind(orgId, imageId)
    .first<{ mime: string; data: ArrayBuffer }>();
}

export async function importStatus(env: RuntimeEnv, row: Row) {
  const m = row.manifest ? (JSON.parse(row.manifest) as ExportManifest) : null;
  const sessions: Record<string, { nextSeq: number }> = {};
  for (const s of m?.sessions ?? []) sessions[s.id] = { nextSeq: (await storedCount(env, row.org_id, s.id)) + 1 };
  // "committed" lets a Mac whose commit answer was lost finish its move instead of retrying (docs/move-to-cloud.md).
  return { status: row.status, sessions };
}

// ---------------------------------------------------------------- commit

export type CommitReport = {
  runtime: "cloud";
  kind: ImportKind;
  sessions: number;
  events: number;
  builds: number;
  automations: number;
  mcpServers: number;
  skills: number;
  variables: number;
  images: number;
  skipped: { what: string; name: string; why: string }[];
  reenter: string[];
  macRemoved: boolean;
};

const HAVE = "already in the organization";

export async function commitImport(env: RuntimeEnv, row: Row, userId: string): Promise<CommitReport> {
  open(row);
  const m = manifestOf(row);
  const missing = [];
  for (const s of m.sessions) {
    const have = await storedCount(env, row.org_id, s.id);
    if (have !== s.events.count) missing.push({ sessionId: s.id, nextSeq: have + 1 });
  }
  const images = m.images ?? [];
  const have = new Set(
    images.length ? (await env.DB.prepare("select id from org_images where org_id = ? and import_id = ?").bind(row.org_id, row.id).all<{ id: string }>()).results.map((r) => r.id) : [],
  );
  const missingImages = images.filter((i) => !have.has(i.id)).map((i) => i.id);
  if (missing.length || missingImages.length) refuse(409, "conflict", "Some events or images are missing", { missing, missingImages });
  const privateJwk = JSON.parse(await openOrg(env, row.org_id, "import|" + row.id, row.private_jwk_enc)) as Jwk;
  const opened = await openImportSealed(privateJwk, m).catch(() => refuse(400, "invalid", "The sealed values cannot be opened with this import's key"));
  const orgId = row.org_id;
  const skipped: CommitReport["skipped"] = [];
  const { plan } = await entitlementsFor(env, orgId);
  // What the org has already (it may run here: a second Mac, or a copy into a team) stays; the import adds what is new.
  const names = async (sql: string) => new Set((await env.DB.prepare(sql).bind(orgId).all<{ name: string }>()).results.map((r) => r.name));

  // Shared variables become org secrets (handed to agents' environments by configure).
  let variables = 0;
  const secrets = await names("select name from org_secrets where org_id = ?");
  for (const v of m.variables) {
    if (!SECRET_NAME.test(v.name)) {
      skipped.push({ what: "variable", name: v.name, why: "names here are A-Z, 0-9 and _, starting with a letter" });
      continue;
    }
    if (secrets.has(v.name)) {
      skipped.push({ what: "variable", name: v.name, why: HAVE });
      continue;
    }
    await setSecret(env, orgId, v.name, await opened("variable|" + v.name, v.value), userId);
    variables++;
  }

  // MCP servers, with their secrets (the full URL, headers and env). OAuth sign-ins do not move: such a server needs signing in again.
  let mcpServers = 0;
  const servers = await names("select name from org_mcp_servers where org_id = ?");
  for (const s of m.mcpServers) {
    if (servers.has(s.name)) {
      skipped.push({ what: "mcp", name: s.name, why: HAVE });
      continue;
    }
    const sec = JSON.parse(await opened("mcp|" + s.name, s.secrets)) as { headers?: Record<string, string>; env?: Record<string, string>; url?: string };
    try {
      await putMcpServer(
        env,
        orgId,
        s.name,
        s.transport === "http" ? { transport: "http", url: sec.url ?? s.url, headers: sec.headers ?? {} } : { transport: "stdio", command: s.command, args: s.args, env: sec.env ?? {} },
        userId,
      );
      mcpServers++;
      if (s.oauth) skipped.push({ what: "mcp", name: s.name, why: "its OAuth sign-in does not move: sign in again in Customize" });
    } catch (e) {
      if (!(e instanceof McpInvalid)) throw e;
      skipped.push({ what: "mcp", name: s.name, why: e.message });
    }
  }

  // Skills, as stored on the Mac; one the org already has stays.
  let skills = 0;
  for (const k of m.skills) {
    const { meta } = await env.DB.prepare(
      `insert into org_skills (org_id, name, description, repo, ref, path, sha, digest, file_count, bytes, files, installed_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) on conflict (org_id, name) do nothing`,
    )
      .bind(orgId, k.name, k.description, k.repo, k.ref, k.path, k.sha, k.digest, k.fileCount, k.bytes, k.files, k.installedAt, k.updatedAt)
      .run();
    if (meta.changes) skills++;
    else skipped.push({ what: "skill", name: k.name, why: HAVE });
  }

  // Builds: their definitions and variables (values sealed again under this org's key and the build's id here). Images do not move;
  // an approved build that had one is built again below. `buildIds` maps the Mac's ids to this org's for automations and sessions.
  const buildIds = new Map<string, string>();
  const rebuild: { id: string; name: string }[] = [];
  for (const b of m.builds) {
    try {
      const vars = [];
      for (const v of b.vars) vars.push({ name: v.name, secret: v.secret, buildTime: v.buildTime, value: v.value === null ? null : await opened(`build-var|${b.id}|${v.name}`, v.value) });
      const made = await importBuild(env, orgId, b, vars);
      buildIds.set(b.id, made.id);
      if (b.approved && b.hadImage) rebuild.push(made);
    } catch (e) {
      if (!(e instanceof BuildError)) throw e;
      skipped.push({ what: "build", name: b.name, why: e.message });
    }
  }
  const newBuildId = (id: string | null) => (id ? (buildIds.get(id) ?? null) : null);
  if (m.defaultBuildId && buildIds.has(m.defaultBuildId)) await setDefaultIfNone(env, orgId, buildIds.get(m.defaultBuildId)!);

  // Automations, with fresh schedules (the Mac turns its own off after the commit), on their build here.
  let automations = 0;
  for (const a of m.automations) {
    try {
      await createAutomation(env, orgId, {
        name: a.name,
        mode: a.mode,
        enabled: a.enabled,
        triggers: a.triggers,
        instructions: a.instructions,
        model: a.model,
        effort: a.effort,
        buildId: newBuildId(a.buildId),
      });
      automations++;
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      skipped.push({ what: "automation", name: a.name, why: why.slice(0, 200) });
    }
  }

  // Sessions: asleep, their transcripts already in s2. On Teams (the org's own Boat key) a session keeps its box and the agent's
  // session to resume; on Cloud the box is on another account, and a local session (on the Mac itself) never had one: the next
  // message starts a new box from the pushed branch.
  const keepBox = plan === "teams";
  const now = Date.now();
  const stmts = m.sessions.map((s) => {
    const keep = keepBox && s.location !== "local";
    return env.DB.prepare(
      `insert into runtime_sessions (id, org_id, title, provider, mode, repo, branch, model, effort, build_id, created_by, created_by_name, state, archived, queued,
         box_id, box_provider, preview, agent_session_id, created_at, last_activity_at, code_mode)
       values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?) on conflict (id) do nothing`,
    ).bind(
      s.id,
      orgId,
      s.title.slice(0, 120) || "Moved session",
      s.provider,
      s.mode,
      s.repo || null,
      s.branch || null,
      s.model,
      s.effort,
      newBuildId(s.buildId),
      s.createdBy?.id ?? null,
      s.createdBy?.name ?? null,
      s.state === "error" ? "error" : "sleeping",
      s.archived ? 1 : 0,
      keep ? s.boxId : null,
      keep && s.boxId ? "teams" : null,
      s.preview,
      keep ? s.claudeSessionId : null,
      s.createdAt || now,
      s.lastActivityAt || now,
      s.provider === "claude" && s.codeMode ? 1 : 0,
    );
  });
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
  // The Mac's Code Mode comes along (Settings › Sessions), unless the org already has its own.
  if (m.settings.claudeCodeMode)
    await env.DB.prepare("insert into org_runtime_settings (org_id, claude_code_mode, updated_at) values (?, 1, ?) on conflict (org_id) do nothing").bind(orgId, now).run();

  // The Mac: a team taken over loses it (back to its owner's personal org; it keeps its paused local copy). The personal workspace
  // keeps its Mac (it is the owner's own), and a copy leaves the Mac where it is.
  let macRemoved = false;
  if (row.mac_id && row.kind === "takeover") {
    const mac = await env.DB.prepare("select user_id from macs where id = ? and org_id = ? and revoked_at is null").bind(row.mac_id, orgId).first<{ user_id: string }>();
    if (mac) {
      const personal = await ensurePersonalOrg(env, mac.user_id);
      if (personal !== orgId) {
        await env.DB.prepare("update macs set org_id = ? where id = ? and org_id = ?").bind(personal, row.mac_id, orgId).run();
        macRemoved = true;
      }
    }
  }

  // Builds that had an image on the Mac and were approved there are built again here, when the org can run Boat jobs now. A run that
  // cannot start is reported, never a failed commit: the owner builds it from the build's page.
  for (const b of rebuild) {
    try {
      await startRun(env, orgId, b.id, { kind: "image", by: "owner" });
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      skipped.push({ what: "build-image", name: b.name, why: ("not built yet: " + why).slice(0, 200) });
    }
  }

  const events = m.sessions.reduce((n, s) => n + s.events.count, 0);
  const report: CommitReport = {
    runtime: "cloud",
    kind: row.kind,
    sessions: m.sessions.length,
    events,
    builds: buildIds.size,
    automations,
    mcpServers,
    skills,
    variables,
    images: images.length,
    skipped,
    reenter: m.settings.reenter,
    macRemoved,
  };
  await env.DB.prepare("update runtime_imports set status = 'committed', committed_at = ?, result = ? where id = ?").bind(now, JSON.stringify(report), row.id).run();
  const realtime = realtimeFromEnv(env);
  for (const s of m.sessions) await realtime?.publishFeed(orgId, { t: "dork", dorkId: s.id }).catch(() => {});
  return report;
}

// ---------------------------------------------------------------- expiry (the minute cron)

/** Open imports past their time: the streams they wrote (sessions that never became rows) are deleted, then the import. */
export async function expireImports(env: RuntimeEnv, now = Date.now()) {
  const { results } = await env.DB.prepare("select * from runtime_imports where status = 'open' and expires_at <= ? limit 20").bind(now).all<Row>();
  const realtime = realtimeFromEnv(env);
  for (const r of results) {
    const m = r.manifest ? (JSON.parse(r.manifest) as ExportManifest) : null;
    // Streams are per org and session, shared by every import of that session: one still in use by another open import of the org
    // (a move started again) or already a session (committed) is not this import's to delete.
    const { results: others } = await env.DB.prepare("select manifest from runtime_imports where org_id = ? and status = 'open' and id != ? and expires_at > ?")
      .bind(r.org_id, r.id, now)
      .all<{ manifest: string | null }>();
    const inUse = new Set(others.flatMap((o) => (o.manifest ? (JSON.parse(o.manifest) as ExportManifest).sessions.map((s) => s.id) : [])));
    for (const s of m?.sessions ?? []) {
      if (inUse.has(s.id)) continue;
      const row = await env.DB.prepare("select 1 as x from runtime_sessions where id = ?").bind(s.id).first();
      if (!row) await realtime?.deleteSession(r.org_id, s.id).catch((e) => console.error("imports: cleanup", e instanceof Error ? e.message : e));
    }
    await env.DB.batch([env.DB.prepare("delete from org_images where import_id = ?").bind(r.id), env.DB.prepare("delete from runtime_imports where id = ? and status = 'open'").bind(r.id)]);
  }
  return results.length;
}
