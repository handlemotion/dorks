// Sealing an org's scoped Boat key at rest in D1: AES-GCM with a key derived per org (HKDF) from BETTER_AUTH_SECRET, the org
// id as additional data. No extra secret to manage. Rotating BETTER_AUTH_SECRET makes sealed keys unreadable; accounts.ts then
// revokes the old key and mints a new one, so nothing is lost.

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function keyFor(env: Env, orgId: string) {
  const base = await crypto.subtle.importKey("raw", enc.encode(env.BETTER_AUTH_SECRET), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(`dorks-cloud-credit:${orgId}`), info: enc.encode("boat-key-seal") }, base, { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function seal(env: Env, orgId: string, plain: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(orgId) }, await keyFor(env, orgId), enc.encode(plain));
  return `v1.${b64(iv)}.${b64(new Uint8Array(ct))}`;
}

/** The plain value, or null when it cannot be opened (another secret, another org, a damaged value). */
export async function unseal(env: Env, orgId: string, sealed: string): Promise<string | null> {
  const [v, iv, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !ct) return null;
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv), additionalData: enc.encode(orgId) }, await keyFor(env, orgId), unb64(ct));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}
