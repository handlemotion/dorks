// Limrun (limrun.com) iOS simulators for Linux workers (handlemotion/dorks docs/mac-workers.md, "Simulators on Linux"): a lease is one
// hosted iOS simulator instance, made with the team's own Limrun API key (bring your own) and deleted when the worker releases it, goes to
// sleep or is deleted. Limrun also ends it on its own after the inactivity timeout or the hard cap we pass, so a lease never outlives a
// lost Worker for long. REST reference: https://docs.limrun.com/reference/sdk (POST /v1/ios_instances, GET and DELETE by id, PUT /v1/assets).
//
// The API key never leaves the Worker. The worker's box gets only what Limrun scopes to one instance: its control token, its MCP URL
// and its stream URL, valid while the instance runs.

export const LIMRUN_DEFAULT_URL = "https://api.limrun.com";

export class LimrunError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "LimrunError";
  }
}

export type IosModel = "iphone" | "ipad";

export interface IosInstance {
  metadata: { id: string; labels?: Record<string, string>; createdAt?: string; terminatedAt?: string };
  status: {
    state: "unknown" | "creating" | "assigned" | "ready" | "terminating" | "terminated";
    apiUrl?: string;
    token?: string;
    mcpUrl?: string;
    signedStreamUrl?: string;
    errorMessage?: string;
  };
}

export interface LimrunOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function limrunClient(opts: LimrunOptions) {
  const send = opts.fetch ?? fetch;
  const base = (opts.baseUrl || LIMRUN_DEFAULT_URL).replace(/\/$/, "");
  async function call<T>(method: string, path: string, body?: unknown, timeoutMs = 30_000): Promise<T> {
    let res: Response;
    try {
      res = await send(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${opts.apiKey}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new LimrunError(`limrun: ${e instanceof Error ? e.message : String(e)}`, 0);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // not JSON
    }
    if (!res.ok) {
      const msg = (json as { message?: string; error?: string } | null)?.message ?? (json as { error?: string } | null)?.error ?? `HTTP ${res.status}`;
      throw new LimrunError(`limrun: ${String(msg).slice(0, 300)}`, res.status);
    }
    return json as T;
  }
  return {
    /** A new simulator, ready to use (`wait=true`). The timeouts are Limrun's own clocks: idle (no activity) and a hard cap. */
    createIos: (o: { labels: Record<string, string>; model?: IosModel; inactivityTimeout: string; hardTimeout: string }) =>
      call<IosInstance>(
        "POST",
        "/v1/ios_instances?wait=true",
        { metadata: { labels: o.labels }, spec: { model: o.model ?? "iphone", inactivityTimeout: o.inactivityTimeout, hardTimeout: o.hardTimeout } },
        180_000,
      ),
    getIos: (id: string) => call<IosInstance>("GET", `/v1/ios_instances/${encodeURIComponent(id)}`),
    listIos: (labelSelector: string) => call<IosInstance[] | { items?: IosInstance[] }>("GET", `/v1/ios_instances?labelSelector=${encodeURIComponent(labelSelector)}&state=ready`),
    /** Idempotent: deleting an instance that is gone answers 200 (404 is taken as gone too). */
    async deleteIos(id: string) {
      try {
        await call<unknown>("DELETE", `/v1/ios_instances/${encodeURIComponent(id)}`);
      } catch (e) {
        if (!(e instanceof LimrunError && e.status === 404)) throw e;
      }
    },
    /** An app asset to upload a build to (PUT the file to signedUploadUrl), and the URL a simulator installs it from. */
    createAppAsset: (name: string, ttl = "2h") =>
      call<{ id: string; name: string; signedUploadUrl?: string; signedDownloadUrl?: string }>("PUT", "/v1/assets", { name, kind: "App", platform: "ios", ttl }),
  };
}

export type LimrunClient = ReturnType<typeof limrunClient>;
