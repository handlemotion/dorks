// Where a worker runs (docs/local-dorks.md, docs/mac-workers.md), stored per worker and fixed for its life; the box provider is picked
// from it:
//   cloud  Linux: its own Boat sandbox (the default). Shown as "Ubuntu"; "linux" is accepted as its name on input.
//   mac    Mac: a macOS VM on Namespace with Xcode and its simulators, made when the worker wakes and destroyed when it sleeps.
//   local  The owner's own computer, with the agent CLIs installed there, in a git worktree under the server's data directory.

export const DORK_LOCATIONS = ["cloud", "mac", "local"] as const;
export type DorkLocation = (typeof DORK_LOCATIONS)[number];

export const isDorkLocation = (v: unknown): v is DorkLocation => typeof v === "string" && (DORK_LOCATIONS as readonly string[]).includes(v);

/** A location as a client or an agent names it: "linux" is the cloud sandbox. Undefined for anything else. */
export const parseDorkLocation = (v: unknown): DorkLocation | undefined => (v === "linux" ? "cloud" : isDorkLocation(v) ? v : undefined);

/** What the app calls each location. */
export const LOCATION_NAMES: Record<DorkLocation, string> = { cloud: "Ubuntu", mac: "Mac", local: "Local" };

/**
 * Whether this server can run local dorks for the asking client (`GET /api/settings` `local`): only the owner on this computer, never a
 * relayed client (the phone, a teammate), and only on a server that runs on the owner's computer. `reason` says why not, in plain words.
 */
export interface LocalAvailability {
  available: boolean;
  reason?: string;
}
