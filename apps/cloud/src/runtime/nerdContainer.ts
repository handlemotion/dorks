// Cloudflare Container Durable Object for coordinator dorks (`mode: "nerd"`) and Antigravity Google sign-in.
// Runs our container image (apps/cloud/container/Dockerfile) on the `basic` (1 GiB) instance type with unmodified
// `agy acp`, `claude`, `codex`, and `dorks-bridge`, syncing persistent session state to/from R2 (`NERD_STATE`) on
// start and stop so a sleeping coordinator wakes with its conversation history intact.
import { DurableObject } from "cloudflare:workers";
import type { RuntimeEnv } from "./env";
import { nerdStateKey } from "./nerdContainerRef";

const CONTROL_PORT = 4749;
/** Longer than Dorks' 5-minute sleep timer so `pauseSession` runs first, snapshots cleanly to R2, and destroys the container. */
const CONTAINER_INACTIVITY_MS = 20 * 60_000;
/** Longer than Antigravity's 15-minute sign-in TTL so an in-flight sign-in container stays alive until finished or expired. */
const SIGN_IN_INACTIVITY_MS = 16 * 60_000;
/** Short inactivity window for on-demand `agy usage --json` probes: warm across clicks, $0 while idle. */
const USAGE_INACTIVITY_MS = 2 * 60_000;
const READY_TIMEOUT_MS = 45_000;

export type StartSessionOpts = {
  orgId: string;
  sessionId: string;
  env: Record<string, string>;
  onlyIfRunning?: boolean;
};

export type ContainerInspectResult = {
  running: boolean;
  bridge: "running" | "stopped" | null;
  transport: string | null;
  uptimeMs: number | null;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class NerdContainer extends DurableObject<Env> {
  private starting: Promise<void> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const container = ctx.container;
    if (container?.running) {
      // Restore inactivity timeout after a Durable Object eviction/restart while the container is still running.
      void ctx.blockConcurrencyWhile(() => container.setInactivityTimeout(CONTAINER_INACTIVITY_MS));
    }
  }

  private get renv(): RuntimeEnv {
    return this.env as RuntimeEnv;
  }

  private stateBucket(): R2Bucket | undefined {
    return (this.env as unknown as { NERD_STATE?: R2Bucket }).NERD_STATE;
  }

  /** DEV=1 only: local control server URL (running apps/cloud/container/entrypoint.mjs) when testing without Docker-in-Miniflare. */
  private devControlUrl(): string | null {
    const raw = this.renv.DEV === "1" ? this.renv.DEV_NERD_CONTAINER_URL?.trim() : "";
    return raw ? raw.replace(/\/+$/, "") : null;
  }

  private requireContainer(): Container {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("Cloudflare Containers runtime is unavailable (in local dev, enable dev.enable_containers or set DEV_NERD_CONTAINER_URL).");
    }
    return container;
  }

  private async controlFetch(path: string, init?: RequestInit): Promise<Response> {
    const devUrl = this.devControlUrl();
    if (devUrl) {
      return fetch(`${devUrl}${path}`, init);
    }
    const container = this.requireContainer();
    const url = new URL(path, "http://container");
    return container.getTcpPort(CONTROL_PORT).fetch(new Request(url, init));
  }

  private async waitHealthy(timeoutMs = READY_TIMEOUT_MS): Promise<{ stateRestored?: boolean }> {
    const deadline = Date.now() + timeoutMs;
    let lastError = "no response";
    while (Date.now() < deadline) {
      try {
        const res = await this.controlFetch("/health", { method: "GET", signal: AbortSignal.timeout(3_000) });
        if (res.ok) return (await res.json().catch(() => ({}))) as { stateRestored?: boolean };
        lastError = `HTTP ${res.status}`;
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
      }
      await sleep(300);
    }
    throw new Error(`Container control server did not become healthy within ${Math.round(timeoutMs / 1000)}s (${lastError})`);
  }

  /** Starts (or ensures running) the coordinator container, restores its R2 state archive on cold start, and launches dorks-bridge. */
  async startSession(opts: StartSessionOpts): Promise<void> {
    this.starting ??= this.doStartSession(opts).finally(() => {
      this.starting = undefined;
    });
    await this.starting;
  }

  private async doStartSession(opts: StartSessionOpts): Promise<void> {
    const devUrl = this.devControlUrl();
    let needsRestore = false;

    if (devUrl) {
      const health = await this.waitHealthy(10_000);
      needsRestore = !health.stateRestored;
    } else {
      const container = this.requireContainer();
      const fresh = !container.running;
      if (fresh) {
        container.start({
          env: { ...opts.env, DORKS_CONTAINER_MODE: "session" },
          enableInternet: true,
        });
      }
      await container.setInactivityTimeout(CONTAINER_INACTIVITY_MS);
      const health = await this.waitHealthy(fresh ? READY_TIMEOUT_MS : 10_000);
      needsRestore = fresh || !health.stateRestored;
    }

    if (needsRestore) {
      const bucket = this.stateBucket();
      if (bucket) {
        const obj = await bucket.get(nerdStateKey(opts.orgId, opts.sessionId));
        if (obj) {
          const bytes = await obj.arrayBuffer();
          if (bytes.byteLength > 0) {
            const res = await this.controlFetch("/restore", {
              method: "POST",
              headers: { "content-type": "application/gzip" },
              body: bytes,
            });
            if (!res.ok) {
              throw new Error(`container state restore failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
            }
          }
        }
      }
    }

    const res = await this.controlFetch("/start-bridge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ env: opts.env }),
    });
    if (!res.ok) {
      throw new Error(`container start-bridge failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    }
  }

  /** Gracefully stops dorks-bridge, persists its state archive to R2, and destroys the container so it bills $0 while sleeping. */
  async pauseSession(opts: { orgId: string; sessionId: string }): Promise<void> {
    const devUrl = this.devControlUrl();
    if (!devUrl && !this.ctx.container?.running) return;

    try {
      const res = await this.controlFetch("/stop", {
        method: "POST",
        signal: AbortSignal.timeout(30_000),
      });
      if (res.status === 200) {
        const bytes = await res.arrayBuffer();
        const bucket = this.stateBucket();
        if (bucket && bytes.byteLength > 0) {
          await bucket.put(nerdStateKey(opts.orgId, opts.sessionId), bytes, {
            httpMetadata: { contentType: "application/gzip" },
          });
        }
      } else if (res.status !== 204) {
        throw new Error(`container stop failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
      }
    } catch (e) {
      // If the container already exited before /stop answered, destroy cleanly; otherwise propagate so Queue retries.
      if (!devUrl && this.ctx.container?.running) throw e;
    }

    if (!devUrl && this.ctx.container?.running) {
      await this.ctx.container.destroy();
    }
  }

  /** Destroys the container (if running), removes its persisted R2 state archive, and clears Durable Object storage. */
  async destroySession(opts: { orgId: string; sessionId: string }): Promise<void> {
    const devUrl = this.devControlUrl();
    if (devUrl) {
      await this.controlFetch("/stop", { method: "POST", signal: AbortSignal.timeout(10_000) }).catch(() => {});
    } else if (this.ctx.container?.running) {
      await this.ctx.container.destroy().catch(() => {});
    }
    await this.stateBucket()?.delete(nerdStateKey(opts.orgId, opts.sessionId));
    await this.ctx.storage.deleteAll();
  }

  /** Refreshes the container's inactivity timeout while a turn is actively running. */
  async keepAlive(): Promise<void> {
    if (this.devControlUrl()) return;
    if (this.ctx.container?.running) {
      await this.ctx.container.setInactivityTimeout(CONTAINER_INACTIVITY_MS);
    }
  }

  /** Read-only status probe for stall diagnostics and debug_inspect. */
  async inspectContainer(): Promise<ContainerInspectResult> {
    const devUrl = this.devControlUrl();
    const running = devUrl ? true : !!this.ctx.container?.running;
    if (!running) return { running: false, bridge: "stopped", transport: null, uptimeMs: null };
    try {
      const res = await this.controlFetch("/inspect", { method: "GET", signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return { running, bridge: null, transport: null, uptimeMs: null };
      const data = (await res.json()) as { bridgeRunning?: boolean; transport?: string; uptimeMs?: number };
      return {
        running: true,
        bridge: data.bridgeRunning ? "running" : "stopped",
        transport: typeof data.transport === "string" ? data.transport : null,
        uptimeMs: typeof data.uptimeMs === "number" ? data.uptimeMs : null,
      };
    } catch {
      return { running, bridge: null, transport: null, uptimeMs: null };
    }
  }

  // ---------------------------------------------------------------- Antigravity Google sign-in (same container image, no Boat)

  async startAgySignIn(): Promise<{ url: string }> {
    const devUrl = this.devControlUrl();
    if (!devUrl) {
      const container = this.requireContainer();
      if (!container.running) {
        container.start({
          env: { DORKS_CONTAINER_MODE: "agy-sign-in" },
          enableInternet: true,
        });
      }
      await container.setInactivityTimeout(SIGN_IN_INACTIVITY_MS);
    }
    await this.waitHealthy(READY_TIMEOUT_MS);
    const res = await this.controlFetch("/agy/sign-in/start", {
      method: "POST",
      signal: AbortSignal.timeout(70_000),
    });
    const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
    if (!res.ok || typeof body.url !== "string" || !body.url) {
      await this.destroyAgySignIn().catch(() => {});
      throw new Error(body.error || `Antigravity sign-in failed (${res.status})`);
    }
    return { url: body.url };
  }

  async finishAgySignIn(callback: string): Promise<{ token: string; modelsOutput: string }> {
    const devUrl = this.devControlUrl();
    if (!devUrl && !this.ctx.container?.running) {
      throw new Error("The Google sign-in timed out. Press Try again.");
    }
    try {
      const res = await this.controlFetch("/agy/sign-in/finish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ callback }),
        signal: AbortSignal.timeout(70_000),
      });
      const body = (await res.json().catch(() => ({}))) as { token?: string; modelsOutput?: string; error?: string };
      if (!res.ok || typeof body.token !== "string" || !body.token) {
        throw new Error(body.error || `The Google sign-in did not finish (${res.status}).`);
      }
      return { token: body.token, modelsOutput: typeof body.modelsOutput === "string" ? body.modelsOutput : "" };
    } finally {
      await this.destroyAgySignIn().catch(() => {});
    }
  }

  async destroyAgySignIn(): Promise<void> {
    const devUrl = this.devControlUrl();
    if (devUrl) {
      await this.controlFetch("/agy/sign-in/cancel", { method: "POST", signal: AbortSignal.timeout(5_000) }).catch(() => {});
    } else if (this.ctx.container?.running) {
      await this.ctx.container.destroy().catch(() => {});
    }
    await this.ctx.storage.deleteAll();
  }

  /** Runs unmodified `agy usage --json` inside the container (ephemeral home, zero tokens) and returns its stdout. */
  async fetchAgyUsage(token: string): Promise<{ stdout: string }> {
    const devUrl = this.devControlUrl();
    if (!devUrl) {
      const container = this.requireContainer();
      if (!container.running) {
        container.start({
          env: { DORKS_CONTAINER_MODE: "agy-usage" },
          enableInternet: true,
        });
      }
      await container.setInactivityTimeout(USAGE_INACTIVITY_MS);
    }
    await this.waitHealthy(20_000);
    const res = await this.controlFetch("/agy/usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(25_000),
    });
    const body = (await res.json().catch(() => ({}))) as { stdout?: string; error?: string };
    if (!res.ok || typeof body.stdout !== "string") {
      throw new Error(body.error || `Antigravity usage probe failed (${res.status})`);
    }
    return { stdout: body.stdout };
  }
}
