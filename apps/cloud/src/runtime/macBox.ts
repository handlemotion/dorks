// Local sessions (handlemotion/dorks docs/local-dorks.md): the session's box is a bridge the session starter's Dorks app runs on their
// Mac, with their own CLI logins, instead of a Boat sandbox. The Mac is driven like a sandbox provider, through its relay
// (src/runtime/local.ts macRequest) on the Mac's /api/mac-boxes routes, which admit only the Mac's own owner. The bridge reaches s2
// and this Worker itself (boxEnv's DORKS_TRANSPORT=s2), as a sandbox's does.
import { BoxNotFoundError, type BoxProvider } from "./core";
import type { RuntimeEnv } from "./env";
import { macRequest } from "./local";

/** The Mac is not reachable (Dorks closed, asleep, signed out): an operation that needs it fails with this. */
export class MacOffline extends Error {}

const OFFLINE = "Your Mac is not connected to Dorks. Open the Dorks app on it, signed in, and send the message again.";

/** A Mac box's id names the Mac and the session: `mac:<macId>:<sessionId>`. */
export const macBoxId = (macId: string, sessionId: string) => `mac:${macId}:${sessionId}`;

function parse(boxId: string) {
  const m = /^mac:([^:]+):([0-9a-f-]{36})$/.exec(boxId);
  if (!m) throw new BoxNotFoundError(`not a Mac box: ${boxId}`);
  return { macId: m[1]!, sessionId: m[2]! };
}

async function call(env: RuntimeEnv, macId: string, method: "POST" | "DELETE", path: string, body?: object) {
  const res = await macRequest(env, macId, method, path, body);
  if (res === "offline") throw new MacOffline(OFFLINE);
  if (res.ok) return res.json;
  const err = (res.json as { error?: { code?: string; message?: string } } | null)?.error;
  if (res.status === 404 || err?.code === "not_found") throw new BoxNotFoundError(err?.message);
  // A Dorks from before local sessions ran on the Worker: its relay does not let this path through.
  if (err?.code === "forbidden" && err.message === "Not available from here") throw new MacOffline("The Dorks app on your Mac is too old to run local sessions. Update Dorks.");
  throw new Error(`Mac box: ${err?.message ?? `the Mac answered ${res.status}`}`);
}

/**
 * The provider for boxes on `macId` (create) or on the Mac a box id names (the rest). Pausing or deleting a box on a Mac that is not
 * connected counts as done: its bridge stops with the app, and a deleted session's bridge is refused by this Worker. A deleted box's
 * folder then stays on the Mac.
 */
export function macBox(env: RuntimeEnv, macId?: string): BoxProvider {
  const quiet = async (op: () => Promise<unknown>) => {
    try {
      await op();
    } catch (e) {
      if (!(e instanceof MacOffline) && !(e instanceof BoxNotFoundError)) throw e;
    }
  };
  return {
    async createFromSnapshot(_snapshot, opts) {
      if (!macId) throw new MacOffline(OFFLINE);
      // Idempotent on the session id: the Mac answers the box it already has.
      await call(env, macId, "POST", "/api/mac-boxes", { id: opts.name, env: opts.env, generation: opts.generation ?? 0 });
      return { id: macBoxId(macId, opts.name) };
    },
    async resume(boxId) {
      const b = parse(boxId);
      await call(env, b.macId, "POST", `/api/mac-boxes/${b.sessionId}/resume`);
    },
    pause: (boxId) => quiet(() => call(env, parse(boxId).macId, "POST", `/api/mac-boxes/${parse(boxId).sessionId}/pause`)),
    delete: (boxId) => quiet(() => call(env, parse(boxId).macId, "DELETE", `/api/mac-boxes/${parse(boxId).sessionId}`)),
    // The bridge dials out (s2); nothing dials a Mac box.
    bridgeEndpoint: async () => {
      throw new Error("a Mac box is not dialled");
    },
    // A port on the Mac is the Mac's own localhost: what the owner opens there.
    hostPort: async (_boxId, port) => ({ url: `http://localhost:${port}/` }),
  };
}
