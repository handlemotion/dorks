// The vault in the UI API (src/runtime/vault.ts, docs/vault.md). Every member sees the org's shared items and their own personal
// ones, never a value:
//
//   GET    /v1/orgs/:orgId/api/vault                    {items}
//   POST   /v1/orgs/:orgId/api/vault                    {scope, kind, title, name?, url?, fields?, values}: a new item
//   PATCH  /v1/orgs/:orgId/api/vault/:itemId            {title?, url?, values?}: values given replace theirs (write-only)
//   DELETE /v1/orgs/:orgId/api/vault/:itemId
//   POST   /v1/orgs/:orgId/api/dorks/:id/vault-requests/:requestId   {allow}: Allow / Deny on an agent's vault card
import { Hono, type Context } from "hono";
import { createMiddleware } from "hono/factory";
import { session, type AppEnv } from "../session";
import { workspaceRole } from "../teams";
import { fail } from "../util";
import type { RuntimeEnv } from "./env";
import { getSession } from "./lifecycle";
import { SecretsUnavailable } from "./secrets";
import { createVaultItem, decideVault, deleteVaultItem, listVault, updateVaultItem, VaultError } from "./vault";

type VEnv = AppEnv & { Variables: { role: string } };
export const vaultApi = new Hono<VEnv>();
const renv = (c: Context<VEnv>) => c.env as RuntimeEnv;
const org = (c: Context<VEnv>) => c.req.param("orgId")!;

const member = createMiddleware<VEnv>(async (c, next) => {
  const role = await workspaceRole(c.env, org(c), c.get("userId"));
  if (!role) return fail(404, "not_found", "No such team");
  c.set("role", role);
  await next();
});

const handled = (e: unknown) => {
  if (e instanceof VaultError) return fail(e.status, e.code, e.message);
  if (e instanceof SecretsUnavailable) return fail(503, "not_configured", "The vault is not configured on this server");
  throw e;
};
const body = async (c: Context<VEnv>) => ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;

const V = "/v1/orgs/:orgId/api/vault";

// Vault responses never carry a value, but nothing about the vault belongs in a shared or browser cache either.
const noStore = createMiddleware<VEnv>(async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
});
vaultApi.use(V, noStore);
vaultApi.use(`${V}/*`, noStore);

vaultApi.get(V, session, member, async (c) => c.json({ items: await listVault(renv(c), org(c), c.get("userId"), c.get("role")) }));

vaultApi.post(V, session, member, async (c) => {
  try {
    return c.json(await createVaultItem(renv(c), org(c), c.get("userId"), c.get("role"), await body(c)));
  } catch (e) {
    return handled(e);
  }
});

vaultApi.patch(`${V}/:itemId`, session, member, async (c) => {
  try {
    return c.json(await updateVaultItem(renv(c), org(c), c.get("userId"), c.get("role"), c.req.param("itemId")!, await body(c)));
  } catch (e) {
    return handled(e);
  }
});

vaultApi.delete(`${V}/:itemId`, session, member, async (c) => {
  try {
    await deleteVaultItem(renv(c), org(c), c.get("userId"), c.get("role"), c.req.param("itemId")!);
    return c.json({});
  } catch (e) {
    return handled(e);
  }
});

// The card an agent's vault_use, vault_save or vault_delete shows: {allow: true | false}. Who may answer is decideVault's to say.
vaultApi.post("/v1/orgs/:orgId/api/dorks/:id/vault-requests/:requestId", session, member, async (c) => {
  const s = await getSession(renv(c), c.req.param("id")!);
  if (!s || s.org_id !== org(c) || s.deleting) return fail(404, "not_found", "No such session");
  const b = await body(c);
  try {
    return c.json(await decideVault(renv(c), s, c.req.param("requestId")!, b.allow, c.get("userId")));
  } catch (e) {
    return handled(e);
  }
});
