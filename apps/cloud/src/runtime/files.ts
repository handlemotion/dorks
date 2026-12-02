// Files for cloud sessions (docs/org-runtime.md, phase 10): apps/server's services/workspace.ts and services/files.ts.
//
// The Files tab (GET /api/dorks/:id/workspace, /workspace/tree, /workspace/file, PUT /workspace/file) and the Changes tab
// (GET /api/dorks/:id/workspace/changes) read and save the
// sandbox's checkouts through its bridge, and nothing is stored here. apps/server sends a `call` frame on the bridge's socket. A
// cloud bridge has no socket, so the call is a `call` record on the session's `commands` stream ({t: "call", id, op, args}). The
// bridge answers it in `events` as a "ret" record ({id, ok, result} or {id, ok: false, error}, id = the command's cid), and the
// request waits for that record with a long-poll read from the tail it saw before sending. A sleeping box is never woken for it.
//
// The `@` menu (GET /api/dorks/:id/files) searches the bridge's latest `files` frame, which /state stores (storeFiles).
import { MAX_FILE_BYTES, MAX_FILE_PATHS, rankFiles } from "@dorks/shared";
import { MAX_FILE_WRITE_BYTES, validRootId, validWorkspacePath, type WorkingChanges, type WorkspaceFile, type WorkspaceRoot, type WorkspaceTree } from "@dorks/shared";
import { MAX_COMMAND_BYTES, realtimeFromEnv, type Realtime } from "../realtime/index.ts";
import { sessionStreams } from "../realtime/names.ts";
import { header } from "@dorks/shared/s2Records";
import type { RuntimeEnv } from "./env";
import type { SessionRow } from "./lifecycle";

export const READ_MS = 20_000;
export const WRITE_MS = 30_000;

/** A refusal with apps/server's code (and its HTTP status, http/route.ts). */
export class FilesError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 502 | 503 | 504,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const fail = (status: FilesError["status"], code: string, message: string): never => {
  throw new FilesError(status, code, message);
};
const STATUS: Record<string, FilesError["status"]> = { invalid: 400, not_found: 404, conflict: 409 };

/** Who may ask the bridge: a box that is up. Archived sessions' boxes are paused. */
const awake = (s: SessionRow) => (s.state === "working" || s.state === "idle") && !s.archived;

/**
 * One call to the session's bridge: appends the `call` command and waits for its "ret" in `events`. `rt` and `now` are for tests.
 * The answer's error codes are the bridge's own (invalid, not_found, conflict; anything else is `failed`).
 */
export async function bridgeCall(env: RuntimeEnv, s: SessionRow, op: string, args: Record<string, unknown>, timeoutMs = READ_MS, rt: Realtime | null = realtimeFromEnv(env)): Promise<unknown> {
  if (!awake(s)) return fail(409, "sleeping", "The sandbox is asleep. Its files show while it is awake.");
  if (!rt) return fail(503, "not_configured", "Realtime is not configured");
  const cid = `call-${crypto.randomUUID().replaceAll("-", "")}`;
  const body = JSON.stringify({ t: "call", id: cid, op, args });
  if (new TextEncoder().encode(body).length > MAX_COMMAND_BYTES) return fail(400, "invalid", "That file is too large to save from here.");
  const { events } = sessionStreams(s.org_id, s.id);
  const s2 = rt.s2.withKey((await rt.keyFor(s.org_id, s.id)) ?? undefined);
  // Where the answer can first be: the events tail before the call exists.
  let from = (await s2.checkTail(events)).seq_num;
  await rt.sendCommand(s.org_id, s.id, { cid, body, by: "worker" });
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const wait = Math.max(1, Math.min(60, Math.ceil((end - Date.now()) / 1000)));
    const batch = await s2.read(events, { seqNum: from }, { wait, count: 1000, signal: AbortSignal.timeout(Math.max(1000, end - Date.now() + 2000)) }).catch((e) => {
      if (e instanceof DOMException || (e as Error)?.name === "TimeoutError" || (e as Error)?.name === "AbortError") return { records: [] };
      throw e;
    });
    for (const r of batch.records) {
      from = r.seq_num + 1;
      if (header(r, "k") !== "ret" || header(r, "id") !== cid) continue;
      let reply: { ok?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } } | null = null;
      try {
        reply = JSON.parse(r.body ?? "");
      } catch {
        /* below */
      }
      if (!reply || typeof reply !== "object") return fail(502, "failed", "The sandbox sent an answer this app cannot read.");
      if (reply.ok === true) return reply.result;
      const code = typeof reply.error?.code === "string" ? reply.error.code : "failed";
      const message = typeof reply.error?.message === "string" && reply.error.message ? reply.error.message : "The sandbox could not do that.";
      return fail(STATUS[code] ?? 502, STATUS[code] ? code : "failed", message);
    }
  }
  return fail(504, "timeout", "The sandbox did not answer in time.");
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const badAnswer = (): never => fail(502, "failed", "The sandbox sent an answer this app cannot read.");

/** GET /api/dorks/:id/workspace: the git checkouts in the box's work directory, the session's own first. */
export async function workspaceRoots(env: RuntimeEnv, s: SessionRow): Promise<{ roots: WorkspaceRoot[] }> {
  const r = obj(await bridgeCall(env, s, "fs.roots", {}));
  if (!Array.isArray(r.roots)) return badAnswer();
  const roots = r.roots.map(obj).filter((x) => validRootId(x.id) && typeof x.name === "string");
  return {
    roots: roots.slice(0, 50).map((x) => ({
      id: x.id as string,
      name: (x.name as string).slice(0, 200),
      ...(typeof x.branch === "string" && x.branch ? { branch: x.branch.slice(0, 250) } : {}),
      primary: x.primary === true,
    })),
  };
}

/** GET /api/dorks/:id/workspace/tree?root=: a checkout's files (tracked and untracked, not ignored) and their git status. */
export async function workspaceTree(env: RuntimeEnv, s: SessionRow, root: unknown): Promise<WorkspaceTree> {
  if (!validRootId(root)) return fail(400, "invalid", "root must name a repository in the sandbox");
  const r = obj(await bridgeCall(env, s, "fs.tree", { root }));
  if (!Array.isArray(r.paths) || !Array.isArray(r.status)) return badAnswer();
  return {
    root,
    paths: r.paths.filter((p): p is string => typeof p === "string"),
    truncated: r.truncated === true,
    status: r.status.map(obj).filter((x) => typeof x.path === "string" && typeof x.status === "string") as WorkspaceTree["status"],
  };
}

const MAX_CHANGED_FILES = 300;

/**
 * GET /api/dorks/:id/workspace/changes: the Changes tab, what the session's checkout changes against where its branch left the default
 * branch, committed or not (untracked files included), each file with its stats and, when it fits, its patch (the bridge's fs.changes).
 */
export async function workingChanges(env: RuntimeEnv, s: SessionRow): Promise<WorkingChanges> {
  const r = obj(await bridgeCall(env, s, "fs.changes", {}));
  if (!validRootId(r.root) || !Array.isArray(r.files)) return badAnswer();
  const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);
  const files = r.files
    .map(obj)
    .filter((f) => validWorkspacePath(f.path))
    .slice(0, MAX_CHANGED_FILES)
    .map((f) => ({ path: f.path as string, additions: count(f.additions), deletions: count(f.deletions), ...(typeof f.patch === "string" ? { patch: f.patch } : {}) }));
  return { root: r.root, files, truncated: r.truncated === true || r.files.length > files.length };
}

/** GET /api/dorks/:id/workspace/file?root=&path=: one file's text and its SHA-256, or only its size when binary or too large. */
export async function readWorkspaceFile(env: RuntimeEnv, s: SessionRow, root: unknown, path: unknown): Promise<WorkspaceFile> {
  if (!validRootId(root)) return fail(400, "invalid", "root must name a repository in the sandbox");
  if (!validWorkspacePath(path)) return fail(400, "invalid", "path must be a file in the repository");
  const r = obj(await bridgeCall(env, s, "fs.read", { root, path }));
  const size = typeof r.size === "number" ? r.size : 0;
  if (r.kind === "binary" || r.kind === "too_large") return { root, path, kind: r.kind, size };
  if (r.kind !== "text" || typeof r.contents !== "string" || typeof r.sha !== "string") return badAnswer();
  return { root, path, kind: "text", contents: r.contents, sha: r.sha, size };
}

/**
 * PUT /api/dorks/:id/workspace/file {root, path, contents, sha?}: replaces an existing file's text. `sha` is the version the
 * owner edited: the bridge refuses with `conflict` when the file on disk is another one, and a save without `sha` overwrites.
 * The command stream caps a record at 256 KiB, so a cloud save is at most that (apps/server: 1 MiB).
 */
export async function writeWorkspaceFile(env: RuntimeEnv, s: SessionRow, root: unknown, path: unknown, contents: unknown, sha: unknown): Promise<{ sha: string; size: number }> {
  if (!validRootId(root)) return fail(400, "invalid", "root must name a repository in the sandbox");
  if (!validWorkspacePath(path)) return fail(400, "invalid", "path must be a file in the repository");
  if (typeof contents !== "string") return fail(400, "invalid", "contents must be text");
  if (new TextEncoder().encode(contents).length > MAX_FILE_WRITE_BYTES) return fail(400, "invalid", "That file is too large to save from here.");
  if (sha !== undefined && sha !== null && (typeof sha !== "string" || !/^[0-9a-f]{64}$/.test(sha))) return fail(400, "invalid", "sha must be a SHA-256");
  const r = obj(await bridgeCall(env, s, "fs.write", { root, path, contents, ...(sha ? { sha } : {}) }, WRITE_MS));
  if (typeof r.sha !== "string") return badAnswer();
  return { sha: r.sha, size: typeof r.size === "number" ? r.size : 0 };
}

// ---------------------------------------------------------------- the `@` menu

/** The bridge's `files` frame (/state): kept per session, as apps/server's storeFiles. Ignored when malformed or too big. */
export async function storeFiles(env: RuntimeEnv, sessionId: string, frame: { paths?: unknown; truncated?: unknown }) {
  if (!Array.isArray(frame.paths) || frame.paths.length > MAX_FILE_PATHS || !frame.paths.every((p) => typeof p === "string" && p.length > 0 && p.length <= 1024)) return false;
  const paths = JSON.stringify(frame.paths);
  if (new TextEncoder().encode(paths).length > MAX_FILE_BYTES + 3 * MAX_FILE_PATHS) return false;
  await env.DB.prepare(
    "insert into runtime_session_files (session_id, paths, truncated, updated_at) values (?, ?, ?, ?) on conflict (session_id) do update set paths = excluded.paths, truncated = excluded.truncated, updated_at = excluded.updated_at",
  )
    .bind(sessionId, paths, frame.truncated === true ? 1 : 0, Date.now())
    .run();
  return true;
}

export interface FileSearch {
  files: string[];
  listed: boolean;
  truncated: boolean;
}

/** GET /api/dorks/:id/files?q=&limit=: the session's files that match (rankFiles), best first; works while the box sleeps. */
export async function searchFiles(env: RuntimeEnv, sessionId: string, query: string, limit = 50): Promise<FileSearch> {
  const row = await env.DB.prepare("select paths, truncated from runtime_session_files where session_id = ?").bind(sessionId).first<{ paths: string; truncated: number }>();
  if (!row) return { files: [], listed: false, truncated: false };
  const paths = JSON.parse(row.paths) as string[];
  return { files: rankFiles(paths, query.slice(0, 200), Math.min(Math.max(1, limit), 100)), listed: true, truncated: row.truncated === 1 };
}

export const deleteSessionFiles = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_session_files where session_id = ?").bind(sessionId);
