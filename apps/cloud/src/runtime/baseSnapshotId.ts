// The base snapshot's identity, without I/O (src/runtime/baseSnapshot.ts reads the team's override): what Boat's `from` gets, what the
// app shows, and what builds record as image_base. Kept apart so test/runtime/base-snapshot.test.ts can import it.
import type { RuntimeEnv } from "./env";

export type TeamBase = {
  /** What Boat's `from` gets: the team's own snapshot, or Dorks' share code. */
  from: string;
  /** What the app shows (settings' baseSnapshotId, GET /api/snapshot): the team's own name, or the name of Dorks' snapshot, never the code. */
  label: string;
  /**
   * The snapshot's stable identity, for builds' image_base and staleness: the team's own snapshot, or the name of Dorks' snapshot
   * (CLOUD_BOAT_SNAPSHOT). Never the share code: sharing the same snapshot again makes a new code, and must not make every image stale.
   */
  id: string;
  /** Dorks' (true) or the team's own (false). */
  managed: boolean;
};

/** The name the app shows for Dorks' snapshot. */
export const dorksBaseLabel = (env: Pick<RuntimeEnv, "CLOUD_BOAT_SNAPSHOT">) => env.CLOUD_BOAT_SNAPSHOT || "dorks-base";

/** teamBase from the team's own snapshot (the BOAT_SNAPSHOT secret, if any) and this server's vars. */
export function baseOf(env: Pick<RuntimeEnv, "BOAT_BASE_SHARE" | "CLOUD_BOAT_SNAPSHOT">, own: string | undefined): TeamBase | null {
  if (own) return { from: own, label: own, id: own, managed: false };
  const share = env.BOAT_BASE_SHARE?.trim();
  if (!share) return null;
  const name = dorksBaseLabel(env);
  return { from: share, label: name, id: name, managed: true };
}

/**
 * Whether a build image was layered on the base snapshot the org has now. `recorded` is the image's image_base: the snapshot's id, or
 * (an image saved while ids were the share code) the code itself, which still counts while it is the current one.
 */
export const sameBase = (recorded: string | null, base: { snapshot: string; from?: string }) => recorded === base.snapshot || (!!base.from && recorded === base.from);
