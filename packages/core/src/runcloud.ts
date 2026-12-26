// Run Cloud (run.cloud) iOS simulators for Linux workers (handlemotion/dorks docs/mac-workers.md, "Simulators on Linux"): a lease is one
// hosted iOS simulator session, made with the team's own Run Cloud API key (bring your own) and deleted when the worker releases it, goes to
// sleep or is deleted. Run Cloud also ends it on its own after the inactivity timeout or the hard cap we pass, so a lease never outlives a
// lost Worker for long. REST reference: https://docs.run.cloud (the paths and bodies are those of @run-cloud/sdk, which this mirrors with plain
// fetch so it runs in a Worker): POST /run-cloud/ios, GET and DELETE /run-cloud/ios/{id}, /interactions, /screenshot, /accessibility, /open-url,
// /install and the asset upload (/run-cloud/assets/uploads, then /finalize).
//
// Run Cloud has no per-session credential for controlling a simulator (the session URL only opens its viewer, and its MCP server signs in
// with OAuth), so the API key never leaves the Worker: the bridge asks the Worker for each tap, screenshot and install (the `simulator` op).

export const RUNCLOUD_DEFAULT_URL = "https://api.run.cloud";

export class RunCloudError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "RunCloudError";
  }
}

export type IosModel = "iphone" | "ipad";

export type XcodeBuildStatus = "uploading" | "queued" | "running" | "staged" | "succeeded" | "failed" | "cancelled";

export interface XcodeBuildArtifact {
  kind: "simulator-app" | "device-app" | "signed-ipa" | "watch-app" | "mac-app";
  filename: string;
  contentType: string;
  byteSize: number | null;
  available: boolean;
  installable?: boolean;
  assetId: string | null;
  downloadUrl: string | null;
}

export interface XcodeBuild {
  id: string;
  idempotencyKey?: string;
  status: XcodeBuildStatus;
  zone?: string;
  options?: Record<string, unknown>;
  artifact: XcodeBuildArtifact;
  reuse?: { mode: "full" | "rebundle"; basisBuildId: string | null; nativeFingerprint: string | null };
  logs?: { available: boolean; url?: string; retained?: boolean };
  failure?: { reason: string; category?: string; stage?: string | null; action?: string } | null;
  timings?: { createdAt?: string; startedAt?: string | null; completedAt?: string | null };
}

export interface XcodeSourceUpload {
  filename: string;
  byteSize: number;
  sha256: string;
}

export interface XcodeBuildSubmit {
  request: Record<string, unknown>;
  sourceUpload: XcodeSourceUpload;
}

export interface XcodeBuildLogChunk {
  text: string;
  nextOffset: number;
  complete: boolean;
  source?: "live" | "retained";
}

export interface IosSession {
  id: string;
  /** The signed viewer URL: a secret, shown only to the user who may watch. */
  url?: string;
  status: "active" | "released" | "failed";
  expiresAt?: string;
  releasedAt?: string;
}

export interface RunCloudAsset {
  id: string;
  name?: string;
  status?: string;
}

export interface AssetUpload {
  asset: RunCloudAsset;
  reused?: boolean;
  upload: { url: string; headers?: Record<string, string>; finalizeUrl?: string } | null;
}

/** One thing to do on the simulator, in Run Cloud's own interaction shape (normalized 0..1 coordinates, top-left origin). */
export type Interaction =
  | { action: "tap"; x: number; y: number }
  | { action: "swipe"; from: { x: number; y: number }; to: { x: number; y: number }; durationMs?: number }
  | { action: "scroll"; x?: number; y?: number; dx?: number; dy?: number; deltaX?: number; deltaY?: number }
  | { action: "typeText"; text: string }
  | { action: "pressKey"; key: string; modifiers?: string[]; durationMs?: number }
  | { action: "pressButton"; button: string; durationMs?: number }
  | { action: "rotate"; orientation: string }
  | { action: "reload" }
  | { action: "gesture"; steps: unknown[] };

export interface RunCloudOptions {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof fetch;
}

export function runcloudClient(opts: RunCloudOptions) {
  const send = opts.fetch ?? fetch;
  const base = (opts.baseUrl || RUNCLOUD_DEFAULT_URL).replace(/\/$/, "");
  async function raw(method: string, path: string, body?: unknown, extra: { headers?: Record<string, string>; timeoutMs?: number } = {}): Promise<Response> {
    let res: Response;
    try {
      res = await send(`${base}${path}`, {
        method,
        headers: { authorization: `Bearer ${opts.apiKey}`, accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }), ...extra.headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(extra.timeoutMs ?? 30_000),
      });
    } catch (e) {
      throw new RunCloudError(`run.cloud: ${e instanceof Error ? e.message : String(e)}`, 0);
    }
    if (!res.ok) {
      const text = await res.text();
      let json: { message?: string; error?: string | { message?: string; code?: string }; code?: string } | null = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        // not JSON
      }
      const err = json?.error;
      const msg = json?.message ?? (typeof err === "string" ? err : err?.message) ?? `HTTP ${res.status}`;
      throw new RunCloudError(`run.cloud: ${String(msg).slice(0, 300)}`, res.status, json?.code ?? (typeof err === "object" ? err?.code : undefined));
    }
    return res;
  }
  async function call<T>(method: string, path: string, body?: unknown, extra?: { headers?: Record<string, string>; timeoutMs?: number }): Promise<T> {
    const res = await raw(method, path, body, extra);
    const text = await res.text();
    try {
      return (text ? JSON.parse(text) : null) as T;
    } catch {
      throw new RunCloudError("run.cloud: the answer was not JSON", res.status);
    }
  }
  const ios = (id: string) => `/run-cloud/ios/${encodeURIComponent(id)}`;
  return {
    /**
     * A new simulator session. The timeouts are Run Cloud's own clocks: idle (no activity) and a hard cap. The viewer URL cannot end the
     * session (tokenCanEndSession: false), so only this key does; a host that cannot enforce that is retried without it.
     */
    async createIos(o: {
      model?: IosModel;
      displayName: string;
      inactivityTimeout: string;
      hardTimeout: string;
      idempotencyKey?: string;
      placementAssetId?: string;
      zone?: string;
      installAssets?: string[];
    }): Promise<IosSession> {
      const body = {
        model: o.model ?? "iphone",
        displayName: o.displayName,
        inactivityTimeout: o.inactivityTimeout,
        hardTimeout: o.hardTimeout,
        ...(o.placementAssetId ? { placementAssetId: o.placementAssetId } : {}),
        ...(o.zone ? { zone: o.zone } : {}),
        ...(o.installAssets?.length ? { installAssets: o.installAssets } : {}),
      };
      const headers = o.idempotencyKey ? { "Idempotency-Key": o.idempotencyKey } : undefined;
      try {
        return await call<IosSession>("POST", "/run-cloud/ios", { ...body, tokenCanEndSession: false }, { headers, timeoutMs: 180_000 });
      } catch (e) {
        if (e instanceof RunCloudError && e.code === "token_can_end_session_unsupported") return call<IosSession>("POST", "/run-cloud/ios", body, { headers, timeoutMs: 180_000 });
        throw e;
      }
    },
    getIos: (id: string) => call<IosSession>("GET", ios(id)),
    /** Idempotent: deleting a session that is gone is done (404 is taken as gone too). */
    async deleteIos(id: string) {
      try {
        await call<unknown>("DELETE", ios(id));
      } catch (e) {
        if (!(e instanceof RunCloudError && e.status === 404)) throw e;
      }
    },
    /** One cheap authenticated read, to try a key before it is saved. */
    account: () => call<unknown>("GET", "/run-cloud/account"),
    interact: (id: string, i: Interaction, timeoutMs = 15_000) =>
      call<{ requestId?: string; status?: string; durationMs?: number }>(
        "POST",
        `${ios(id)}/interactions`,
        { ...i, requestId: `dorks.${crypto.randomUUID()}`, timeoutMs },
        { timeoutMs: timeoutMs + 5_000 },
      ),
    /** The screen as PNG bytes. */
    async screenshot(id: string): Promise<Uint8Array> {
      return new Uint8Array(await (await raw("GET", `${ios(id)}/screenshot`, undefined, { headers: { accept: "image/png" }, timeoutMs: 60_000 })).arrayBuffer());
    },
    /** The nested accessibility tree (labels and frames, in points). */
    accessibility: (id: string) => call<unknown>("GET", `${ios(id)}/accessibility?timeoutMs=15000`, undefined, { timeoutMs: 30_000 }),
    openUrl: (id: string, url: string) => call<unknown>("POST", `${ios(id)}/open-url`, { url }),
    logs: (id: string, tail = 200) => call<unknown>("GET", `${ios(id)}/logs?tail=${tail}`),
    /** Installs an uploaded asset and opens it. */
    install: (id: string, assetId: string) => call<unknown>("POST", `${ios(id)}/install`, { assetId }, { timeoutMs: 240_000 }),
    /** Reserves an asset and a signed URL to PUT the file to (the box does the PUT), checked by size and MD5 when finalized. */
    prepareAsset: (o: { filename: string; name?: string; byteSize: number; md5: string; contentType?: string }) =>
      call<AssetUpload>("POST", "/run-cloud/assets/uploads", {
        filename: o.filename,
        ...(o.name ? { name: o.name } : {}),
        contentType: o.contentType ?? "application/octet-stream",
        byteSize: o.byteSize,
        checksum: { algorithm: "md5", value: o.md5 },
      }),
    finalizeAsset: (finalizeUrlOrId: string, md5: string) =>
      call<{ asset: RunCloudAsset }>("POST", finalizeUrlOrId.startsWith("/") ? finalizeUrlOrId : `/run-cloud/assets/${encodeURIComponent(finalizeUrlOrId)}/finalize`, {
        checksum: { algorithm: "md5", value: md5 },
        retries: 0,
      }),
    /** Reserves a signed URL to PUT a source tarball for a remote Xcode build (free on Run Cloud). */
    prepareXcodeSourceUpload: (body: XcodeBuildSubmit, idempotencyKey: string) =>
      call<{ url: string; headers?: Record<string, string> }>("POST", "/run-cloud/xcode/builds/source-upload", body, {
        headers: { "Idempotency-Key": idempotencyKey },
        timeoutMs: 60_000,
      }),
    /** Submits a remote Xcode build referencing an already-uploaded source tarball. */
    createXcodeBuild: (body: XcodeBuildSubmit, idempotencyKey: string) =>
      call<XcodeBuild>("POST", "/run-cloud/xcode/builds", body, {
        headers: { "Idempotency-Key": idempotencyKey },
        timeoutMs: 60_000,
      }),
    getXcodeBuild: (id: string) => call<XcodeBuild>("GET", `/run-cloud/xcode/builds/${encodeURIComponent(id)}`),
    listXcodeBuilds: (limit = 20) => call<{ items: XcodeBuild[] }>("GET", `/run-cloud/xcode/builds?limit=${limit}`),
    xcodeBuildLogs: (id: string, offset = 0, source?: "live" | "retained") =>
      call<XcodeBuildLogChunk>("GET", `/run-cloud/xcode/builds/${encodeURIComponent(id)}/logs?offset=${offset}${source ? `&source=${source}` : ""}`),
  };
}

export type RunCloudClient = ReturnType<typeof runcloudClient>;
