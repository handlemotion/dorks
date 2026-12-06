import { SESSION_LIFETIME_SECONDS } from "@dorks/core/boatHttp";
// A minimal Boat API client (https://docs.boat.dev/api) on Dorks' own Boat account: BOAT_API_KEY (admin) for environments,
// scoped keys and the meter, or an org's scoped key (`new Boat(env, key)`) for that org's sandboxes. Errors carry the operation, HTTP status and Boat's error code, never a response body, so nothing a
// sandbox printed can reach our logs.

export const DEFAULT_BOAT_API = "https://boat.dev/api/v1";

export class BoatError extends Error {
  constructor(
    readonly op: string,
    readonly status?: number,
    readonly code?: string,
  ) {
    super(`boat ${op}: ${status ? `HTTP ${status}` : "network error"}${code ? ` (${code})` : ""}`);
  }
}

export const isNotFound = (e: unknown) => e instanceof BoatError && e.status === 404;

export type SandboxState = "init" | "provisioning" | "provisioned" | "cloning" | "ready" | "idle" | "running" | "stopping" | "stopped" | "archiving" | "archived" | "error" | "cancelled";

/** Boat's GET /sandboxes/:id answer, the sandbox itself or wrapped in `sandbox`. */
const unwrap = (s: Sandbox & { sandbox?: Sandbox }) => s.sandbox ?? s;

export const READY_STATES = new Set<string>(["ready", "idle", "running"]);
export const STOPPED_STATES = new Set<string>(["stopping", "stopped", "archiving", "archived"]);

export type Sandbox = { id: string; name?: string; state: SandboxState; dataExpiredAt?: string | null };
export type SandboxUsage = { seconds: number; running: boolean; billingMultiplier?: number };
export type BoatEnvironment = { id: string; name: string };

type Opts = { body?: unknown; headers?: Record<string, string>; query?: Record<string, string | undefined> };

export class Boat {
  constructor(
    private env: Env,
    private apiKey: string | undefined = env.BOAT_API_KEY,
  ) {}

  static configured(env: Env) {
    return !!env.BOAT_API_KEY;
  }

  private async call<T>(op: string, method: string, path: string, o: Opts = {}): Promise<T> {
    if (!this.apiKey) throw new BoatError(`${op} (BOAT_API_KEY is not set)`);
    const url = new URL((this.env.BOAT_API_URL || DEFAULT_BOAT_API) + path);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${this.apiKey}`,
          ...(this.env.BOAT_ORG ? { "x-boat-org": this.env.BOAT_ORG } : {}),
          ...(o.body === undefined ? {} : { "content-type": "application/json" }),
          ...o.headers,
        },
        body: o.body === undefined ? undefined : JSON.stringify(o.body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new BoatError(op);
    }
    const json = (await res.json().catch(() => ({}))) as { code?: unknown };
    if (!res.ok) throw new BoatError(op, res.status, typeof json.code === "string" ? json.code : undefined);
    return json as T;
  }

  /** /environments routes take the wallet only as the `org` query (the X-Boat-Org header does not apply there). */
  private get orgQuery() {
    return { org: this.env.BOAT_ORG || undefined };
  }

  // --- Environments: one per org, so a scoped key can only reach that org's sandboxes ---

  async findEnvironment(name: string) {
    const { environments = [] } = await this.call<{ environments?: BoatEnvironment[] }>("list environments", "GET", "/environments", {
      query: this.orgQuery,
    });
    return environments.find((e) => e.name === name);
  }

  /** Creates (or finds) the environment and switches off everything it would hand a sandbox from Dorks' account. */
  async ensureEnvironment(name: string) {
    let found = await this.findEnvironment(name);
    if (!found) {
      const { environments = [] } = await this.call<{ environments?: BoatEnvironment[] }>("create environment", "POST", "/environments", {
        body: { name },
        query: this.orgQuery,
      });
      found = environments.find((e) => e.name === name);
      if (!found) throw new BoatError("create environment (not in the answer)");
    }
    // A new environment starts with every pass* flag on: it would hand our GitHub, secrets and agent logins to the org's boxes.
    await this.call("lock environment", "PUT", `/environments/${encodeURIComponent(found.id)}`, {
      body: {
        safeForThirdParties: true,
        passGithub: false,
        passSecrets: false,
        passSandboxCredentials: false,
        passAgentsCredentials: false,
        proxyAiCredentials: false,
      },
      query: this.orgQuery,
    });
    return found;
  }

  async deleteEnvironment(id: string) {
    await this.call("delete environment", "DELETE", `/environments/${encodeURIComponent(id)}`, { query: this.orgQuery }).catch((e) => {
      if (!isNotFound(e)) throw e;
    });
  }

  // --- Scoped API keys ---

  /**
   * The same request as scripts/boat-probe.mjs. `ttl` is a duration ("24h"): Boat refuses (403 api_key_action_forbidden) a key
   * that would outlive the admin key creating it, so "never" works only from an admin key that never expires.
   */
  async createScopedKey(name: string, environmentIds: string[], actions: string[], ttl: string) {
    const res = await this.call<{ apiKey: { id: string; expiresAt?: string | null }; secret: string }>("create key", "POST", "/api-keys/scoped", {
      body: { name, ttl, actions, environmentIds },
    });
    const expiresAt = res.apiKey.expiresAt ? Date.parse(res.apiKey.expiresAt) : NaN;
    return { id: res.apiKey.id, secret: res.secret, expiresAt: Number.isFinite(expiresAt) ? expiresAt : undefined };
  }

  async revokeKey(id: string) {
    await this.call("revoke key", "DELETE", `/api-keys/${encodeURIComponent(id)}`).catch((e) => {
      if (!isNotFound(e)) throw e;
    });
  }

  /** The sandboxes a key created that still exist. */
  async keySandboxes(id: string) {
    const res = await this.call<{ createdResources?: { kind: string; id: string; state?: string }[] }>("key usage", "GET", `/api-keys/${encodeURIComponent(id)}/usage`);
    return (res.createdResources ?? []).filter((r) => r.kind === "sandbox").map((r) => r.id);
  }

  // --- Sandboxes ---

  async createSandbox(body: Record<string, unknown>, idempotencyKey: string) {
    const res = await this.call<{ sandbox: Sandbox }>("create sandbox", "POST", "/sandboxes", {
      body: { ...body, ttlSeconds: Math.min(typeof body.ttlSeconds === "number" && body.ttlSeconds > 0 ? body.ttlSeconds : SESSION_LIFETIME_SECONDS, SESSION_LIFETIME_SECONDS) },
      headers: { "idempotency-key": idempotencyKey },
    });
    return res.sandbox;
  }

  async getSandbox(id: string) {
    try {
      return unwrap(await this.call<Sandbox & { sandbox?: Sandbox }>("get sandbox", "GET", `/sandboxes/${encodeURIComponent(id)}`));
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }

  async stopSandbox(id: string) {
    await this.call("stop sandbox", "POST", `/sandboxes/${encodeURIComponent(id)}/stop`, { body: {} });
  }

  async resumeSandbox(id: string) {
    await this.call("resume sandbox", "POST", `/sandboxes/${encodeURIComponent(id)}/resume`, { body: { ttlSeconds: SESSION_LIFETIME_SECONDS } });
  }

  async deleteSandbox(id: string) {
    await this.call("delete sandbox", "DELETE", `/sandboxes/${encodeURIComponent(id)}`, { headers: { "x-ascii-confirm-delete": id } }).catch((e) => {
      if (!isNotFound(e)) throw e;
    });
  }

  /** Billable machine-seconds (size multiplier applied) in [since, until), epoch ms. Undefined once the sandbox is gone. */
  async sandboxUsage(id: string, since: number, until: number): Promise<SandboxUsage | undefined> {
    try {
      return await this.call<SandboxUsage>("sandbox usage", "GET", `/sandboxes/${encodeURIComponent(id)}/usage`, {
        query: { since: String(Math.floor(since / 1000)), until: String(Math.floor(until / 1000)) },
      });
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
  }
}
