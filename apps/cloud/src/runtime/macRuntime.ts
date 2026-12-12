// Mac workers (handlemotion/dorks docs/mac-workers.md): a worker whose location is 'mac' runs its box on a Namespace macOS VM, made when
// it wakes and destroyed when it sleeps (core namespace.ts). The VM is billed per minute to the workspace's own Namespace account
// (bring your own, as Boat) or, behind HOSTED_MAC, to Dorks' (dorks-hosted); either way each one is a usage row (runtimes.ts) that the
// member's caps and the usage view read. The bridge on it is the one this Worker carries (bridgeAsset.ts), fetched by the VM's setup from
// a short-lived signed URL, and it connects out to s2 and this Worker like a sandbox's bridge.
import { Hono } from "hono";
import { describeNamespaceFailure, NamespaceError, namespaceMacBox, type MacStage } from "@dorks/core/namespace";
import { isBoxNotFound, type BoxProvider } from "./core";
import type { RuntimeEnv } from "./env";
import { workerBridge } from "./bridgeAsset";
import { capsFor, checkCaps, endUsage, macCredentials, RuntimeCapError, sessionMember, startUsage, type RuntimesEnv } from "./runtimes";
import { vncViewerUrl } from "./vnc";

/** A Mac worker that cannot start (no Namespace account, a cap reached, a token Namespace refuses): the worker says why instead of retrying. */
export class MacRefused extends Error {}

/** A Mac start that failed in a way another try may get past (Namespace unreachable, a setup step that failed): the job retries, then says this. */
export class MacStartFailed extends Error {}

export const NO_NAMESPACE = "Mac workers run on your Namespace account: connect it in Settings › Connections.";

const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

async function hmac(env: RuntimeEnv, message: string): Promise<string> {
  if (!env.BRIDGE_SECRET_KEY) throw new MacRefused("BRIDGE_SECRET_KEY is not set");
  const key = await crypto.subtle.importKey("raw", enc.encode(`dorks-runtime-urls|${env.BRIDGE_SECRET_KEY}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
}

/** Constant-time comparison of two hex strings. */
const same = (a: string, b: string) => a.length === b.length && [...a].reduce((d, c, i) => d | (c.charCodeAt(0) ^ b.charCodeAt(i)), 0) === 0;

/** Signs `purpose|payload|exp` for a URL a box or a browser opens without a session (the bridge bundle, a desktop view). */
export async function signUrlPart(env: RuntimeEnv, purpose: string, payload: string, ttlMs: number, now = Date.now()) {
  const exp = now + ttlMs;
  return { exp, sig: await hmac(env, `${purpose}|${payload}|${exp}`) };
}

export async function verifyUrlPart(env: RuntimeEnv, purpose: string, payload: string, exp: number, sig: string, now = Date.now()) {
  if (!Number.isFinite(exp) || exp < now || !/^[0-9a-f]{64}$/.test(sig)) return false;
  return same(await hmac(env, `${purpose}|${payload}|${exp}`), sig);
}

/** Where a Mac's setup fetches this Worker's bridge: `/v1/bridge-bundle/<sha256>`, signed for 15 minutes. */
async function bridgeBundle(env: RuntimeEnv) {
  const asset = await workerBridge();
  if (!asset) throw new MacRefused("This server was built without the bridge bundle, so it cannot set up a Mac.");
  const origin = env.BETTER_AUTH_URL?.replace(/\/+$/, "");
  if (!origin) throw new MacRefused("BETTER_AUTH_URL (the Worker's public URL) is not set");
  const { exp, sig } = await signUrlPart(env, "bundle", asset.sha256, 15 * 60_000);
  return { bridgeUrl: `${origin}/v1/bridge-bundle/${asset.sha256}?exp=${exp}&sig=${sig}`, bridgeSha256: asset.sha256 };
}

/** Shows a Mac worker's way up in the app (dorkView's `macStage`); cleared once the worker is up. */
async function setStage(env: RuntimeEnv, sessionId: string, stage: MacStage | null) {
  const row = await env.DB.prepare("update runtime_sessions set box_stage = ?, version = version + 1 where id = ? returning org_id").bind(stage, sessionId).first<{ org_id: string }>();
  if (row) await (await import("./lifecycle")).publishChange(env, row.org_id, sessionId);
}

export const clearMacStage = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("update runtime_sessions set box_stage = null where id = ? and box_stage is not null").bind(sessionId).run();

/**
 * The provider for an org's Mac boxes. `sessionId` for a create (caps, usage, stages); without it (pause, delete, desktop) the box id
 * names what to act on. Every VM it destroys closes its usage row.
 */
export async function macBoxFor(env: RuntimesEnv, orgId: string, sessionId?: string): Promise<BoxProvider> {
  const creds = await macCredentials(env, orgId);
  if (!creds) throw new MacRefused(NO_NAMESPACE);
  const caps = capsFor(env, "mac");
  const maxDurationMs = caps.maxMinutes * 60_000;
  const inner = namespaceMacBox({
    token: creds.token,
    region: creds.region,
    scope: `dorks-cloud:${orgId}`,
    maxDurationMs,
    bootstrap: () => bridgeBundle(env),
    onStage: sessionId ? (s) => setStage(env, sessionId, s) : undefined,
  });
  return {
    ...inner,
    async createFromSnapshot(snapshot, opts) {
      const member = sessionId ? await sessionMember(env, sessionId) : null;
      if (sessionId) {
        try {
          await checkCaps(env, "mac", member?.userId ?? null, sessionId);
        } catch (e) {
          if (e instanceof RuntimeCapError) throw new MacRefused(e.message);
          throw e;
        }
      }
      return inner
        .createFromSnapshot(snapshot, {
          ...opts,
          onAllocated: async (boxId) => {
            // Metered from the moment Namespace has the VM: it bills from then, whether or not the bridge comes up.
            if (sessionId) await startUsage(env, { orgId, userId: member?.userId ?? null, sessionId, kind: "mac", billing: creds.billing, resourceId: boxId, expiresAt: Date.now() + maxDurationMs });
            return opts.onAllocated ? opts.onAllocated(boxId) : true;
          },
        })
        .catch((e: unknown) => Promise.reject(macStartError(e, creds.billing)));
    },
    async pause(boxId, isCurrent) {
      await inner.pause(boxId, isCurrent);
      await endUsage(env, boxId);
    },
    async delete(boxId) {
      await inner.delete(boxId);
      await endUsage(env, boxId);
    },
    // The Computer tab: Namespace's VNC endpoint, through this Worker (vnc.ts), in a noVNC page.
    desktopUrl: (boxId) => vncViewerUrl(env, orgId, boxId),
  };
}

/**
 * A failed Mac start in the member's words: why, and what to do (core describeNamespaceFailure). What another try cannot fix (a token
 * Namespace refuses or that lacks an action, a quota, a region, a boot that timed out) is a MacRefused, so the job stops and the
 * worker says it; the rest is a MacStartFailed the job retries before saying it. The first production Mac failed here: its token
 * could create the VM but not run commands on it (no "exec" action), and the worker said nothing.
 */
export function macStartError(e: unknown, billing: "byo" | "dorks-hosted"): unknown {
  if (e instanceof MacRefused || e instanceof MacStartFailed) return e;
  if (isBoxNotFound(e)) return new MacStartFailed("Namespace ended the Mac while it was starting. Send a message to try again on a new Mac.");
  if (!(e instanceof NamespaceError)) return e;
  const f = describeNamespaceFailure(e, billing === "byo");
  const message = `${f.reason} ${f.action}`;
  return f.final ? new MacRefused(message) : new MacStartFailed(message);
}

/** The bridge bundle for a Mac's setup, at the URL bridgeBundle signed: only this Worker's own bundle, and only while the URL is fresh. */
export const macRoutes = new Hono<{ Bindings: Env }>();
macRoutes.get("/v1/bridge-bundle/:sha", async (c) => {
  const env = c.env as RuntimeEnv;
  const sha = c.req.param("sha");
  if (!(await verifyUrlPart(env, "bundle", sha, Number(c.req.query("exp")), c.req.query("sig") ?? ""))) return c.text("expired", 403);
  const asset = await workerBridge();
  if (!asset || asset.sha256 !== sha) return c.text("not found", 404);
  const bytes = Uint8Array.from(atob(asset.base64), (ch) => ch.charCodeAt(0));
  return new Response(bytes, { headers: { "content-type": "text/javascript", "cache-control": "private, max-age=900" } });
});

/** Namespace's VNC endpoint and login for one of an org's Macs (vnc.ts asks it when a viewer connects). */
export async function macVncConfig(env: RuntimesEnv, orgId: string, instanceId: string) {
  const creds = await macCredentials(env, orgId);
  if (!creds) throw new MacRefused(NO_NAMESPACE);
  const { namespaceClient } = await import("@dorks/core/namespace");
  return namespaceClient({ token: creds.token, region: creds.region }).vncConfig(instanceId);
}
