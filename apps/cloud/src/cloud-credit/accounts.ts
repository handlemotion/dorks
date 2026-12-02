import { entitlementsFor } from "../entitlements";
import { Boat, isNotFound } from "./boat";
import { meter } from "./meter";
import { seal, unseal } from "./seal";

// A cloud credit account: what an org on the cloud plan has on Dorks' Boat account. That is one Boat environment, with every
// pass-through switched off, and one API key scoped to that environment. The org's sandboxes (one per session, created by the
// Worker's session code) live there, so a bug in one org's code path cannot reach another org's sandboxes, or ours. The key is
// sealed in D1 (seal.ts); nothing else about the org is sent to Boat.

export type CreditAccount = {
  org_id: string;
  boat_env_id: string;
  boat_env_name: string;
  boat_key_id: string | null;
  boat_key_sealed: string | null;
  carry_seconds: number;
  meter_lock: number | null;
  created_at: number;
  updated_at: number;
};

export { CLOUD_BASE_ENVIRONMENT, CREDIT_KEY_ACTIONS, CREDIT_KEY_TTL } from "./actions";
import { CLOUD_BASE_ENVIRONMENT, CREDIT_KEY_ACTIONS, CREDIT_KEY_TTL } from "./actions";

// An org's key lasts CREDIT_KEY_TTL and is replaced once less than two hours are left: a job that just read the old one still
// has time to use it.
const KEY_TTL_MS = 24 * 3600_000;
const RENEW_BEFORE_MS = 2 * 3600_000;

/**
 * Puts sandboxes on the org's metering ledger. The runtime calls it as soon as Boat creates a cloud box, so metering, the
 * concurrency check and closeAccount see it even when the key that made it has been replaced since (they list the ledger plus the
 * current key's sandboxes).
 */
export async function recordCloudSandboxes(env: Env, orgId: string, ids: string[]) {
  if (!ids.length) return;
  await env.DB.batch(
    ids.map((id) => env.DB.prepare("insert into cloud_sandboxes (sandbox_id, org_id, first_seen_at) values (?, ?, ?) on conflict (sandbox_id) do nothing").bind(id, orgId, Date.now())),
  );
}

/** The sealed value: the secret and when Boat expires it. A bare secret (sealed before keys expired) never expires. */
type StoredKey = { secret: string; expiresAt: number; base?: true };
const readKey = (plain: string): StoredKey => {
  if (!plain.startsWith("{")) return { secret: plain, expiresAt: Infinity };
  const k = JSON.parse(plain) as StoredKey;
  return { secret: k.secret, expiresAt: k.expiresAt, base: k.base };
};

export class CreditError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const short = (orgId: string) =>
  orgId
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 12)
    .toLowerCase();
export const environmentName = (orgId: string) => `dorks-org-${short(orgId)}`;

export const accountFor = (env: Env, orgId: string) => env.DB.prepare("select * from cloud_credit_accounts where org_id = ?").bind(orgId).first<CreditAccount>();

/**
 * Whether the org's plan provides sandboxes on Dorks' Boat account. billing's `cloudCredit` flag, which is the cloud plan's
 * (Dorks Teams orgs bring their own Boat key).
 */
export async function hasCloudCredit(env: Env, orgId: string) {
  return (await entitlementsFor(env, orgId)).cloudCredit;
}

/**
 * The org's Boat credentials on Dorks' account, for the Worker's session code: the scoped key and the environment to create sandboxes
 * in. Creates the environment and key on first use; mints a new key when the sealed one cannot be opened or expires soon.
 */
export async function creditCredentials(env: Env, orgId: string): Promise<{ apiKey: string; environment: string }> {
  if (!env.BOAT_API_KEY) throw new CreditError(412, "not_configured", "Cloud sandboxes are not configured on this relay");
  if (!(await hasCloudCredit(env, orgId))) throw new CreditError(403, "no_plan", "Sandboxes on Dorks' Boat account come with Dorks Cloud");
  const boat = new Boat(env);
  let account = await accountFor(env, orgId);
  if (!account) {
    const name = environmentName(orgId);
    const environment = await boat.ensureEnvironment(name);
    const t = Date.now();
    await env.DB.prepare(
      `insert into cloud_credit_accounts (org_id, boat_env_id, boat_env_name, created_at, updated_at) values (?, ?, ?, ?, ?)
       on conflict (org_id) do nothing`,
    )
      .bind(orgId, environment.id, name, t, t)
      .run();
    account = (await accountFor(env, orgId))!;
  }
  const plain = account.boat_key_sealed ? await unseal(env, orgId, account.boat_key_sealed) : null;
  const stored = plain ? readKey(plain) : null;
  // A key without the base environment cannot create from the base snapshot (Boat answers 404): replace it like an expiring one.
  if (stored?.base && stored.expiresAt - Date.now() > RENEW_BEFORE_MS) return { apiKey: stored.secret, environment: account.boat_env_name };
  if (account.boat_key_id) {
    if (stored) {
      // Expiring: metering finds an org's sandboxes through its current key, so record the old key's first. It expires by itself.
      const created = await boat.keySandboxes(account.boat_key_id).catch((e) => {
        if (isNotFound(e)) return [] as string[];
        throw e;
      });
      await recordCloudSandboxes(env, orgId, created);
    } else {
      // One we cannot open: revoke it (it may still work for whoever has it).
      await boat.revokeKey(account.boat_key_id);
    }
  }
  const base = await boat.ensureEnvironment(CLOUD_BASE_ENVIRONMENT);
  const key = await boat.createScopedKey(account.boat_env_name, [account.boat_env_id, base.id], CREDIT_KEY_ACTIONS, CREDIT_KEY_TTL);
  const value: StoredKey = { secret: key.secret, expiresAt: key.expiresAt ?? Date.now() + KEY_TTL_MS, base: true };
  await env.DB.prepare("update cloud_credit_accounts set boat_key_id = ?, boat_key_sealed = ?, updated_at = ? where org_id = ?")
    .bind(key.id, await seal(env, orgId, JSON.stringify(value)), Date.now(), orgId)
    .run();
  return { apiKey: key.secret, environment: account.boat_env_name };
}

/**
 * The org left the cloud plan (or was deleted): meter what is left, stop (or delete) its sandboxes on our account and revoke
 * its key. `deleteAll` also deletes the sandboxes and the environment, and forgets the account.
 */
export async function closeAccount(env: Env, account: CreditAccount, { deleteAll = false } = {}) {
  const boat = new Boat(env);
  await meter(env, account);
  const created = account.boat_key_id ? await boat.keySandboxes(account.boat_key_id).catch(() => [] as string[]) : [];
  const { results } = await env.DB.prepare("select sandbox_id from cloud_sandboxes where org_id = ? and gone_at is null").bind(account.org_id).all<{ sandbox_id: string }>();
  for (const id of new Set([...created, ...results.map((r) => r.sandbox_id)])) {
    if (deleteAll) await boat.deleteSandbox(id);
    else await boat.stopSandbox(id).catch(() => {});
  }
  await meter(env, account);
  if (account.boat_key_id) await boat.revokeKey(account.boat_key_id);
  if (deleteAll) {
    await boat.deleteEnvironment(account.boat_env_id);
    await env.DB.batch([
      env.DB.prepare("update cloud_sandboxes set gone_at = coalesce(gone_at, ?) where org_id = ?").bind(Date.now(), account.org_id),
      env.DB.prepare("delete from cloud_credit_accounts where org_id = ?").bind(account.org_id),
    ]);
  } else {
    await env.DB.prepare("update cloud_credit_accounts set boat_key_id = null, boat_key_sealed = null, updated_at = ? where org_id = ?").bind(Date.now(), account.org_id).run();
  }
}
