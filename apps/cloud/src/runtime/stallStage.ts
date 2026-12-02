// How far a stalled create got, and what to tell the user (stall.ts probes; this decides). No imports: unit-tested under plain Node.

export type Probe = { sandbox: string | null; bridge: "running" | "stopped" | null; transport: string | null };
export type Stall = { stage: "no_box" | "bridge_never_connected" | "bridge_never_ready"; message: string };

/** The stage a stalled create stopped at, and what to tell the user. Pure. */
export function describeStall(s: { hasBox: boolean; bridgeConnected: boolean }, probe: Probe | null): Stall {
  if (!s.hasBox) return { stage: "no_box", message: "Dorks could not create the sandbox in time. Try again in a minute." };
  if (s.bridgeConnected) return { stage: "bridge_never_ready", message: "The sandbox started and its agent connected, but the agent did not finish starting." };
  const why =
    probe?.bridge === "stopped"
      ? " Its agent bridge is not running."
      : probe?.bridge === "running" && probe.transport && probe.transport !== "s2"
        ? " Its agent bridge started in the wrong connection mode."
        : "";
  return { stage: "bridge_never_connected", message: `The sandbox started, but its agent never connected to Dorks.${why}` };
}
