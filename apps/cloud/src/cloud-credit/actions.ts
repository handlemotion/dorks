// No imports: scripts/cloud-snapshot.mjs bundles this for Node.

/** What the Worker's session code may do with the cloud credit key: run sessions' sandboxes, nothing account-wide. */
export const CREDIT_KEY_ACTIONS = [
  "sandbox.create",
  "sandbox.read",
  "sandbox.stop",
  "sandbox.resume",
  "sandbox.delete",
  "exec",
  "file.write",
  "ssh",
  "desktop",
  "host",
  "snapshot.read",
  "snapshot.write",
  "environment.read",
];

/**
 * How long an org's key lasts (accounts.ts replaces it before then). Not "never": Boat refuses (403 api_key_action_forbidden) a
 * key that would outlive the admin key creating it, and Dorks' admin key expires.
 */
export const CREDIT_KEY_TTL = "24h";

/**
 * The locked Boat environment the base snapshot (CLOUD_BOAT_SNAPSHOT) is built in. Boat lets a scoped key create from a saved
 * snapshot only with access to the snapshot's source, and an org's own environment does not give access to snapshots from other
 * environments (docs.boat.dev/api-keys/scopes, "Snapshots and environments"). So every org's key lists this environment next to
 * its own. It holds no sandbox except the build sandbox while scripts/cloud-snapshot.mjs runs; the runtime creates every box in
 * the org's environment (src/runtime/boatEnv.ts).
 */
export const CLOUD_BASE_ENVIRONMENT = "dorks-cloud-base";
