// The import API of "Move to cloud" (handlemotion/dorks docs/move-to-cloud.md, "The import API"; src/runtime/imports.ts). Better
// Auth session; owners and admins of the org only (a member gets 403, a non-member 404), on any plan. Errors are
// {code, message} at the top level (what the Mac reads), with the Worker's usual {error: {code, message}} beside them.
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { can, workspaceRole } from "../teams";
import type { RuntimeEnv } from "./env";
import { commitImport, createImport, getImport, ImportError, importStatus, MAX_IMAGE_BYTES, MAX_MANIFEST_BYTES, MAX_PART_BYTES, orgImage, putEvents, putImage, putManifest } from "./imports";
import { blobBytes, makeThumb, storedThumb, thumbWidth } from "./chatImages";

type IEnv = AppEnv;
export const importRoutes = new Hono<IEnv>();
const renv = (c: Context<IEnv>) => c.env as RuntimeEnv;

const err = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => Response.json({ code, message, ...extra, error: { code, message } }, { status });

const admin = createMiddleware<IEnv>(async (c, next) => {
  const orgId = c.req.param("orgId")!;
  const role = await workspaceRole(c.env, orgId, c.get("userId"));
  if (!role) return err(404, "not_found", "No such organization");
  if (!can(role, { server: ["manage"] })) return err(403, "forbidden", "Only owners and admins can move an organization to the cloud");
  await next();
});

/** The body as JSON, refusing one larger than `max` bytes of UTF-8 before parsing it. */
async function body(c: Context<IEnv>, max: number) {
  const text = await c.req.text();
  if (text.length > max || new TextEncoder().encode(text).length > max) throw new ImportError(413, "too_large", "The request is larger than " + max + " bytes");
  try {
    return { json: JSON.parse(text) as unknown, size: text.length };
  } catch {
    throw new ImportError(400, "invalid", "The body is not JSON");
  }
}

const handle = async (c: Context<IEnv>, fn: () => Promise<Response>) => {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ImportError) return err(e.status, e.code, e.message, e.extra);
    throw e;
  }
};

const P = "/v1/orgs/:orgId/imports";
importRoutes.post(P, session, admin, (c) =>
  handle(c, async () => Response.json(await createImport(renv(c), c.req.param("orgId")!, c.get("userId"), (await body(c, 64 * 1024)).json), { status: 201 })),
);
importRoutes.get(P + "/:id", session, admin, (c) => handle(c, async () => c.json(await importStatus(renv(c), await getImport(renv(c), c.req.param("orgId")!, c.req.param("id")!)))));
importRoutes.put(P + "/:id/manifest", session, admin, (c) =>
  handle(c, async () => {
    const row = await getImport(renv(c), c.req.param("orgId")!, c.req.param("id")!);
    const b = await body(c, MAX_MANIFEST_BYTES + 1);
    return c.json(await putManifest(renv(c), row, b.json, b.size));
  }),
);
importRoutes.put(P + "/:id/sessions/:sessionId/events", session, admin, (c) =>
  handle(c, async () => {
    const row = await getImport(renv(c), c.req.param("orgId")!, c.req.param("id")!);
    // A part is at most maxPartBytes of UTF-8 JSON, the limit the import announced (docs/move-to-cloud.md).
    return c.json(await putEvents(renv(c), row, c.req.param("sessionId")!, (await body(c, MAX_PART_BYTES)).json));
  }),
);
importRoutes.post(P + "/:id/commit", session, admin, (c) =>
  handle(c, async () => c.json(await commitImport(renv(c), await getImport(renv(c), c.req.param("orgId")!, c.req.param("id")!), c.get("userId")))),
);

importRoutes.put(P + "/:id/images/:imageId", session, admin, (c) =>
  handle(c, async () => {
    const row = await getImport(renv(c), c.req.param("orgId")!, c.req.param("id")!);
    return c.json(await putImage(renv(c), row, c.req.param("imageId")!, (await body(c, Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4096)).json));
  }),
);

/**
 * A chat image of a Worker-run org, for its members (what dorks-image:<id> in a transcript resolves to). `?w=` asks for a smaller copy
 * (src/runtime/chatImages.ts THUMB_WIDTHS), for the Artifacts grid and thumbnails.
 */
importRoutes.get("/v1/orgs/:orgId/api/images/:imageId", session, async (c) => {
  const orgId = c.req.param("orgId")!;
  const imageId = c.req.param("imageId")!;
  if (!(await workspaceRole(c.env, orgId, c.get("userId")))) return err(404, "not_found", "No such image");
  const serve = (img: { mime: string; bytes: Uint8Array }) =>
    new Response(img.bytes, { headers: { "content-type": img.mime, "cache-control": "private, max-age=31536000, immutable", "x-content-type-options": "nosniff" } });
  const width = thumbWidth(c.req.query("w"));
  // A stored copy needs only that read; the original's row is read when it is served or a copy is made from it.
  const stored = width ? await storedThumb(renv(c), orgId, imageId, width) : null;
  if (stored && stored !== "original") return serve(stored);
  const img = await orgImage(renv(c), orgId, imageId);
  if (!img) return err(404, "not_found", "No such image");
  const original = { mime: img.mime, bytes: blobBytes(img.data as ArrayBuffer | number[]) };
  return serve(width && !stored ? await makeThumb(renv(c), orgId, imageId, width, original) : original);
});
