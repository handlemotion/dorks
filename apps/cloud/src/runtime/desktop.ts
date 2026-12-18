// The Computer tab's live view of a cloud worker's computer (docs/computer-use.md): Boat's desktop stream (core's desktopUrl) on the
// Boat account that made the box. The URL is a bearer credential to a live, interactive desktop: minted per view, never stored or
// logged. Asking never wakes the worker: a sleeping one answers `sleeping`, and the tab says so.
import type { DesktopOptions } from "@dorks/core/box";
import { isBoxNotFound, type BoxProvider } from "./core";
import type { RuntimeEnv } from "./env";
import type { Provider } from "./jobs";
import type { SessionRow } from "./lifecycle";

export type DesktopRow = Pick<SessionRow, "id" | "org_id" | "state" | "archived" | "box_id"> & {
  provider?: string;
  box_provider?: Provider | null;
  location?: string;
};

export class DesktopError extends Error {
  constructor(
    readonly status: 409 | 502 | 503,
    readonly code: "archived" | "sleeping" | "not_configured" | "timeout" | "failed",
    message: string,
  ) {
    super(message);
  }
}

const ASLEEP = "The computer is asleep. It wakes with your next message.";

/** A fresh stream URL of the worker's desktop. `boxFor`: the provider that made the box (tests pass their own). */
export async function desktopUrl(
  env: RuntimeEnv,
  row: DesktopRow,
  opts: DesktopOptions,
  // jobs.ts loads lazily: it brings in the Worker runtime, which the unit tests run without.
  boxFor: (made: Provider | undefined) => Promise<BoxProvider> = async (made) => (await import("./jobs")).boatForExisting(env, row.org_id, made),
): Promise<string> {
  if (row.archived) throw new DesktopError(409, "archived", "This worker is archived.");
  // A pi dork thinks in the Worker (brain.ts) and a coordinator dork runs in a headless Cloudflare Container: their computer is a worker's.
  if (row.provider === "pi" || row.box_provider === "container" || row.box_id?.startsWith("cf:"))
    throw new DesktopError(409, "not_configured", "A dork has no computer of its own: the workers it starts each have one.");
  // A Mac worker's box (ns:) is a Namespace VM: its screen is a VNC view (src/runtime/vnc.ts). A local one (mac:) is the owner's own.
  if (row.location === "local" || row.box_id?.startsWith("mac:")) throw new DesktopError(409, "not_configured", "A local worker has no computer of its own: it works on this one.");
  if (!row.box_id || (row.state !== "working" && row.state !== "idle")) throw new DesktopError(409, "sleeping", ASLEEP);
  const box = await boxFor(row.box_provider ?? undefined);
  if (!box.desktopUrl) throw new DesktopError(409, "not_configured", "This sandbox provider has no desktop.");
  try {
    return await box.desktopUrl(row.box_id, opts);
  } catch (e) {
    if (isBoxNotFound(e)) throw new DesktopError(409, "sleeping", ASLEEP);
    if ((e as { code?: string }).code === "provisioning") throw new DesktopError(503, "timeout", "The screen is still starting. Try again in a moment.");
    // Never the URL or Boat's answer: only that it failed.
    console.error("desktop: stream url failed", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    throw new DesktopError(502, "failed", "Couldn't open the computer.");
  }
}
