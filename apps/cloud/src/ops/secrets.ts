import { Hono } from "hono";
import type { AppEnv } from "../session";

// The Doppler sync verifies these encryption and signing keys before replacing Worker secrets.
export const PINNED = ["ORG_SECRETS_KEK", "S2_ENCRYPTION_KEK", "BRIDGE_SECRET_KEY", "BETTER_AUTH_SECRET"] as const;
export const FINGERPRINT_MESSAGE = "dorks-cloud secret fingerprint v1";

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function fingerprint(value: string) {
  const key = await crypto.subtle.importKey("raw", enc.encode(value), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(FINGERPRINT_MESSAGE))).slice(0, 32);
}

const secretOf = (env: AppEnv["Bindings"], name: string) => (env as unknown as Record<string, unknown>)[name];

export const opsRoutes = new Hono<AppEnv>();

opsRoutes.get("/v1/ops/secret-fingerprints", async (c) => {
  const out: Record<string, string | null> = {};
  for (const name of PINNED) {
    const v = secretOf(c.env, name);
    out[name] = typeof v === "string" && v ? await fingerprint(v) : null;
  }
  return c.json({ message: FINGERPRINT_MESSAGE, fingerprints: out }, 200, { "cache-control": "no-store" });
});
