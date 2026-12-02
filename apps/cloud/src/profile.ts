import { Hono, type Context } from "hono";
import { getAuth } from "./auth";
import { forgetAuth, session, type AppEnv } from "./session";
import { can, orgRole } from "./teams";
import { fail } from "./util";

/**
 * The account's profile and the org logo, edited from the app (Settings › Account and Settings › Organization, through the local
 * server's cloud proxy). Names go through Better Auth's /api/auth/update-user; the pictures are uploaded here, normalised, stored in
 * R2 (binding AVATARS) and served from /v1/images/:key with long caching: every upload gets a new key, so a URL never changes content.
 *
 *   POST   /v1/me/avatar            the image bytes as the body (image/png, image/jpeg or image/webp, at most 2 MB) → { image }
 *   DELETE /v1/me/avatar            back to no picture
 *   GET    /v1/me/sessions          the account's signed-in sessions (no tokens), the caller's marked current
 *   DELETE /v1/me/sessions/:id      signs that session out
 *   DELETE /v1/me/sessions          signs out every session but the caller's
 *   POST   /v1/orgs/:orgId/logo     the org's logo, same rules (owner or admin) → { logo }
 *   DELETE /v1/orgs/:orgId/logo
 *   GET    /v1/images/:key          public, cached for a year
 */

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
/** Stored pictures are this many pixels square (cover crop, centred) when the Images binding is there. */
const SIZE = 512;
const TYPES = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" } as const;
type Kind = keyof typeof TYPES;

/** What the bytes are, by their signature (never the declared content type alone). */
export function sniff(b: Uint8Array): Kind | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  return null;
}

const imageUrl = (env: Env, key: string) => `${env.BETTER_AUTH_URL.replace(/\/+$/, "")}/v1/images/${key}`;

/** The R2 key behind one of our image URLs, or null for anything else (a Google or Apple picture, say). */
function ownKey(env: Env, url: string | null | undefined) {
  const prefix = imageUrl(env, "");
  return url?.startsWith(prefix) ? url.slice(prefix.length) : null;
}

/** The request body as a checked image: 413 past 2 MB, 415 when it is not a PNG, JPEG or WebP. */
async function readImage(c: Context<AppEnv>): Promise<{ bytes: Uint8Array; kind: Kind } | Response> {
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_IMAGE_BYTES) return fail(413, "too_large", "Pictures can be at most 2 MB");
  const type = (c.req.header("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!(Object.values(TYPES) as string[]).includes(type)) return fail(415, "invalid", "Upload a PNG, JPEG or WebP picture");
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  if (bytes.length > MAX_IMAGE_BYTES) return fail(413, "too_large", "Pictures can be at most 2 MB");
  const kind = sniff(bytes);
  if (!kind) return fail(415, "invalid", "That file is not a PNG, JPEG or WebP picture");
  return { bytes, kind };
}

/** A square SIZE×SIZE WebP via the Images binding (cover crop); the checked original when the binding is not configured. */
async function normalise(env: Env, img: { bytes: Uint8Array; kind: Kind }): Promise<{ body: Uint8Array; type: string } | Response> {
  if (!env.IMAGES) return { body: img.bytes, type: TYPES[img.kind] };
  const stream = () => new Blob([img.bytes]).stream();
  try {
    const info = await env.IMAGES.info(stream());
    if (!("width" in info) || info.width > 12_000 || info.height > 12_000) return fail(415, "invalid", "That picture is too large to process");
    const out = await env.IMAGES.input(stream()).transform({ width: SIZE, height: SIZE, fit: "cover", gravity: "center" }).output({ format: "image/webp", quality: 85 });
    // Buffered: R2 needs the length, and a 512 px WebP is small.
    return { body: new Uint8Array(await out.response().arrayBuffer()), type: "image/webp" };
  } catch (e) {
    console.error("images: could not process an upload", e instanceof Error ? e.message : e);
    return fail(415, "invalid", "That picture could not be read");
  }
}

async function store(env: Env, prefix: string, img: { bytes: Uint8Array; kind: Kind }) {
  if (!env.AVATARS) return fail(503, "not_configured", "Picture uploads are not configured");
  const out = await normalise(env, img);
  if (out instanceof Response) return out;
  const ext = out.type.split("/")[1];
  const key = `${prefix}/${crypto.randomUUID()}.${ext}`;
  await env.AVATARS.put(key, out.body, { httpMetadata: { contentType: out.type, cacheControl: "public, max-age=31536000, immutable" } });
  return key;
}

/** Removes a replaced picture (one of ours only) and this location's cached copy; best effort. */
async function drop(env: Env, url: string | null | undefined) {
  const key = ownKey(env, url);
  if (!key || !env.AVATARS || !url) return;
  await env.AVATARS.delete(key).catch((e) => console.error("images: could not delete", key, e));
  await edgeCache()
    ?.delete(new Request(url))
    .catch(() => false);
}

const edgeCache = () => (globalThis as { caches?: { default?: Cache } }).caches?.default;

export const profile = new Hono<AppEnv>();

// --- The account's picture: Better Auth's update-user, so its session data stays right ---

profile.post("/v1/me/avatar", session, async (c) => {
  const img = await readImage(c);
  if (img instanceof Response) return img;
  const key = await store(c.env, `u/${c.get("userId")}`, img);
  if (key instanceof Response) return key;
  const before = await c.env.DB.prepare('select image from "user" where id = ?').bind(c.get("userId")).first<{ image: string | null }>();
  const image = imageUrl(c.env, key);
  await getAuth(c.env).api.updateUser({ body: { image }, headers: c.req.raw.headers });
  await drop(c.env, before?.image);
  return c.json({ image });
});

profile.delete("/v1/me/avatar", session, async (c) => {
  const before = await c.env.DB.prepare('select image from "user" where id = ?').bind(c.get("userId")).first<{ image: string | null }>();
  await getAuth(c.env).api.updateUser({ body: { image: null }, headers: c.req.raw.headers });
  await drop(c.env, before?.image);
  return c.json({ image: null });
});

// --- Sessions: listed without their tokens, signed out by id ---

profile.get("/v1/me/sessions", session, async (c) => {
  const { results } = await c.env.DB.prepare(
    'select id, "createdAt", "updatedAt", "expiresAt", "ipAddress", "userAgent" from "session" where "userId" = ? and "expiresAt" > ? order by "updatedAt" desc',
  )
    .bind(c.get("userId"), new Date().toISOString())
    .all<{ id: string; createdAt: string; updatedAt: string; expiresAt: string; ipAddress: string | null; userAgent: string | null }>();
  const current = c.get("sessionId");
  return c.json(results.map((s) => ({ ...s, current: s.id === current })));
});

profile.delete("/v1/me/sessions/:id", session, async (c) => {
  const gone = await c.env.DB.prepare('delete from "session" where id = ? and "userId" = ?').bind(c.req.param("id"), c.get("userId")).run();
  if (gone.meta.changes !== 1) return fail(404, "not_found", "No such session");
  forgetAuth();
  return c.json({});
});

profile.delete("/v1/me/sessions", session, async (c) => {
  const gone = await c.env.DB.prepare('delete from "session" where "userId" = ? and id != ?').bind(c.get("userId"), c.get("sessionId")).run();
  forgetAuth();
  return c.json({ signedOut: gone.meta.changes });
});

// --- The org's logo: owners and admins (Better Auth's organization update permission) ---

async function orgFor(c: Context<AppEnv>) {
  const orgId = c.req.param("orgId") ?? "";
  const role = await orgRole(c.env.DB, orgId, c.get("userId"));
  if (!role) return fail(404, "not_found", "No such organization");
  if (!can(role, { organization: ["update"] })) return fail(403, "forbidden", "Only an owner or admin can change the logo");
  const org = await c.env.DB.prepare('select id, logo from "organization" where id = ?').bind(orgId).first<{ id: string; logo: string | null }>();
  return org ?? fail(404, "not_found", "No such organization");
}

profile.post("/v1/orgs/:orgId/logo", session, async (c) => {
  const org = await orgFor(c);
  if (org instanceof Response) return org;
  const img = await readImage(c);
  if (img instanceof Response) return img;
  const key = await store(c.env, `o/${org.id}`, img);
  if (key instanceof Response) return key;
  const logo = imageUrl(c.env, key);
  await getAuth(c.env).api.updateOrganization({ body: { organizationId: org.id, data: { logo } }, headers: c.req.raw.headers });
  await drop(c.env, org.logo);
  return c.json({ logo });
});

profile.delete("/v1/orgs/:orgId/logo", session, async (c) => {
  const org = await orgFor(c);
  if (org instanceof Response) return org;
  await c.env.DB.prepare('update "organization" set logo = null where id = ?').bind(org.id).run();
  await drop(c.env, org.logo);
  return c.json({ logo: null });
});

// --- Serving: public (the URL is the capability, like any profile picture), cached at the edge and in browsers ---

profile.get("/v1/images/:prefix/:owner/:file", async (c) => {
  const key = `${c.req.param("prefix")}/${c.req.param("owner")}/${c.req.param("file")}`;
  if (!/^[uo]\/[\w-]{1,128}\/[\w-]{1,64}\.(png|jpeg|webp)$/.test(key) || !c.env.AVATARS) return fail(404, "not_found", "No such image");
  const cache = edgeCache();
  // Keyed by the canonical URL (the one stored on the user or org), so drop() can evict it whatever host the request came by.
  const cacheKey = new Request(imageUrl(c.env, key));
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;
  const obj = await c.env.AVATARS.get(key);
  if (!obj) return fail(404, "not_found", "No such image");
  const res = new Response(obj.body, {
    headers: {
      "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      etag: obj.httpEtag,
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "*",
    },
  });
  if (cache) c.executionCtx.waitUntil(cache.put(cacheKey, res.clone()).catch(() => {}));
  return res;
});
