// How the rest of the Worker reaches a coordinator dork's Cloudflare Container (nerdContainer.ts) without loading
// `cloudflare:workers`: engine.ts, jobs.ts, bridge.ts, stall.ts, debugging.ts and antigravity.ts import this so unit
// tests run under Node without the Workers runtime.
import { boxEnv } from "./boxEnv";
import { BoxNotFoundError, bridgeSecret, type BoxProvider } from "./core";
import type { RuntimeEnv } from "./env";
import type { ContainerInspectResult, NerdContainer } from "./nerdContainer";
import type { Probe } from "./stallStage";

export const NERD_CONTAINER_PREFIX = "cf:";

/** A coordinator container's box id: `cf:<sessionId>`. */
export const nerdBoxId = (sessionId: string) => `${NERD_CONTAINER_PREFIX}${sessionId}`;

export const isNerdBoxId = (boxId: string | null | undefined): boxId is string => !!boxId && boxId.startsWith(NERD_CONTAINER_PREFIX);

export function parseNerdBoxId(boxId: string): string {
  if (!isNerdBoxId(boxId)) throw new BoxNotFoundError(`not a Cloudflare Container box: ${boxId}`);
  const id = boxId.slice(NERD_CONTAINER_PREFIX.length);
  if (!id) throw new BoxNotFoundError(`invalid Cloudflare Container box: ${boxId}`);
  return id;
}

/** R2 object key holding a coordinator dork's persisted state tarball (`~/.dorks-bridge`, `~/.gemini`, `~/.claude`, `~/.codex`, `~/work`). */
export const nerdStateKey = (orgId: string, sessionId: string) => `nerd-state/${orgId}/${sessionId}.tar.gz`;

/**
 * Whether a session runs on a Cloudflare Container (`basic`, 1 GiB) instead of Boat: cloud coordinator dorks
 * (`mode: "nerd"`, not `provider: "pi"`, not `location: "local"` or `"mac"`). Code workers stay on Boat / Mac boxes.
 */
export function isNerdContainerSession(req: { mode?: string | null; provider?: string | null; local?: unknown; location?: string | null }): boolean {
  return req.mode === "nerd" && req.provider !== "pi" && !req.local && req.location !== "local" && req.location !== "mac";
}

export type NerdContainerStub = DurableObjectStub<NerdContainer>;

/** The NerdContainer Durable Object stub for `name` (session id, or `agy-signin:<orgId>:<attempt>`). */
export function nerdContainerOf(env: RuntimeEnv, name: string): NerdContainerStub {
  const ns = (env as unknown as { NERD_CONTAINER?: DurableObjectNamespace<NerdContainer> }).NERD_CONTAINER;
  if (!ns) throw new Error("NERD_CONTAINER binding is not configured on this Worker.");
  return ns.get(ns.idFromName(name));
}

export const agySignInContainerName = (orgId: string, attempt: string) => `agy-signin:${orgId}:${attempt}`;
export const agyUsageContainerName = (orgId: string) => `agy-usage:${orgId}`;

/**
 * BoxProvider backed by Cloudflare Containers (`NerdContainer` Durable Object) with R2 state sync on start/stop.
 * Secrets are never persisted in Durable Object storage or R2: `resume` re-derives `boxEnv` from `BRIDGE_SECRET_KEY`.
 */
export function nerdContainerBox(env: RuntimeEnv, orgId: string): BoxProvider {
  const envFor = async (sessionId: string): Promise<Record<string, string>> => {
    if (!env.BRIDGE_SECRET_KEY) throw new Error("BRIDGE_SECRET_KEY is not set");
    return boxEnv({ sessionId, bridgeSecret: await bridgeSecret(env.BRIDGE_SECRET_KEY, sessionId), workerUrl: env.BETTER_AUTH_URL });
  };
  return {
    async createFromSnapshot(_snapshot, opts) {
      const boxId = nerdBoxId(opts.name);
      if (opts.onAllocated) {
        const keep = await opts.onAllocated(boxId);
        if (!keep) return { id: boxId };
      }
      await nerdContainerOf(env, opts.name).startSession({ orgId, sessionId: opts.name, env: opts.env });
      return { id: boxId };
    },
    async resume(boxId, options) {
      const sessionId = parseNerdBoxId(boxId);
      const env_ = await envFor(sessionId);
      await nerdContainerOf(env, sessionId).startSession({ orgId, sessionId, env: env_, onlyIfRunning: options?.onlyIfRunning });
    },
    async pause(boxId, isCurrent) {
      const sessionId = parseNerdBoxId(boxId);
      if (isCurrent && !(await isCurrent())) return;
      await nerdContainerOf(env, sessionId).pauseSession({ orgId, sessionId });
    },
    async delete(boxId) {
      const sessionId = parseNerdBoxId(boxId);
      await nerdContainerOf(env, sessionId).destroySession({ orgId, sessionId });
    },
    bridgeEndpoint: async () => {
      throw new Error("a Cloudflare Container bridge connects out via s2");
    },
  };
}

/** Keeps a running coordinator container's inactivity timer fresh while a turn is working (bridge.ts heartbeat). */
export async function keepNerdContainerAlive(env: RuntimeEnv, sessionId: string): Promise<void> {
  await nerdContainerOf(env, sessionId).keepAlive();
}

/** Stall probe (stall.ts) for a coordinator running in a Cloudflare Container. */
export async function probeNerdContainer(env: RuntimeEnv, sessionId: string): Promise<Probe | null> {
  try {
    const info = await nerdContainerOf(env, sessionId).inspectContainer();
    return {
      sandbox: info.running ? "running" : "stopped",
      bridge: info.bridge ?? null,
      transport: info.transport ?? null,
    };
  } catch {
    return null;
  }
}

/** Read-only container view for debug_inspect (debugging.ts). */
export async function inspectNerdContainer(env: RuntimeEnv, sessionId: string): Promise<ContainerInspectResult | null> {
  try {
    return await nerdContainerOf(env, sessionId).inspectContainer();
  } catch {
    return null;
  }
}

/** Starts an unmodified `agy acp` Google sign-in inside a short-lived Cloudflare Container (no Boat). */
export async function startAgySignInContainer(env: RuntimeEnv, orgId: string, attempt: string): Promise<{ url: string }> {
  return nerdContainerOf(env, agySignInContainerName(orgId, attempt)).startAgySignIn();
}

/** Delivers the OAuth localhost redirect to `agy` inside its sign-in container, reads its token + models, and destroys the container. */
export async function finishAgySignInContainer(env: RuntimeEnv, orgId: string, attempt: string, callback: string): Promise<{ token: string; modelsOutput: string }> {
  return nerdContainerOf(env, agySignInContainerName(orgId, attempt)).finishAgySignIn(callback);
}

/** Destroys a sign-in container (cancel, sign-out, or expiry). Best effort. */
export async function destroyAgySignInContainer(env: RuntimeEnv, orgId: string, attempt: string): Promise<void> {
  await nerdContainerOf(env, agySignInContainerName(orgId, attempt)).destroyAgySignIn();
}

/** Runs unmodified `agy usage --json` in a short-lived Cloudflare Container for a member's Google sign-in. */
export async function fetchAgyUsageContainer(env: RuntimeEnv, orgId: string, token: string): Promise<{ stdout: string }> {
  return nerdContainerOf(env, agyUsageContainerName(orgId)).fetchAgyUsage(token);
}
