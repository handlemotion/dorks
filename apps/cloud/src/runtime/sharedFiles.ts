// Files a dork gives the user (the bridge's PUT /v1/bridge/:id/files/:name from the `file_share` tool, or a pi dork's own file_share):
// any type, up to MAX_SHARED_FILE_BYTES. The bytes live in the private NERD_STATE bucket, the row in org_files. The message names a file with
// @dorks/shared fileMarkdown, and members download it at GET /v1/orgs/:orgId/api/files/:id, always as an attachment.
import { MAX_SHARED_FILE_BYTES, safeFileName, type SharedFile } from "@dorks/shared";
import type { RuntimeEnv } from "./env";

const ID = /^[0-9a-f]{32}$/;
/** A session keeps its newest files; past it the oldest go, so a looping agent cannot fill the bucket. */
export const MAX_SHARED_FILES = 200;

export class FileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const objectKey = (orgId: string, id: string) => `chat-files/${orgId}/${id}`;
const bucketOf = (env: RuntimeEnv) => (env as unknown as { NERD_STATE?: R2Bucket }).NERD_STATE;

async function idOf(key: string) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return [...hash.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Stores a file as the session's. `key`: the call that shares it, so a call that runs again shares the same file, not a second one. */
export async function shareFile(env: RuntimeEnv, orgId: string, dorkId: string, rawName: string, bytes: Uint8Array, key?: string): Promise<SharedFile> {
  if (!bytes.length) throw new FileError(400, "invalid", "The file is empty");
  if (bytes.length > MAX_SHARED_FILE_BYTES) throw new FileError(413, "too_large", "Files can be at most 25 MB");
  const bucket = bucketOf(env);
  if (!bucket) throw new FileError(503, "not_configured", "File storage is not configured");
  const name = safeFileName(rawName);
  const id = key ? await idOf(`${orgId}|${dorkId}|${key}`) : crypto.randomUUID().replaceAll("-", "");
  await bucket.put(objectKey(orgId, id), bytes, { httpMetadata: { contentType: "application/octet-stream" } });
  await env.DB.prepare("insert or replace into org_files (org_id, id, dork_id, name, bytes, created_at) values (?, ?, ?, ?, ?, ?)").bind(orgId, id, dorkId, name, bytes.length, Date.now()).run();
  const { results: old } = await env.DB.prepare("select id from org_files where org_id = ? and dork_id = ? order by created_at desc, id limit -1 offset ?")
    .bind(orgId, dorkId, MAX_SHARED_FILES)
    .all<{ id: string }>();
  await remove(env, orgId, old);
  return { id, name, size: bytes.length };
}

/** The download of a file for a member of its org; null when there is no such file. */
export async function serveFile(env: RuntimeEnv, orgId: string, id: string): Promise<Response | null> {
  if (!ID.test(id)) return null;
  const row = await env.DB.prepare("select name from org_files where org_id = ? and id = ?").bind(orgId, id).first<{ name: string }>();
  const object = row && (await bucketOf(env)?.get(objectKey(orgId, id)));
  if (!object) return null;
  const name = encodeURIComponent(row.name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return new Response(object.body, {
    headers: {
      "content-type": "application/octet-stream",
      "content-length": String(object.size),
      // Never rendered on our origin: an HTML or SVG file an agent wrote could carry script.
      "content-disposition": `attachment; filename*=UTF-8''${name}`,
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=3600",
    },
  });
}

/** The session is being deleted: its files pass to the dork that started it (its thread names them too), else they go. */
export async function releaseSessionSharedFiles(env: RuntimeEnv, orgId: string, dorkId: string) {
  const parent = await env.DB.prepare("select p.id from runtime_sessions s join runtime_sessions p on p.id = s.parent_id and p.org_id = s.org_id where s.id = ? and coalesce(p.deleting, 0) = 0")
    .bind(dorkId)
    .first<{ id: string }>();
  if (parent) return void (await env.DB.prepare("update org_files set dork_id = ? where org_id = ? and dork_id = ?").bind(parent.id, orgId, dorkId).run());
  const { results } = await env.DB.prepare("select id from org_files where org_id = ? and dork_id = ?").bind(orgId, dorkId).all<{ id: string }>();
  await remove(env, orgId, results);
}

/** Bytes first: a row whose bytes are gone reads as "no such file", while bytes without a row would stay forever. */
async function remove(env: RuntimeEnv, orgId: string, files: { id: string }[]) {
  for (let i = 0; i < files.length; i += 50) {
    const ids = files.slice(i, i + 50).map((f) => f.id);
    await bucketOf(env)?.delete(ids.map((id) => objectKey(orgId, id)));
    await env.DB.prepare(`delete from org_files where org_id = ? and id in (${ids.map(() => "?").join(", ")})`)
      .bind(orgId, ...ids)
      .run();
  }
}
