// The base snapshot a Dorks Teams org's sessions, build runs and sign-in sandboxes start from (docs/org-runtime.md, "The base
// snapshot"). Nobody on a team has to know what one is: once the team's Boat is connected, it is Dorks' own, published to every Boat
// account through a share code (BOAT_BASE_SHARE, a var that scripts/cloud-snapshot.mjs writes). A team's key creates sandboxes
// `from` the code in its own account and on its own bill, so the team's account holds no base snapshot at all, and there is nothing
// to build, wait for or retry. A snapshot pasted as the org secret BOAT_SNAPSHOT (a name or another bsh_ code) overrides it.
import type { RuntimeEnv } from "./env";
import { getSecret, SecretsUnavailable } from "./secrets";
import { baseOf, type TeamBase } from "./baseSnapshotId";

export { baseOf, dorksBaseLabel, sameBase, type TeamBase } from "./baseSnapshotId";

/** What a session that cannot start says when this server publishes no base snapshot (a deployment without BOAT_BASE_SHARE). */
export const NO_BASE = "Sandboxes are not available on this server yet: Dorks has not published its base snapshot here.";

/** The org's base snapshot: its own override, else Dorks' published one; null when this server publishes none. */
export async function teamBase(env: RuntimeEnv, orgId: string, opts: { tolerant?: boolean } = {}): Promise<TeamBase | null> {
  const own = await getSecret(env, orgId, "BOAT_SNAPSHOT").catch((e) => (opts.tolerant || e instanceof SecretsUnavailable ? undefined : Promise.reject(e)));
  return baseOf(env, own);
}
