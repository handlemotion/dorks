import { chownSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import { MAX_SKILLS_PER_FETCH, type SkillBundle, type SkillBundles, type SkillRef } from "@dorks/shared";
import { boxRepos } from "./box-git";
import type { Identity } from "./runas";

/** Repo-local `.claude/skills` directories under `cwd` (cwd itself and any checkouts inside it), for agents that only auto-discover `.agents/skills`. */
export function repoSkillDirs(cwd: string): string[] {
  const dirs = new Set<string>();
  for (const root of [cwd, ...boxRepos(cwd).map((r) => r.dir)]) {
    const dir = join(root, ".claude", "skills");
    if (existsSync(dir)) dirs.add(dir);
  }
  return [...dirs];
}

// The owner's skills (docs/skills.md): installed once in Customize, kept by the server, written here into the agent's
// ~/.claude/skills so every session has them. Claude Code reloads that folder by itself, so a change needs no restart.
//
// Only folders this bridge wrote are ever replaced or removed (recorded in <state dir>/skills.json): a skill the agent installed
// for this session alone (`npx skills add ... -g`) is left as it is, and wins over a shared skill of the same name.

type Log = (...a: unknown[]) => void;
type Manifest = Record<string, string>; // name -> digest

export interface SkillSyncDeps {
  stateDir: string;
  /** The Claude config dir of the agent (`$CLAUDE_CONFIG_DIR`, else `~/.claude` of the user it runs as). */
  configDir: string;
  runAs: Identity | null;
  fetch: (name: string) => Promise<SkillBundle>;
  /** Many skills in one round trip (the `skills` rpc). Absent, or refused (an older Worker): one `fetch` per skill. */
  fetchMany?: (names: string[]) => Promise<SkillBundles>;
  log: Log;
}

const manifestPath = (stateDir: string) => join(stateDir, "skills.json");

/** Prototype-free, so a skill named `constructor` or `toString` is never mistaken for one this bridge wrote. */
function readManifest(stateDir: string): Manifest {
  const out: Manifest = Object.create(null);
  try {
    const m = JSON.parse(readFileSync(manifestPath(stateDir), "utf8")) as unknown;
    if (m && typeof m === "object") for (const [k, v] of Object.entries(m)) if (typeof v === "string") out[k] = v;
  } catch {
    /* none yet */
  }
  return out;
}

/** A file path inside the skill folder, or null for one that would escape it. */
function safePath(root: string, rel: string): string | null {
  if (!rel || rel.startsWith("/") || rel.includes("\0") || rel.includes("\\")) return null;
  const p = normalize(join(root, rel));
  return p.startsWith(root + sep) ? p : null;
}

/** Gives the folder and everything in it to the agent's user, so it can read and run what it was given. */
function chownTree(path: string, id: Identity) {
  chownSync(path, id.uid, id.gid);
  if (!lstatSync(path).isDirectory()) return;
  for (const e of readdirSync(path)) chownTree(join(path, e), id);
}

function ensureDir(dir: string, id: Identity | null) {
  if (existsSync(dir)) return;
  ensureDir(dirname(dir), id);
  mkdirSync(dir, { mode: 0o755 });
  if (id) chownSync(dir, id.uid, id.gid);
}

/** Writes one skill to a fresh folder beside the target and swaps it in, so the agent never reads a half-written skill. */
function writeSkill(root: string, b: SkillBundle, id: Identity | null) {
  const tmp = join(root, `.dorks-${b.name}-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { mode: 0o755 });
  for (const f of b.files) {
    const p = safePath(tmp, f.path);
    if (!p) continue;
    mkdirSync(dirname(p), { recursive: true, mode: 0o755 });
    writeFileSync(p, Buffer.from(f.data, "base64"), { mode: f.exec ? 0o755 : 0o644 });
  }
  if (id) chownTree(tmp, id);
  const target = join(root, b.name);
  rmSync(target, { recursive: true, force: true });
  renameSync(tmp, target);
}

/**
 * Every skill the loop below will fetch (missing, or changed), asked for at once. A new box lacks them all and its agent waits for
 * them, so they come in a few batched round trips (`fetchMany`), not one request each.
 */
function prefetch(d: SkillSyncDeps, root: string, had: Manifest, want: readonly SkillRef[]) {
  const names = want.filter((s) => !(existsSync(join(root, s.name)) && (had[s.name] === s.digest || !had[s.name]))).map((s) => s.name);
  const fetched = new Map<string, Promise<SkillBundle>>();
  const settle = new Map<string, { resolve: (b: SkillBundle) => void; reject: (e: unknown) => void }>();
  for (const name of names) {
    const p = new Promise<SkillBundle>((resolve, reject) => settle.set(name, { resolve, reject }));
    p.catch(() => {}); // handled where it is awaited
    fetched.set(name, p);
  }
  const one = (name: string) => d.fetch(name).then(settle.get(name)!.resolve, settle.get(name)!.reject);
  const batch = async (lane: string[]) => {
    let left = lane;
    try {
      while (left.length) {
        const { bundles, rest } = await d.fetchMany!(left);
        for (const b of bundles) settle.get(b.name)?.resolve(b);
        const answered = new Set(bundles.map((b) => b.name));
        // Not in the answer and not left for later: the org has no such skill (now). Asked alone, it fails with the Worker's reason.
        for (const name of left) if (!answered.has(name) && !rest.includes(name)) void one(name);
        if (rest.length && !bundles.length) throw new Error("skills: the Worker sent none of them");
        left = rest.filter((n) => settle.has(n));
      }
    } catch {
      for (const name of left) void one(name);
    }
  };
  if (!d.fetchMany) names.forEach((n) => void one(n));
  else for (let i = 0; i < names.length; i += MAX_SKILLS_PER_FETCH) void batch(names.slice(i, i + MAX_SKILLS_PER_FETCH));
  return fetched;
}

/**
 * Brings the skills folder in step with the owner's list: writes new and changed skills, removes the ones the owner removed.
 * Never throws: a skill that cannot be fetched or written is logged and tried again on the next configure.
 */
export async function syncSkills(d: SkillSyncDeps, want: readonly SkillRef[]): Promise<void> {
  const had = readManifest(d.stateDir);
  if (!want.length && !Object.keys(had).length) return;
  const root = join(d.configDir, "skills");
  const next: Manifest = Object.create(null);
  try {
    ensureDir(root, d.runAs);
  } catch (e) {
    return d.log("skills: cannot create", root, (e as Error).message);
  }
  const wanted = new Set(want.map((s) => s.name));
  for (const name of Object.keys(had)) if (!wanted.has(name)) rmSync(join(root, name), { recursive: true, force: true });
  const fetched = prefetch(d, root, had, want);
  for (const s of want) {
    const dir = join(root, s.name);
    if (had[s.name] === s.digest && existsSync(dir)) {
      next[s.name] = s.digest;
      continue;
    }
    if (!had[s.name] && existsSync(dir)) {
      d.log("skills: keeping this session's own", s.name);
      continue;
    }
    try {
      const b = await fetched.get(s.name)!;
      writeSkill(root, b, d.runAs);
      next[s.name] = b.digest;
    } catch (e) {
      d.log("skills: could not install", s.name, (e as Error)?.message ?? e);
      if (had[s.name] && existsSync(dir)) next[s.name] = had[s.name]; // the old copy stays until the next try
    }
  }
  writeFileSync(manifestPath(d.stateDir), JSON.stringify(next));
}
