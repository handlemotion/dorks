// Chat images of cloud sessions (apps/server's services/bridge.ts "shared images", on D1): what the composer attaches
// (POST /v1/orgs/:orgId/api/images, claimed by the message that names it as dorks-image:<id>), what the agent shares with
// screenshot_share (the bridge's `share_image` op), and what the bridge loads to put an attachment in the agent's turn (`get_image`).
// They live in org_images beside the ones "Move to cloud" imported, and members read them at GET /v1/orgs/:orgId/api/images/:id.
//
// A D1 row holds at most 2 MB, so an image past MAX_STORED_BYTES is re-encoded as WebP (the Images binding) to fit; one that still
// does not fit is refused. The agent sees no difference: Claude scales images down well below this anyway.
import type { RuntimeEnv } from "./env";
import { MAX_IMAGE_BYTES as MAX_STORED_BYTES } from "./imports";
import { publishChange } from "./lifecycle";

/** What the app and the bridge send at most (apps/server's MAX_IMAGE_BYTES): the composer and screenshot_share allow 8 MB. */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** How long an upload may wait for the message that names it: an abandoned attachment is deleted after this. */
export const UNCLAIMED_IMAGE_MS = 24 * 60 * 60 * 1000;
const ID = /^[0-9a-f]{32}$/;
/** A session keeps its newest shared screenshots (apps/server's MAX_IMAGES); past it the oldest go, so a looping agent cannot fill D1. */
export const MAX_SHARED = 200;
const MAX_CAPTION = 200;
const NAMED = /dorks-image:([0-9a-f]{32})/g;

export class ImageError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The image type from its magic bytes, or null. Only formats every webview renders; never SVG (it can carry script). */
export function imageMime(b: Uint8Array): string | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  return null;
}

/** A PNG's pixel size from its IHDR chunk (the lightbox sizes its viewer with it). */
function pngSize(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.length < 24) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

const newId = () => crypto.randomUUID().replaceAll("-", "");

/** The checked bytes and type, made to fit a D1 row: re-encoded as WebP past MAX_STORED_BYTES (never a GIF, which would lose its frames). */
async function storable(env: RuntimeEnv, bytes: Uint8Array): Promise<{ bytes: Uint8Array; mime: string }> {
  if (!bytes.length) throw new ImageError(400, "invalid", "The image is empty");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new ImageError(413, "too_large", "Images can be at most 8 MB");
  const mime = imageMime(bytes);
  if (!mime) throw new ImageError(415, "invalid", "Only PNG, JPEG, WebP or GIF images can be attached");
  if (bytes.length <= MAX_STORED_BYTES) return { bytes, mime };
  const tooBig = new ImageError(413, "too_large", "This image is too large for a cloud worker; attach one under 2 MB");
  if (!env.IMAGES || mime === "image/gif") throw tooBig;
  const stream = () => new Blob([bytes]).stream();
  for (const [width, quality] of [
    [2560, 85],
    [1920, 80],
    [1568, 75],
  ] as const) {
    try {
      const out = await env.IMAGES.input(stream()).transform({ width, fit: "scale-down" }).output({ format: "image/webp", quality });
      const webp = new Uint8Array(await out.response().arrayBuffer());
      if (webp.length <= MAX_STORED_BYTES) return { bytes: webp, mime: "image/webp" };
    } catch (e) {
      console.error("chat images: could not re-encode", e instanceof Error ? e.message : e);
      throw tooBig;
    }
  }
  throw tooBig;
}

/** An attachment a member uploaded, not yet in a message: unclaimed (no dork) until a message names it. */
export async function uploadImage(env: RuntimeEnv, orgId: string, raw: Uint8Array): Promise<{ id: string }> {
  // Uploads are the only way unclaimed images appear, so sweeping here bounds them without a timer.
  await env.DB.prepare("delete from org_images where org_id = ? and dork_id is null and import_id is null and created_at < ?")
    .bind(orgId, Date.now() - UNCLAIMED_IMAGE_MS)
    .run();
  const { bytes, mime } = await storable(env, raw);
  const id = newId();
  await env.DB.prepare("insert into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at) values (?, ?, null, null, ?, ?, ?, ?)")
    .bind(orgId, id, mime, bytes.length, bytes, Date.now())
    .run();
  return { id };
}

/** The attachments a message names become the session's. Ids another session holds, or an import's, are left alone. */
export async function claimImages(env: RuntimeEnv, orgId: string, dorkId: string, text: string) {
  const ids = [...new Set([...text.matchAll(NAMED)].map((m) => m[1]!))].slice(0, 50);
  if (!ids.length) return;
  await env.DB.prepare(`update org_images set dork_id = ? where org_id = ? and dork_id is null and import_id is null and id in (${ids.map(() => "?").join(", ")})`)
    .bind(dorkId, orgId, ...ids)
    .run();
}

/** `get_image`: an image of this session as base64 (the bridge puts attachments in the agent's turn), or null. */
export async function getImage(env: RuntimeEnv, orgId: string, dorkId: string, id: unknown): Promise<{ mime: string; data: string } | null> {
  if (typeof id !== "string" || !ID.test(id)) return null;
  const r = await env.DB.prepare("select mime, data from org_images where org_id = ? and id = ? and dork_id = ?").bind(orgId, id, dorkId).first<{ mime: string; data: ArrayBuffer | number[] }>();
  if (!r) return null;
  const bytes = r.data instanceof ArrayBuffer ? new Uint8Array(r.data) : Uint8Array.from(r.data); // D1 may hand a blob back as numbers
  return { mime: r.mime, data: base64(bytes) };
}

/**
 * `share_image`: the agent's screenshot_share {data, caption?}. Stored as the session's and listed in its view's `images` (Chat details'
 * Artifacts); it puts ![caption](dorks-image:<id>) in its answer.
 */
export async function shareImage(env: RuntimeEnv, orgId: string, dorkId: string, data: unknown, caption?: unknown): Promise<{ id: string; width?: number; height?: number }> {
  if (typeof data !== "string" || !data) throw new ImageError(400, "invalid", "data must be a base64 image");
  let raw: Uint8Array;
  try {
    raw = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    throw new ImageError(400, "invalid", "data is not base64");
  }
  // The size of what was shared, not of a re-encoded copy: the bridge uses it to tell the agent a 1x capture is small.
  const size = imageMime(raw) === "image/png" ? pngSize(raw) : undefined;
  const { bytes, mime } = await storable(env, raw);
  const text = typeof caption === "string" ? caption.replace(/\s+/g, " ").trim().slice(0, MAX_CAPTION) : "";
  const id = newId();
  await env.DB.batch([
    env.DB.prepare("insert into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at, shared, caption, width, height) values (?, ?, ?, null, ?, ?, ?, ?, 1, ?, ?, ?)").bind(
      orgId,
      id,
      dorkId,
      mime,
      bytes.length,
      bytes,
      Date.now(),
      text || null,
      size?.width ?? null,
      size?.height ?? null,
    ),
    env.DB.prepare(
      `delete from org_images where org_id = ? and dork_id = ? and shared = 1 and id not in
         (select id from org_images where org_id = ? and dork_id = ? and shared = 1 order by created_at desc, id limit ?)`,
    ).bind(orgId, dorkId, orgId, dorkId, MAX_SHARED),
  ]);
  // The open chat reads the session again, and its Artifacts shows the new screenshot.
  await publishChange(env, orgId, dorkId);
  return { id, ...size };
}

/**
 * An image the Worker fetched for a session (a link card's picture, linkCards.ts): kept as the session's, not shared (Artifacts does not
 * list it), served to members like any chat image and deleted with the session. Resolves with its id.
 */
export async function keepImage(env: RuntimeEnv, orgId: string, dorkId: string, raw: Uint8Array): Promise<string> {
  const { bytes, mime } = await storable(env, raw);
  const id = newId();
  await env.DB.prepare("insert into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at) values (?, ?, ?, null, ?, ?, ?, ?)")
    .bind(orgId, id, dorkId, mime, bytes.length, bytes, Date.now())
    .run();
  return id;
}

/** Whose image a site's icon is: no session's, so none's end deletes it and the sweep of unclaimed uploads leaves it. */
const ICON_OWNER = "link-icons";

/**
 * A site's icon the Worker fetched for a link card (linkCards.ts): kept as the org's, one per icon URL (its id is the URL's hash, so
 * the icon a site serves today replaces yesterday's), served to members like any chat image. Resolves with its id.
 */
export async function keepIcon(env: RuntimeEnv, orgId: string, src: string, raw: Uint8Array): Promise<string> {
  const { bytes, mime } = await storable(env, raw);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${orgId}\n${src}`)));
  const id = [...hash.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
  await env.DB.prepare("insert or replace into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at) values (?, ?, ?, null, ?, ?, ?, ?)")
    .bind(orgId, id, ICON_OWNER, mime, bytes.length, bytes, Date.now())
    .run();
  return id;
}

/** A screenshot in the session view (apps/server's SharedImage). */
export type SharedImage = { id: string; caption?: string; width?: number; height?: number; createdAt: number };

/** The session's shared screenshots, oldest first, without their bytes. */
export async function sharedImages(env: RuntimeEnv, orgId: string, dorkId: string): Promise<SharedImage[]> {
  const { results } = await env.DB.prepare("select id, caption, width, height, created_at from org_images where dork_id = ? and org_id = ? and shared = 1 order by created_at, id")
    .bind(dorkId, orgId)
    .all<{ id: string; caption: string | null; width: number | null; height: number | null; created_at: number }>();
  return results.map((r) => ({
    id: r.id,
    ...(r.caption ? { caption: r.caption } : {}),
    ...(r.width && r.height ? { width: r.width, height: r.height } : {}),
    createdAt: r.created_at,
  }));
}

// ---------------------------------------------------------------- smaller copies (apps/server's services/imageThumbs.ts)
// A full-size screenshot is often 2880 px wide and a megabyte or two; an Artifacts tile draws it at 250 px. GET .../images/:id?w=640
// serves a WebP copy of a few dozen kilobytes instead, made once with the Images binding and kept in org_image_thumbs.

/** The widths a copy can have; a request is served at the smallest one at least as wide (the largest past them). */
export const THUMB_WIDTHS = [640, 1280, 1920] as const;

/** The copy width for a requested `?w=`, or null when the request asks for none. */
export function thumbWidth(requested: string | undefined): number | null {
  const w = Number(requested);
  if (!requested || !Number.isFinite(w) || w <= 0) return null;
  return THUMB_WIDTHS.find((t) => t >= w) ?? THUMB_WIDTHS[THUMB_WIDTHS.length - 1]!;
}

export const blobBytes = (d: ArrayBuffer | number[]) => (d instanceof ArrayBuffer ? new Uint8Array(d) : Uint8Array.from(d)); // D1 may hand a blob back as numbers

/** The stored copy of an image at `width`: its bytes, `"original"` when the original is served instead, or null when none is made yet. */
export async function storedThumb(env: RuntimeEnv, orgId: string, id: string, width: number): Promise<{ mime: string; bytes: Uint8Array } | "original" | null> {
  const r = await env.DB.prepare("select mime, data from org_image_thumbs where org_id = ? and id = ? and width = ?")
    .bind(orgId, id, width)
    .first<{ mime: string | null; data: ArrayBuffer | number[] | null }>();
  if (!r) return null;
  return r.data && r.mime ? { mime: r.mime, bytes: blobBytes(r.data) } : "original";
}

/**
 * Makes and stores the copy of an image at `width`. The original itself (stored as such) when a copy would not be smaller: an image
 * already that narrow, an animated GIF. A failed encode serves the original without storing anything, so the next request tries again.
 */
export async function makeThumb(env: RuntimeEnv, orgId: string, id: string, width: number, original: { mime: string; bytes: Uint8Array }) {
  const keep = async (thumb: { mime: string; bytes: Uint8Array } | null) => {
    await env.DB.prepare("insert or ignore into org_image_thumbs (org_id, id, width, mime, data) values (?, ?, ?, ?, ?)")
      .bind(orgId, id, width, thumb?.mime ?? null, thumb?.bytes ?? null)
      .run();
    return thumb ?? original;
  };
  if (original.mime === "image/gif" || !env.IMAGES) return keep(null);
  try {
    const info = await env.IMAGES.info(new Blob([original.bytes]).stream());
    if (!("width" in info) || info.width <= width) return keep(null);
    const out = await env.IMAGES.input(new Blob([original.bytes]).stream())
      .transform({ width, fit: "scale-down" })
      .output({ format: "image/webp", quality: 85 });
    const bytes = new Uint8Array(await out.response().arrayBuffer());
    return keep(bytes.length < original.bytes.length ? { mime: "image/webp", bytes } : null);
  } catch (e) {
    console.error("chat images: could not make a copy", e instanceof Error ? e.message : e);
    return original;
  }
}

function base64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
