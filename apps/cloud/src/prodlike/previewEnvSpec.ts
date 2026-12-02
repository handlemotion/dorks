import { z } from "zod";

// A build's Verification: how a session
// tests this machine's app like production. Data: the variable the app reads its Postgres URL from (each box gets a branch of scrubbed
// production under it), the ORM and the migrate command. Run: which build service `verification_run` starts for the PR's base and head, its
// ready path, the seed and the load. The bridge validates the shape from configure. Not part of the image (no spec hash): nothing in it runs at build time.

export const TWIN_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
const VAR_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
const SERVICE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
const command = z.string().trim().min(1).max(2000);
const urlPath = z
  .string()
  .trim()
  .max(500)
  .regex(/^\/[^\s]*$/, "a path starts with / and has no spaces, e.g. /api/items?page=2");
/** A URL with a password in it: never in a build (production's read URL goes through the platform-custody form, setup.ts). */
const CREDENTIAL_URL = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i;
const NO_CREDENTIAL = "Never put a connection string with a password here: the owner gives production's read URL in a secure form after approving.";
const safe = <T extends z.ZodString>(s: T) => s.refine((v) => !CREDENTIAL_URL.test(v), NO_CREDENTIAL);

export const previewEnvRequest = z.strictObject({
  path: urlPath,
  method: z.enum(TWIN_METHODS).optional(),
  route: z.string().trim().min(1).max(200).optional(),
  weight: z.number().min(0.1).max(100).optional(),
});

export const buildPreviewEnv = z.strictObject({
  envVar: z.string().regex(VAR_NAME, "envVar is the variable the app reads its database URL from, e.g. DATABASE_URL").optional(),
  orm: z.string().trim().min(1).max(40).optional(),
  migrations: safe(command).optional(),
  evidence: safe(z.string().trim().max(500)).optional(),
  service: z.string().regex(SERVICE_NAME, "service is the name of one of the build's services, e.g. web").optional(),
  ready: urlPath.optional(),
  seed: safe(command).optional(),
  load: z.array(previewEnvRequest).max(50).optional(),
  rounds: z.number().int().min(1).max(10).optional(),
  requests: z.number().int().min(10).max(5000).optional(),
  concurrency: z.number().int().min(1).max(32).optional(),
});
export type BuildPreviewEnv = z.infer<typeof buildPreviewEnv>;

export class PreviewEnvSpecError extends Error {}

/** A Verification from a request (the owner's PATCH, an agent's machine_draft), checked; null clears it. Empty strings are left out. */
export function parseBuildPreviewEnv(raw: unknown, services?: readonly { name: string; port?: number }[]): BuildPreviewEnv | null {
  if (raw === null) return null;
  const clean = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== "" && v !== null && v !== undefined)) : raw;
  const p = buildPreviewEnv.safeParse(clean);
  if (!p.success) {
    const i = p.error.issues[0];
    throw new PreviewEnvSpecError(`previewEnv${i?.path.length ? `.${i.path.join(".")}` : ""}: ${i?.message ?? "invalid"}`);
  }
  const t = p.data;
  if (t.service && services) {
    const s = services.find((x) => x.name === t.service);
    if (!s) throw new PreviewEnvSpecError(`previewEnv.service: the build has no service "${t.service}"${services.length ? ` (it has ${services.map((x) => x.name).join(", ")})` : ""}`);
    if (!s.port) throw new PreviewEnvSpecError(`previewEnv.service: "${t.service}" has no port, so nothing can send it requests`);
  }
  return Object.keys(t).length ? t : null;
}
