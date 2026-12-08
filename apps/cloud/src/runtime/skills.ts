// An org's skills (Customize; apps/server's services/skills.ts on D1). An owner or admin pastes a GitHub repository or an
// `npx skills add` command; the Worker downloads the repository at one commit, keeps each chosen skill's folder, and every cloud
// session gets it in ~/.claude/skills through the bridge (configure lists name and digest: skillRefs; the skill rpc returns the
// files: skillBundle). Public repositories are read without the GitHub API (its unauthenticated limit is per IP, and Workers share
// theirs): refs from git's smart-HTTP advertisement, the tarball from codeload. Private ones wait for the GitHub App's token.
import { gzipSync, gunzipSync } from "node:zlib";
import {
  findSkills,
  MAX_SKILL_BYTES,
  MAX_SKILL_FILES,
  MAX_SKILL_PATH,
  MAX_TARBALL_BYTES,
  parseSkillSource,
  skillDigest,
  SourceError,
  untar,
  type FoundSkill,
  type ParsedSource,
  MAX_SKILLS_PER_FETCH,
  type SkillBundle,
  type SkillBundles,
  type SkillRef,
  type SkillResolution,
  type SkillView,
} from "./core";
import type { RuntimeEnv } from "./env";
import { parseRefAdvertisement } from "./git-refs";
import { reconfigureAwake } from "./mcp";

const MAX_SKILLS = 200;

/** Where repositories are read: GitHub, or (DEV=1, SKILLS_GIT_BASE) a local git server for tests. Set per request by the routes. */
const hosts = { git: "https://github.com", codeload: "https://codeload.github.com" };
export function useGitHosts(env: RuntimeEnv & { SKILLS_GIT_BASE?: string }) {
  const local = env.DEV === "1" ? env.SKILLS_GIT_BASE : undefined;
  hosts.git = local ?? "https://github.com";
  hosts.codeload = local ?? "https://codeload.github.com";
}
const CHUNK = 1_000_000;
const TIMEOUT_MS = 60_000;

/** A refusal with an HTTP status and an AppError code, for the routes. */
export class SkillError extends Error {
  constructor(
    readonly status: number,
    readonly code: "invalid" | "not_found" | "failed" | "limit",
    message: string,
  ) {
    super(message);
  }
}
const no = (status: number, code: SkillError["code"], message: string): never => {
  throw new SkillError(status, code, message);
};

type Row = {
  org_id: string;
  name: string;
  description: string;
  repo: string;
  ref: string | null;
  path: string;
  sha: string;
  digest: string;
  file_count: number;
  bytes: number;
  chunks: number;
  installed_at: number;
  updated_at: number;
};

const viewOf = (r: Row): SkillView => ({
  name: r.name,
  description: r.description,
  source: { repo: r.repo, ref: r.ref, path: r.path },
  sha: r.sha,
  url: `https://github.com/${r.repo}/tree/${r.sha}${r.path ? `/${r.path}` : ""}`,
  fileCount: r.file_count,
  bytes: r.bytes,
  installedAt: r.installed_at,
  updatedAt: r.updated_at,
});

export async function listSkills(env: RuntimeEnv, orgId: string): Promise<SkillView[]> {
  const { results } = await env.DB.prepare("select * from org_skills where org_id = ? order by name").bind(orgId).all<Row>();
  return results.map(viewOf);
}

/** What configure carries: each skill's name and digest. The bridge fetches the files of the ones it does not have. */
export async function skillRefs(env: RuntimeEnv, orgId: string): Promise<SkillRef[]> {
  return (await env.DB.prepare("select name, digest from org_skills where org_id = ? order by name").bind(orgId).all<SkillRef>()).results;
}

/** The bridge's skill rpc: one skill's files. Skills hold no secrets; the caller has authenticated the session's bridge. */
export async function skillBundle(env: RuntimeEnv, orgId: string, name: unknown): Promise<SkillBundle> {
  if (typeof name !== "string") return no(400, "invalid", "name is required");
  // One batch is one transaction: the digest and the chunks come from the same snapshot, even while an update commits.
  const [meta, parts] = await env.DB.batch([
    env.DB.prepare("select name, digest, chunks, files from org_skills where org_id = ? and name = ?").bind(orgId, name),
    env.DB.prepare("select data from org_skill_chunks where org_id = ? and name = ? order by idx").bind(orgId, name),
  ]);
  const row = (meta.results as BundleRow[])[0];
  if (!row) return no(404, "not_found", "no such skill");
  return bundleOf(row, parts.results as ChunkRow[]);
}

/** Raw bytes one `skills` answer carries at most (one larger skill still goes alone): base64 and JSON grow it by about a third. */
const BUNDLES_BUDGET = 6_000_000;

/**
 * The bridge's skills rpc: the files of many skills in one round trip, so a new box does not wait on one request per skill before
 * its agent starts. Skills that would pass the budget are named in `rest` for the bridge to ask again; unknown names are left out.
 */
export async function skillBundles(env: RuntimeEnv, orgId: string, names: unknown): Promise<SkillBundles> {
  if (!Array.isArray(names) || names.length > MAX_SKILLS_PER_FETCH || !names.every((n) => typeof n === "string"))
    return no(400, "invalid", `names must be a list of at most ${MAX_SKILLS_PER_FETCH} skill names`);
  const wanted = [...new Set(names as string[])];
  if (!wanted.length) return { bundles: [], rest: [] };
  const marks = wanted.map(() => "?").join(", ");
  const { results: sizes } = await env.DB.prepare(`select name, bytes from org_skills where org_id = ? and name in (${marks})`)
    .bind(orgId, ...wanted)
    .all<{ name: string; bytes: number }>();
  const bytes = new Map(sizes.map((r) => [r.name, r.bytes]));
  const take: string[] = [];
  const rest: string[] = [];
  let total = 0;
  for (const name of wanted) {
    const size = bytes.get(name);
    if (size === undefined) continue;
    if (take.length && total + size > BUNDLES_BUDGET) rest.push(name);
    else (take.push(name), (total += size));
  }
  if (!take.length) return { bundles: [], rest };
  // As in skillBundle: one batch, so each digest and its chunks come from the same snapshot.
  const in_ = take.map(() => "?").join(", ");
  const [meta, parts] = await env.DB.batch([
    env.DB.prepare(`select name, digest, chunks, files from org_skills where org_id = ? and name in (${in_})`).bind(orgId, ...take),
    env.DB.prepare(`select name, data from org_skill_chunks where org_id = ? and name in (${in_}) order by name, idx`).bind(orgId, ...take),
  ]);
  const chunks = new Map<string, ChunkRow[]>();
  for (const c of parts.results as (ChunkRow & { name: string })[]) chunks.set(c.name, [...(chunks.get(c.name) ?? []), c]);
  const bundles: SkillBundle[] = [];
  for (const row of meta.results as BundleRow[]) {
    try {
      bundles.push(bundleOf(row, chunks.get(row.name) ?? []));
    } catch (e) {
      // An incomplete one is left out: the bridge logs it and asks again on the next configure, as with skillBundle's refusal.
      if (!(e instanceof SkillError)) throw e;
    }
  }
  return { bundles, rest };
}

type BundleRow = { name: string; digest: string; chunks: number; files: string | null };
type ChunkRow = { data: ArrayBuffer | number[] };

function bundleOf(row: BundleRow, parts: ChunkRow[]): SkillBundle {
  // An imported skill (Move to cloud) keeps its files in `files` (base64 of the gzipped JSON); an installed one in chunks.
  if (row.files)
    return { name: row.name, digest: row.digest, files: JSON.parse(new TextDecoder().decode(gunzipSync(Uint8Array.from(atob(row.files), (c) => c.charCodeAt(0))))) as SkillBundle["files"] };
  if (parts.length !== row.chunks) return no(500, "failed", "the skill's files are incomplete");
  const gz = concat(parts.map((r) => (r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data))));
  return { name: row.name, digest: row.digest, files: JSON.parse(new TextDecoder().decode(gunzipSync(gz))) as SkillBundle["files"] };
}

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
};

// ---------------------------------------------------------------- GitHub, without its API

async function get(url: string): Promise<Response> {
  try {
    return await fetch(url, { headers: { "User-Agent": "dorks-cloud" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return no(502, "failed", "GitHub could not be reached. Try again.");
  }
}

/** The repository's refs from git's smart-HTTP advertisement: HEAD, branches and tags (peeled), by name. */
async function refsOf(repo: string): Promise<Map<string, string>> {
  const res = await get(`${hosts.git}/${repo}.git/info/refs?service=git-upload-pack`);
  if (res.status === 401 || res.status === 403 || res.status === 404) return no(404, "not_found", `GitHub has no public repository ${repo}.`);
  if (!res.ok) return no(502, "failed", `GitHub answered ${res.status} for ${repo}.`);
  return parseRefAdvertisement(new Uint8Array(await res.arrayBuffer()));
}

/** The commit a ref names (null: the default branch, HEAD), or undefined when the repository has no such ref. */
function commitOf(refs: Map<string, string>, ref: string | null): string | undefined {
  if (ref === null) return refs.get("HEAD");
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  return refs.get(`refs/heads/${ref}`) ?? refs.get(`refs/tags/${ref}`);
}

async function tarball(repo: string, sha: string) {
  const res = await get(`${hosts.codeload}/${repo}/tar.gz/${sha}`);
  if (!res.ok) return no(502, "failed", `The download of ${repo} failed (${res.status}).`);
  if (Number(res.headers.get("content-length")) > MAX_TARBALL_BYTES) return no(400, "invalid", "That repository is too large to install skills from (over 64 MB).");
  const gz = new Uint8Array(await res.arrayBuffer());
  if (gz.length > MAX_TARBALL_BYTES) return no(400, "invalid", "That repository is too large to install skills from (over 64 MB).");
  try {
    return untar(gz);
  } catch (e) {
    console.error("skills: untar failed", repo, gz.length, Array.from(gz.subarray(0, 4)), e instanceof Error ? e.message : e);
    return no(502, "failed", `The download of ${repo} could not be read.`);
  }
}

type Resolved = { parsed: ParsedSource; repo: string; ref: string | null; sha: string; found: FoundSkill[] };

async function resolveParsed(parsed: ParsedSource): Promise<Resolved> {
  const repo = `${parsed.owner}/${parsed.repo}`;
  const refs = await refsOf(repo);
  let { ref, path } = parsed;
  let sha: string | undefined;
  if (parsed.refPath) {
    // A /tree/ URL is <ref>/<path> with no telling where the ref ends: the shortest ref the repository has.
    for (let i = 1; i <= Math.min(parsed.refPath.length, 6) && !sha; i++) {
      const r = parsed.refPath.slice(0, i).join("/");
      sha = commitOf(refs, r);
      if (sha) ((ref = r), (path = parsed.refPath.slice(i).join("/")));
    }
    if (!sha) return no(404, "not_found", `${repo} has no branch or tag ${parsed.refPath[0]}.`);
  } else sha = commitOf(refs, ref) ?? no(404, "not_found", `${repo} has no branch or tag ${ref}.`);
  const found = findSkills(await tarball(repo, sha!), path, parsed.repo);
  if (!found.length) return no(404, "not_found", `No SKILL.md found in ${repo}${path ? `/${path}` : ""}.`);
  return { parsed, repo, ref, sha: sha!, found };
}

function resolveText(input: unknown) {
  if (typeof input !== "string") return no(400, "invalid", "source must be text");
  try {
    return resolveParsed(parseSkillSource(input));
  } catch (e) {
    if (e instanceof SourceError) return no(400, "invalid", e.message);
    throw e;
  }
}

/** The skills a source holds, so an owner can choose before anything is saved. */
export async function resolveSkills(env: RuntimeEnv, orgId: string, source: unknown): Promise<SkillResolution> {
  const r = await resolveText(source);
  const installed = new Set((await listSkills(env, orgId)).map((s) => s.name));
  const names = new Set(r.found.map((s) => s.name));
  const requested = r.parsed.skills.includes("*") ? [...names] : r.parsed.skills.filter((s) => names.has(s));
  return {
    repo: r.repo,
    ref: r.ref,
    sha: r.sha,
    requested: requested.length || r.found.length > 1 ? requested : [r.found[0]!.name],
    skills: r.found.map((s) => ({ name: s.name, description: s.description, path: s.path, fileCount: s.files.length, bytes: s.bytes, installed: installed.has(s.name) })),
  };
}

function checkSize(s: FoundSkill) {
  if (s.files.length > MAX_SKILL_FILES) no(400, "invalid", `${s.name} has too many files (over ${MAX_SKILL_FILES}).`);
  if (s.bytes > MAX_SKILL_BYTES) no(400, "invalid", `${s.name} is too large (over 8 MB).`);
  const long = s.files.find((f) => f.path.length > MAX_SKILL_PATH);
  if (long) no(400, "invalid", `${s.name} has a file path longer than ${MAX_SKILL_PATH} characters.`);
}

const b64 = (d: Uint8Array) => {
  let s = "";
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
  return btoa(s);
};

/** Saves skills (rows and chunks, one batch per skill) and has the org's awake agents sync (no restart: Claude Code reloads skills). */
async function save(env: RuntimeEnv, orgId: string, r: Pick<Resolved, "repo" | "ref" | "sha">, skills: FoundSkill[], installedAt?: number) {
  const now = Date.now();
  for (const s of skills) {
    const gz = new Uint8Array(gzipSync(JSON.stringify(s.files.map((f) => ({ path: f.path, data: b64(f.data), ...(f.exec ? { exec: true } : {}) })))));
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < gz.length; i += CHUNK) chunks.push(gz.subarray(i, i + CHUNK));
    await env.DB.batch([
      env.DB.prepare("delete from org_skill_chunks where org_id = ? and name = ?").bind(orgId, s.name),
      ...chunks.map((c, idx) => env.DB.prepare("insert into org_skill_chunks (org_id, name, idx, data) values (?, ?, ?, ?)").bind(orgId, s.name, idx, c)),
      env.DB.prepare(
        `insert into org_skills (org_id, name, description, repo, ref, path, sha, digest, file_count, bytes, files, chunks, installed_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)
         on conflict (org_id, name) do update set description = excluded.description, repo = excluded.repo, ref = excluded.ref, path = excluded.path, sha = excluded.sha,
           digest = excluded.digest, file_count = excluded.file_count, bytes = excluded.bytes, files = '', chunks = excluded.chunks, updated_at = excluded.updated_at`,
      ).bind(orgId, s.name, s.description, r.repo, r.ref, s.path, r.sha, skillDigest(s.files), s.files.length, s.bytes, chunks.length, installedAt ?? now, now),
    ]);
  }
  await reconfigureAwake(env, orgId);
}

/** Installs the named skills of a source (all of them when it holds one and none is named). */
export async function installSkills(env: RuntimeEnv, orgId: string, input: { source?: unknown; skills?: unknown }) {
  const r = await resolveText(input.source);
  const want = Array.isArray(input.skills) ? input.skills.filter((s): s is string => typeof s === "string") : [];
  const pick = want.length ? r.found.filter((s) => want.includes(s.name)) : r.found.length === 1 ? r.found : [];
  if (!pick.length) no(400, "invalid", "Choose the skills to install.");
  pick.forEach(checkSize);
  const have = new Set((await listSkills(env, orgId)).map((s) => s.name));
  if (new Set([...have, ...pick.map((s) => s.name)]).size > MAX_SKILLS) no(400, "invalid", `at most ${MAX_SKILLS} skills`);
  await save(env, orgId, r, pick);
  return { installed: pick.map((s) => s.name) };
}

/** Downloads a skill again from its source (the same ref, so a branch moves forward). */
export async function updateSkill(env: RuntimeEnv, orgId: string, name: string) {
  const row = await env.DB.prepare("select * from org_skills where org_id = ? and name = ?").bind(orgId, name).first<Row>();
  if (!row) return no(404, "not_found", "no such skill");
  const [owner, repo] = row.repo.split("/") as [string, string];
  const at = (path: string): ParsedSource => ({ owner, repo, ref: row.ref, path, refPath: null, skills: [] });
  // Its own folder first (a root SKILL.md would hide a nested skill from a whole-repo search), then the repository, for a moved skill.
  const atPath = row.path ? await resolveParsed(at(row.path)).catch((e: unknown) => (e instanceof SkillError && e.code === "not_found" ? null : Promise.reject(e))) : null;
  const r = atPath?.found.some((f) => f.path === row.path) ? atPath : await resolveParsed(at(""));
  const s = r.found.find((f) => f.path === row.path) ?? r.found.find((f) => f.name === row.name);
  if (!s) return no(404, "not_found", `${row.repo} no longer has this skill.`);
  checkSize(s);
  if (r.sha === row.sha) return { updated: false };
  const changed = skillDigest(s.files) !== row.digest;
  await save(env, orgId, r, [{ ...s, name: row.name }], row.installed_at);
  return { updated: changed };
}

export async function deleteSkill(env: RuntimeEnv, orgId: string, name: string) {
  const [, res] = await env.DB.batch([
    env.DB.prepare("delete from org_skill_chunks where org_id = ? and name = ?").bind(orgId, name),
    env.DB.prepare("delete from org_skills where org_id = ? and name = ?").bind(orgId, name),
  ]);
  if (res.meta.changes) await reconfigureAwake(env, orgId);
  return res.meta.changes > 0;
}
