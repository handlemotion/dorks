// Why a session never left `creating`, said when its watchdog fires (timers.ts) instead of a bare "did not come up in time".
// Privacy: the probe asks the box only whether the bridge process runs and which transport it started with (one short word), and
// asks Boat for the sandbox's state. No environment values beyond that word, no files, no output of the agent, no secrets: the
// log line carries ids (truncated), the stage and those facts, nothing a user wrote.
import { Effect } from "effect";
import { makeBoatCall } from "@dorks/core/boatHttp";
import { boatOptionsFor, type Provider } from "./jobs";
import type { RuntimeEnv } from "./env";
import type { SessionRow } from "./lifecycle";
import { isNerdBoxId, parseNerdBoxId, probeNerdContainer } from "./nerdContainerRef";
import { describeStall, type Probe, type Stall } from "./stallStage";

export type { Probe, Stall };

/** One word from the probe's output, or null: anything else the box printed is dropped, never logged. */
const word = (out: string, key: string, allowed: RegExp) => {
  const v = out.match(new RegExp(`^${key}=(\\S+)$`, "m"))?.[1] ?? null;
  return v && allowed.test(v) ? v : null;
};

// '[d]orks-bridge' matches the bridge but not this command's own shell.
const PROBE =
  "p=$(pgrep -of '[d]orks-bridge' || true); if [ -z \"$p\" ]; then echo bridge=stopped; else echo bridge=running; " +
  "t=$(tr '\\0' '\\n' < /proc/$p/environ 2>/dev/null | sed -n 's/^DORKS_TRANSPORT=//p' | head -1); echo transport=${t:-unset}; fi";

/** Asks Boat (or the Cloudflare Container DO) about the box. Null when it cannot be asked. */
export async function probeBox(env: RuntimeEnv, orgId: string, boxId: string, made?: Provider): Promise<Probe | null> {
  if (made === "mac" || made === "namespace") return null; // a local session's box is on its starter's Mac; a Mac worker on Namespace
  if (made === "container" || isNerdBoxId(boxId)) return probeNerdContainer(env, parseNerdBoxId(boxId));
  try {
    const call = makeBoatCall(await boatOptionsFor(env, orgId, made));
    const run = <A>(e: Effect.Effect<A, unknown>) => Effect.runPromise(e as Effect.Effect<A, never>);
    const id = encodeURIComponent(boxId);
    const sb = (await run(call("stall sandbox", "GET", `/sandboxes/${id}`, { timeoutMs: 10_000 }))) as { sandbox?: { state?: unknown } };
    const sandbox = typeof sb?.sandbox?.state === "string" && /^[a-z_]{1,24}$/.test(sb.sandbox.state) ? sb.sandbox.state : null;
    // Boat calls an up sandbox with nothing running in the foreground "idle"; only an up one can be asked about its processes.
    if (sandbox !== "running" && sandbox !== "idle") return { sandbox, bridge: null, transport: null };
    const r = (await run(call("stall probe", "POST", `/sandboxes/${id}/commands`, { body: { command: PROBE, timeoutSeconds: 10 }, timeoutMs: 20_000 }))) as { stdout?: unknown };
    const out = typeof r?.stdout === "string" ? r.stdout : "";
    return { sandbox, bridge: word(out, "bridge", /^(running|stopped)$/) as Probe["bridge"], transport: word(out, "transport", /^[a-z0-9]{1,8}$/) };
  } catch {
    return null;
  }
}

/** Diagnoses a session whose create stalled, logs one structured error line (Workers Logs: filter on `stall`) and returns it. */
export async function diagnoseStall(env: RuntimeEnv, s: SessionRow & { box_provider?: Provider | null }): Promise<Stall> {
  const probe = s.box_id && !s.bridge_connected_at ? await probeBox(env, s.org_id, s.box_id, s.box_provider ?? undefined) : null;
  const stall = describeStall({ hasBox: !!s.box_id, bridgeConnected: !!s.bridge_connected_at }, probe);
  console.error(
    JSON.stringify({
      stall: stall.stage,
      session: s.id.slice(0, 8),
      org: s.org_id.slice(0, 8),
      box: s.box_id,
      provider: s.box_provider ?? null,
      ageS: Math.round((Date.now() - s.created_at) / 1000),
      ...(probe ?? { probe: "unavailable" }),
    }),
  );
  return stall;
}
