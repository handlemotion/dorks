// Previews for cloud sessions (apps/server services/bridge.ts showPreview): the agent's preview_show says its dev server is up; Boat hosts
// the port (core's driver, hostPort) and the URL is kept for the session's current box, where Chat details' Artifacts shows it as a
// running preview (the dork view's `previews`). A new box (a replacement, a fresh box after a lost one) starts with none.
import { BRIDGE_PORT } from "./core";
import type { RuntimeEnv } from "./env";
import { boatForExisting, type Provider } from "./jobs";
import { getSession, publishChange, type SessionRow } from "./lifecycle";

export type Preview = { port: number; url: string; title?: string };

export class PreviewError extends Error {
  constructor(
    readonly status: number,
    readonly code: "invalid" | "sleeping" | "failed" | "not_configured",
    message: string,
  ) {
    super(message);
  }
}

/** Ports Boat itself uses in every sandbox (https://docs.boat.dev/hosting): SSH, the desktop stream, its agents; and the bridge's own. */
const RESERVED_PORTS = new Set([22, 6080, 8090, 8911, BRIDGE_PORT]);
const reserved = (port: number) => RESERVED_PORTS.has(port) || (port >= 47984 && port <= 48010);
const MAX_PREVIEWS = 20;
const MAX_TITLE = 60;
const isPort = (p: unknown): p is number => typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= 65535;

/**
 * The bridge's show_preview {port, title?, localhost?, via?} -> {port, url, title?}. `via`: the port of the bridge's preview proxy in front
 * of `port` (on loopback); Boat hosts that one, and the preview is still listed under the dev server's port.
 */
export async function showPreview(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>): Promise<Preview> {
  const { port, via } = a;
  if (!isPort(port)) throw new PreviewError(400, "invalid", "port must be an integer from 1 to 65535");
  if (reserved(port)) throw new PreviewError(400, "invalid", `port ${port} is used by the sandbox itself; run the dev server on another port`);
  if (via !== undefined && (!isPort(via) || reserved(via) || via === port)) throw new PreviewError(400, "invalid", "via must be a free port of the box");
  const title = typeof a.title === "string" && a.title.trim() ? a.title.trim().slice(0, MAX_TITLE) : undefined;
  const row = (await getSession(env, s.id)) as (SessionRow & { box_provider?: Provider | null }) | null;
  if (!row?.box_id) throw new PreviewError(409, "sleeping", "the box is not running");
  const boxId = row.box_id;
  let url: string;
  try {
    const box = await boatForExisting(env, s.org_id, row.box_provider ?? undefined);
    if (!box.hostPort) throw new PreviewError(409, "not_configured", "this sandbox provider cannot host ports");
    ({ url } = isPort(via) ? await box.hostPort(boxId, via, { title, localhost: true }) : await box.hostPort(boxId, port, { title, localhost: a.localhost === true }));
  } catch (e) {
    if (e instanceof PreviewError) throw e;
    console.error("previews: host port failed", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    throw new PreviewError(502, "failed", "could not host the port");
  }
  // Kept only while the session is still on that box (a replacement meanwhile: the URL belongs to the old one). The oldest go past the cap.
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      `insert into runtime_previews (session_id, port, url, title, box_id, created_at) select ?, ?, ?, ?, ?, ? where exists
         (select 1 from runtime_sessions where id = ? and box_id = ? and deleting = 0)
       on conflict (session_id, port) do update set url = excluded.url, title = excluded.title, box_id = excluded.box_id, created_at = excluded.created_at`,
    ).bind(s.id, port, url, title ?? null, boxId, now, s.id, boxId),
    env.DB.prepare("delete from runtime_previews where session_id = ? and port not in (select port from runtime_previews where session_id = ? order by created_at desc limit ?)").bind(
      s.id,
      s.id,
      MAX_PREVIEWS,
    ),
  ]);
  await publishChange(env, s.org_id, s.id);
  return { port, url, ...(title ? { title } : {}) };
}

/** The bridge's hide_previews {ports}: their servers ended, so they leave Artifacts. Only the session's current box's own rows. */
export async function hidePreviews(env: RuntimeEnv, s: SessionRow, a: Record<string, unknown>): Promise<{ hidden: number }> {
  if (!Array.isArray(a.ports) || !a.ports.every(isPort)) throw new PreviewError(400, "invalid", "ports must be integers from 1 to 65535");
  const r = await env.DB.prepare(
    `delete from runtime_previews where session_id = ? and box_id = (select box_id from runtime_sessions where id = ?)
       and port in (select value from json_each(?))`,
  )
    .bind(s.id, s.id, JSON.stringify(a.ports))
    .run();
  const hidden = r.meta.changes;
  if (hidden) await publishChange(env, s.org_id, s.id);
  return { hidden };
}

type PreviewRow = { session_id: string; port: number; url: string; title: string | null };
const view = (r: PreviewRow): Preview => ({ port: r.port, url: r.url, ...(r.title ? { title: r.title } : {}) });

/** The previews of these sessions' current boxes, by session, oldest first (apps/server keeps them in the order they were shown). */
export async function previewsOf(env: RuntimeEnv, sessionIds: string[]): Promise<Map<string, Preview[]>> {
  const out = new Map<string, Preview[]>();
  if (!sessionIds.length) return out;
  const { results } = await env.DB.prepare(
    `select p.session_id, p.port, p.url, p.title from runtime_previews p join runtime_sessions s on s.id = p.session_id and s.box_id = p.box_id
      where p.session_id in (select value from json_each(?)) order by p.created_at, p.port`,
  )
    .bind(JSON.stringify(sessionIds))
    .all<PreviewRow>();
  for (const r of results) out.set(r.session_id, [...(out.get(r.session_id) ?? []), view(r)]);
  return out;
}

/** A new box for the session: the previews of every other box go (their URLs end with that box). */
export const clearOtherPreviews = (env: RuntimeEnv, sessionId: string, boxId: string) => env.DB.prepare("delete from runtime_previews where session_id = ? and box_id != ?").bind(sessionId, boxId);

export const deleteSessionPreviews = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_previews where session_id = ?").bind(sessionId);
