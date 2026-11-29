// Thin seam over sandbox providers. The Dork lifecycle depends only on this, so provider API details
// stay in their own files (boat.ts here; the simulator in apps/server).
export interface BoxProvider {
  /** Must be idempotent on `name`: a retry after a crash returns the box it already made instead of leaking a second. */
  createFromSnapshot(snapshotId: string, opts: { name: string; initCommand: string; env: Record<string, string>; generation?: number; machineType?: string }): Promise<{ id: string }>;
  /** Idempotent: resuming a running box is not an error. Throws BoxNotFoundError if the box no longer exists. */
  resume(boxId: string): Promise<void>;
  /** Idempotent: pausing a paused box is not an error. */
  pause(boxId: string): Promise<void>;
  /** Idempotent: deleting a missing box is not an error. */
  delete(boxId: string): Promise<void>;
  /**
   * A fresh, short-lived URL of the box's live desktop, for an iframe. The URL is a
   * bearer credential: never store or log it. Absent when the provider has no desktop.
   */
  desktopUrl?(boxId: string, opts: DesktopOptions): Promise<string>;
  /**
   * Exposes a port of the box at an https URL the owner's running previews (in Artifacts) can frame (docs/boat.md, "Hosted ports"). Idempotent: asking
   * again for a hosted port answers the same URL. The URL is public (no token), so it may be stored. Absent when the provider
   * cannot host ports.
   */
  hostPort?(boxId: string, port: number, opts: HostPortOptions): Promise<{ url: string }>;
  /**
   * Where the server dials this box's bridge (docs/architecture.md, "Bridge protocol"): a `wss://` (or, for the local simulator,
   * `ws://`) URL and the headers the provider needs to let the socket through. Boat hosts the bridge port behind its per-port
   * token, sent as a cookie. A bearer credential: never store or log it. Idempotent; the box must be running.
   */
  bridgeEndpoint(boxId: string): Promise<BridgeEndpoint>;
  /**
   * The dork was archived while its box is paused: let go of what the box keeps for it that can be made again (the local provider
   * removes the dork's git worktree; its next resume adds it back). Idempotent. Absent when the provider keeps nothing to release.
   */
  retire?(boxId: string): Promise<void>;
  /**
   * Read-only, for debugging (docs/debugging.md): what the provider knows about the box from outside it. Its state and health, its
   * processes (a stopped box: the last sample kept) and the commands and processes it recorded. Each part is fetched on its own;
   * one the provider refuses is null with its reason in `errors`. Absent when the provider has nothing to tell.
   */
  inspect?(boxId: string): Promise<BoxInspection>;
  /** The recorded output of one command or process of `inspect`'s history, from `offset`; at most 1 MiB per read. */
  commandLog?(boxId: string, commandId: string, o: { stream: "stdout" | "stderr"; offset: number }): Promise<CommandLogPage>;
}

export interface BoxInspection {
  sandbox: Record<string, unknown> | null;
  processes: { live: boolean; sampledAt: string | null; total: number; list: Record<string, unknown>[] } | null;
  history: Record<string, unknown>[] | null;
  errors: string[];
}

export type CommandLogPage = { data: string; nextOffset: number; size: number; done: boolean };

/** The port the bridge listens on inside a box (its `BRIDGE_PORT`). The local simulator gives each box its own instead. */
export const BRIDGE_PORT = 4748;

export type BridgeEndpoint = { url: string; headers: Record<string, string> };

export type DesktopOptions = { theme: "light" | "dark" };

/** `localhost`: the app listens only on 127.0.0.1 / ::1, so the provider relays the port (an app on 0.0.0.0 must not ask for it). */
export type HostPortOptions = { title?: string; localhost?: boolean };

/** The box no longer exists at the provider (404 / "not found"). Callers use it to drop a stale box id and recreate. */
export class BoxNotFoundError extends Error {
  constructor(message = "box not found") {
    super(message);
    this.name = "BoxNotFoundError";
  }
}

/** Tolerates errors from mocked/foreign providers: matches the class, or an unambiguous "not found" / "no such box" message. */
export function isBoxNotFound(e: unknown): boolean {
  return e instanceof BoxNotFoundError || (e instanceof Error && (e.name === "BoxNotFoundError" || /\b(not found|no such box)\b/i.test(e.message)));
}

/** Used until the selected provider is configured: every call fails with a clear, non-secret message. */
export function unconfiguredBox(message: string): BoxProvider {
  const fail = async () => {
    throw new Error(message);
  };
  return { createFromSnapshot: fail, resume: fail, pause: fail, delete: fail, bridgeEndpoint: fail };
}
