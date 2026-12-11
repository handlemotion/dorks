// An org's secrets for its sessions (docs/org-runtime.md, "Secrets"), in D1 as core/crypto.ts envelopes. Each org's key is
// HKDF(ORG_SECRETS_KEK, org id), and the org and the name are additional data, so a value cannot be moved to another org or
// name, and a D1 dump alone decrypts nothing. Values are only ever decrypted for a box job or a bridge's configure.
import { decrypt, encrypt, keyringFromKey, type Keyring } from "./core";
import type { RuntimeEnv } from "./env";

/** Names an org may set: environment variable shape, plus the ones the runtime itself reads (below). */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
export const MAX_SECRET_BYTES = 16 * 1024;
/**
 * Read by the runtime itself: the agents' sign-ins (Claude, Antigravity, Codex), a Teams org's Boat sign-in (src/runtime/boatAuth.ts) or
 * key, organization and base snapshot, and the workspace's Namespace token and region (Mac workers) and Run Cloud key (simulators).
 */
export const RUNTIME_SECRETS = [
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTIGRAVITY_OAUTH_TOKEN",
  "CODEX_AUTH_JSON",
  "DEVIN_CREDENTIALS_TOML",
  "BOAT_API_KEY",
  "BOAT_OAUTH",
  "BOAT_ORG",
  "BOAT_SNAPSHOT",
  "NAMESPACE_TOKEN",
  "NAMESPACE_REGION",
  "RUNCLOUD_API_KEY",
] as const;

export class SecretsUnavailable extends Error {}

/** Each org's derived key, for the KEK it came from (compared whole: a new KEK never reuses an old org key). */
const rings = new Map<string, { kek: string; ring: Promise<Keyring> }>();
function ringFor(env: RuntimeEnv, orgId: string): Promise<Keyring> {
  const kek = env.ORG_SECRETS_KEK;
  if (!kek) return Promise.reject(new SecretsUnavailable("ORG_SECRETS_KEK is not set"));
  const cached = rings.get(orgId);
  let ring = cached?.kek === kek ? cached.ring : undefined;
  if (!ring) {
    ring = (async () => {
      const base = await crypto.subtle.importKey(
        "raw",
        Uint8Array.from(atob(kek), (c) => c.charCodeAt(0)),
        "HKDF",
        false,
        ["deriveBits"],
      );
      const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("dorks-org-secrets-v1"), info: new TextEncoder().encode(orgId) }, base, 256);
      return keyringFromKey(btoa(String.fromCharCode(...new Uint8Array(bits))));
    })();
    rings.set(orgId, { kek, ring });
    // A failure (a malformed KEK) is not kept: the next call tries again, e.g. after the secret is fixed.
    ring.catch(() => {
      if (rings.get(orgId)?.ring === ring) rings.delete(orgId);
    });
  }
  return ring;
}

const aad = (orgId: string, name: string) => `org-secret|${orgId}|${name}`;

/** Seals another runtime value under the org's key (secure inputs): `purpose` is its additional data, which opening must repeat. */
export async function sealForOrg(env: RuntimeEnv, orgId: string, value: string, purpose: string) {
  return (await encrypt(await ringFor(env, orgId), value, purpose)).value;
}
export async function openForOrg(env: RuntimeEnv, orgId: string, sealed: string, purpose: string) {
  return decrypt(await ringFor(env, orgId), sealed, purpose);
}
/** Seals any org value under the org's key, bound to `purpose` (e.g. `mcp-server|<name>`): for rows other than org_secrets. */
export async function sealOrg(env: RuntimeEnv, orgId: string, purpose: string, plain: string) {
  return (await encrypt(await ringFor(env, orgId), plain, `org|${orgId}|${purpose}`)).value;
}
export async function openOrg(env: RuntimeEnv, orgId: string, purpose: string, sealed: string) {
  return decrypt(await ringFor(env, orgId), sealed, `org|${orgId}|${purpose}`);
}

export async function setSecret(env: RuntimeEnv, orgId: string, name: string, value: string, by: string | null) {
  const { value: enc } = await encrypt(await ringFor(env, orgId), value, aad(orgId, name));
  await env.DB.prepare(
    "insert into org_secrets (org_id, name, value_enc, updated_by, updated_at) values (?, ?, ?, ?, ?) on conflict (org_id, name) do update set value_enc = excluded.value_enc, updated_by = excluded.updated_by, updated_at = excluded.updated_at",
  )
    .bind(orgId, name, enc, by, Date.now())
    .run();
}

export async function deleteSecret(env: RuntimeEnv, orgId: string, name: string) {
  const { meta } = await env.DB.prepare("delete from org_secrets where org_id = ? and name = ?").bind(orgId, name).run();
  return meta.changes > 0;
}

/** Names and when they changed; never values. */
export async function secretNames(env: RuntimeEnv, orgId: string) {
  const { results } = await env.DB.prepare("select name, updated_at from org_secrets where org_id = ? order by name").bind(orgId).all<{ name: string; updated_at: number }>();
  return results.map((r) => ({ name: r.name, updatedAt: r.updated_at }));
}

export async function getSecret(env: RuntimeEnv, orgId: string, name: string): Promise<string | undefined> {
  const row = await env.DB.prepare("select value_enc from org_secrets where org_id = ? and name = ?").bind(orgId, name).first<{ value_enc: string }>();
  return row ? decrypt(await ringFor(env, orgId), row.value_enc, aad(orgId, name)) : undefined;
}

/** A secret with its sealed row, for a compare-and-set (replaceSecret). */
export async function getSecretRow(env: RuntimeEnv, orgId: string, name: string): Promise<{ value: string; enc: string } | undefined> {
  const row = await env.DB.prepare("select value_enc from org_secrets where org_id = ? and name = ?").bind(orgId, name).first<{ value_enc: string }>();
  return row ? { value: await decrypt(await ringFor(env, orgId), row.value_enc, aad(orgId, name)), enc: row.value_enc } : undefined;
}

/** Replaces a secret only while its sealed row is still `prevEnc`; false when another writer changed it first. */
export async function replaceSecret(env: RuntimeEnv, orgId: string, name: string, value: string, prevEnc: string): Promise<boolean> {
  const { value: enc } = await encrypt(await ringFor(env, orgId), value, aad(orgId, name));
  const { meta } = await env.DB.prepare("update org_secrets set value_enc = ?, updated_at = ? where org_id = ? and name = ? and value_enc = ?").bind(enc, Date.now(), orgId, name, prevEnc).run();
  return meta.changes > 0;
}
