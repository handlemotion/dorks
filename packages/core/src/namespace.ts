// Namespace macOS instances as a box provider (handlemotion/dorks docs/mac-workers.md). A Mac worker's box is a macOS VM on Namespace
// (namespace.so): created on demand with a hard deadline, bootstrapped over Namespace's command service (Node.js, the agent CLIs and the
// bridge this Worker serves), and destroyed when the worker sleeps. A Mac VM keeps nothing across a pause: `pause` destroys it, and the
// next `resume` answers BoxNotFoundError so the lifecycle starts the worker over on a fresh one (machine.ts wake_failed -> replace_box).
// The transcript stays in Dorks' realtime storage; the repository is cloned again.
//
// Namespace's Compute API is Connect (https://connectrpc.com) over HTTP: each unary call is a POST of the request as proto3 JSON to
// `https://<region>.compute.namespaceapis.com/namespace.cloud.compute.v1beta.ComputeService/<Method>` with the token as a bearer.
// Reference: https://buf.build/namespace/cloud/docs/main:namespace.cloud.compute.v1beta and the TypeScript SDK's compute_pb.ts.
import { BoxNotFoundError, type BoxProvider } from "./box";

export const NAMESPACE_DEFAULT_REGION = "us";
const COMPUTE = "namespace.cloud.compute.v1beta.ComputeService";
const COMMAND = "namespace.cloud.compute.v1beta.CommandService";

/** A Mac box's id: `ns:<instance id>`. */
export const NS_BOX = /^ns:([A-Za-z0-9_-]{1,64})$/;
export const nsBoxId = (instanceId: string) => `ns:${instanceId}`;
export const instanceOf = (boxId: string) => {
  const m = NS_BOX.exec(boxId);
  if (!m) throw new BoxNotFoundError(`not a Namespace box: ${boxId}`);
  return m[1]!;
};

/** The machine a Mac worker gets: Apple Silicon, 6 vCPU and 14 GiB, the shape Namespace prices at $0.06 a minute (prepaid). */
export const MAC_SHAPE = { virtualCpu: 6, memoryMegabytes: 14 * 1024, os: "macos", machineArch: "arm64" } as const;
/** The newest macOS with Xcode and its simulators. Namespace picks the base image from these selectors. */
export const MAC_SELECTORS = [
  { name: "macos.version", value: "26.x" },
  { name: "image.with", value: "xcode-26" },
] as const;

export class NamespaceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message);
    this.name = "NamespaceError";
  }
}

export interface NamespaceOptions {
  /** A Namespace token (`nsc token create`, or a workspace API token). */
  token: string;
  region?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export type InstanceStatus = "STATUS_UNKNOWN" | "PENDING" | "CREATING" | "RUNNING" | "DESTROYED" | "DESTROYING" | "SUSPENDING" | "SUSPENDED" | "ERROR";

export interface InstanceMetadata {
  instanceId: string;
  status?: InstanceStatus;
  deadline?: string;
  createdAt?: string;
  readyAt?: string;
  destroyedAt?: string;
  labels?: { name: string; value: string }[];
}

export interface DescribedInstance {
  metadata?: InstanceMetadata;
  instanceUrl?: string;
  extendedMetadata?: { commandServiceEndpoint?: string };
}

/** Connect's error codes that mean the instance is gone. */
const GONE = new Set(["not_found"]);

/**
 * The instance grant a token needs to run Mac workers (docs/mac-workers.md, "Namespace token"): the Compute calls this module makes
 * (create, get, list, destroy, refresh) and the command service (exec), the VNC link (dial_host), plus ssh and wait.
 */
export const NAMESPACE_TOKEN_GRANT = { resource_type: "instance", resource_id: "*", actions: ["create", "get", "list", "destroy", "refresh", "exec", "dial_host", "ssh", "wait"] } as const;

/** The `nsc token create` arguments for a Mac-worker token (`--output token` prints the token alone). A year is the longest Namespace allows. */
export function nscTokenCreateArgs(name: string): string[] {
  return ["token", "create", "--name", name, "--expires_in", "365d", "--output", "token", "--grant", JSON.stringify(NAMESPACE_TOKEN_GRANT)];
}

/** A thin Connect JSON client for the Compute and Command services. */
export function namespaceClient(opts: NamespaceOptions) {
  const send = opts.fetch ?? fetch;
  const region = opts.region || NAMESPACE_DEFAULT_REGION;
  if (!/^[a-z0-9-]{1,32}$/.test(region)) throw new NamespaceError("namespace: invalid region", 400, "invalid_argument");
  const base = `https://${region}.compute.namespaceapis.com`;
  async function call<T>(url: string, body: unknown, timeoutMs = 30_000): Promise<T> {
    let res: Response;
    try {
      res = await send(url, {
        method: "POST",
        headers: { authorization: `Bearer ${opts.token}`, "content-type": "application/json", "connect-protocol-version": "1" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new NamespaceError(`namespace: ${e instanceof Error ? e.message : String(e)}`, 0, "unavailable");
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      // not JSON: an HTML error page from a proxy
    }
    if (!res.ok) {
      const err = (json ?? {}) as { code?: string; message?: string };
      // Never the response body beyond Connect's own message: it may echo the request.
      throw new NamespaceError(`namespace: ${(err.message ?? `HTTP ${res.status}`).slice(0, 300)}`, res.status, err.code ?? httpCode(res.status));
    }
    return (json ?? {}) as T;
  }
  const compute = <T>(method: string, body: unknown, timeoutMs?: number) => call<T>(`${base}/${COMPUTE}/${method}`, body, timeoutMs);
  return {
    region,
    createInstance: (req: Record<string, unknown>) => compute<{ metadata?: InstanceMetadata; instanceUrl?: string }>("CreateInstance", req, 60_000),
    describeInstance: (instanceId: string) => compute<DescribedInstance>("DescribeInstance", { instanceId }),
    destroyInstance: (instanceId: string, reason: string) => compute<object>("DestroyInstance", { instanceId, reason }),
    extendInstance: (instanceId: string, newDeadline: string) => compute<object>("ExtendInstance", { instanceId, newDeadline }),
    listInstances: (labels: Record<string, string>) =>
      compute<{ instances?: InstanceMetadata[] }>("ListInstances", { maxEntries: "50", labelFilter: Object.entries(labels).map(([name, value]) => ({ name, value, op: "EQUAL" })) }),
    vncConfig: (instanceId: string) => compute<{ endpoint?: string; username?: string; password?: string }>("GetVNCConfig", { instanceId }),
    /** Runs a command on the instance and waits for it (Namespace's command service, at the instance's own endpoint). */
    async runCommand(endpoint: string, instanceId: string, command: string[], env: Record<string, string> = {}, timeoutMs = 600_000) {
      const host = /^https?:\/\//.test(endpoint) ? endpoint.replace(/\/$/, "") : `https://${endpoint}`;
      const r = await call<{ stdout?: string; stderr?: string; exitCode?: number }>(
        `${host}/${COMMAND}/RunCommandSync`,
        { instanceId, command: { command, envVars: Object.entries(env).map(([name, value]) => ({ name, value })) } },
        timeoutMs,
      );
      const text = (b64?: string) => (b64 ? new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))) : "");
      return { exitCode: r.exitCode ?? 0, stdout: text(r.stdout), stderr: text(r.stderr) };
    },
  };
}

export type NamespaceClient = ReturnType<typeof namespaceClient>;

const httpCode = (status: number) => (status === 404 ? "not_found" : status === 401 ? "unauthenticated" : status === 403 ? "permission_denied" : status === 429 ? "resource_exhausted" : "unknown");
export const isGoneError = (e: unknown) => e instanceof NamespaceError && GONE.has(e.code);

/** What a Mac box's bootstrap needs from the Worker: where to fetch the bridge, and the bridge's own environment. */
export interface MacBootstrap {
  /** A short-lived URL of the bridge bundle (the Worker's `/v1/bridge-bundle`). */
  bridgeUrl: string;
  bridgeSha256?: string;
}

export interface NamespaceMacOptions extends NamespaceOptions {
  /** Labels every instance with the org (and the session), so a retried create adopts its own. */
  scope: string;
  /** The longest a Mac VM may live (Namespace destroys it at this deadline, whatever happens to Dorks). */
  maxDurationMs: number;
  bootstrap: () => Promise<MacBootstrap>;
  /** Progress while a box comes up (the app shows it: requesting, booting, installing). */
  onStage?: (stage: MacStage) => Promise<void> | void;
  bootTimeoutMs?: number;
}

export type MacStage = "requesting" | "booting" | "installing" | "starting";

const POLL_MS = 3_000;

/**
 * The script that sets a fresh Mac VM up for the bridge, run as the instance's user: Node.js 22 (unless the image has 22 or later), the
 * agent CLIs, the bridge bundle (checked against its sha256), and a launchd job that keeps the bridge running. Its environment (the
 * bridge's, from boxEnv) is passed by the command service; the bridge secret goes into a 0400 file the bridge unlinks on read, never into
 * the job's environment.
 */
export const MAC_BOOTSTRAP = String.raw`set -euo pipefail
D="$HOME/dorks"
mkdir -p "$D/bin" "$D/state" "$D/skills" "$D/work" "$D/npm"
chmod 700 "$D"
export PATH="$D/bin:$D/node/bin:$D/npm/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' 2>/dev/null; then
  curl -fsSL "https://nodejs.org/dist/v22.21.1/node-v22.21.1-darwin-arm64.tar.gz" -o "$D/node.tgz"
  mkdir -p "$D/node" && tar -xzf "$D/node.tgz" -C "$D/node" --strip-components 1 && rm "$D/node.tgz"
fi
npm config set prefix "$D/npm" >/dev/null
npm install -g --silent --no-fund --no-audit @anthropic-ai/claude-code @openai/codex >/dev/null 2>&1 || echo "agent CLI install failed" >&2
curl -fsSL "$DORKS_BRIDGE_URL" -o "$D/bridge.mjs.tmp"
if [ -n "${"$"}{DORKS_BRIDGE_SHA256:-}" ]; then echo "$DORKS_BRIDGE_SHA256  $D/bridge.mjs.tmp" | shasum -a 256 -c - >/dev/null; fi
mv "$D/bridge.mjs.tmp" "$D/bridge.mjs" && chmod 755 "$D/bridge.mjs"
ln -sf "$D/bridge.mjs" "$D/bin/dorks"
REAL_GH="$(command -v gh || true)"
ln -sf "$D/bridge.mjs" "$D/bin/gh"
umask 077
printf '%s' "$BRIDGE_SECRET" > "$D/bridge.secret" && chmod 400 "$D/bridge.secret"
NODE_BIN="$(command -v node)"
CLAUDE="$(command -v claude || true)"
{
  echo "#!/bin/bash"
  echo "export PATH='$PATH' HOME='$HOME' LANG=en_US.UTF-8"
  echo "export DORK_ID='$DORK_ID' BRIDGE_PORT='$BRIDGE_PORT' BRIDGE_SECRET_FILE='$D/bridge.secret'"
  echo "export DORKS_TRANSPORT=s2 DORKS_WORKER_URL='$DORKS_WORKER_URL' DORKS_RUNTIME=mac"
  echo "export DORKS_STATE_DIR='$D/state' DORKS_WORKDIR='$D/work' DORKS_SKILLS_ROOT='$D/skills'"
  [ -n "$REAL_GH" ] && echo "export DORKS_REAL_GH='$REAL_GH'"
  [ -n "$CLAUDE" ] && echo "export CLAUDE_BIN='$CLAUDE'"
  echo "cd '$D' && exec '$NODE_BIN' '$D/bridge.mjs' >> '$D/bridge.log' 2>&1"
} > "$D/run-bridge.sh"
chmod 700 "$D/run-bridge.sh"
launchctl remove dorks.bridge 2>/dev/null || true
launchctl submit -l dorks.bridge -- /bin/bash "$D/run-bridge.sh"
echo started`;

/**
 * The Namespace macOS provider (box.ts). `createFromSnapshot` ignores the snapshot: a Mac VM starts from Namespace's base image and is
 * set up by MAC_BOOTSTRAP. Idempotent on (scope, name, generation) through labels: a retried create adopts the instance it made.
 */
export function namespaceMacBox(opts: NamespaceMacOptions): BoxProvider & { client: NamespaceClient } {
  const client = namespaceClient(opts);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = opts.now ?? Date.now;
  const stage = async (s: MacStage) => {
    try {
      await opts.onStage?.(s);
    } catch {
      // progress is only shown: never fails the create
    }
  };

  async function waitRunning(instanceId: string): Promise<DescribedInstance> {
    const until = now() + (opts.bootTimeoutMs ?? 8 * 60_000);
    for (;;) {
      const d = await client.describeInstance(instanceId).catch((e) => Promise.reject(isGoneError(e) ? new BoxNotFoundError("namespace: instance gone") : e));
      const status = d.metadata?.status;
      if (status === "RUNNING" && d.extendedMetadata?.commandServiceEndpoint) return d;
      if (status === "DESTROYED" || status === "DESTROYING" || status === "ERROR") throw new BoxNotFoundError(`namespace: instance ${status.toLowerCase()}`);
      if (now() > until) throw new NamespaceError("namespace: the Mac did not finish booting in time", 504, "deadline_exceeded");
      await sleep(POLL_MS);
    }
  }

  async function existing(labels: Record<string, string>) {
    const { instances = [] } = await client.listInstances(labels);
    return instances.find((i) => i.status !== "DESTROYED" && i.status !== "DESTROYING" && i.status !== "ERROR");
  }

  const destroy = async (boxId: string, reason: string) => {
    try {
      await client.destroyInstance(instanceOf(boxId), reason);
    } catch (e) {
      if (!isGoneError(e) && !(e instanceof BoxNotFoundError)) throw e;
    }
  };

  return {
    client,
    async createFromSnapshot(_snapshot, o) {
      const labels = { "dorks-scope": opts.scope, "dorks-box": o.name, "dorks-gen": String(o.generation ?? 0) };
      await stage("requesting");
      let instanceId = (await existing(labels).catch(() => undefined))?.instanceId;
      if (!instanceId) {
        const created = await client.createInstance({
          shape: { ...MAC_SHAPE, selectors: MAC_SELECTORS },
          documentedPurpose: "Dorks Mac worker",
          labels: Object.entries(labels).map(([name, value]) => ({ name, value })),
          deadline: new Date(now() + opts.maxDurationMs).toISOString(),
        });
        instanceId = created.metadata?.instanceId;
        if (!instanceId) throw new NamespaceError("namespace: CreateInstance answered no instance id", 502, "unknown");
      }
      const id = nsBoxId(instanceId);
      if (o.onAllocated && !(await o.onAllocated(id))) return { id };
      await stage("booting");
      const d = await waitRunning(instanceId);
      await stage("installing");
      const boot = await opts.bootstrap();
      const r = await client.runCommand(d.extendedMetadata!.commandServiceEndpoint!, instanceId, ["/bin/bash", "-c", MAC_BOOTSTRAP], {
        ...o.env,
        DORKS_BRIDGE_URL: boot.bridgeUrl,
        ...(boot.bridgeSha256 ? { DORKS_BRIDGE_SHA256: boot.bridgeSha256 } : {}),
      });
      if (r.exitCode !== 0)
        throw new NamespaceError(`namespace: the Mac's setup failed (exit ${r.exitCode}): ${r.stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300)}`, 502, "failed_precondition");
      await stage("starting");
      return { id };
    },
    async resume(boxId) {
      // A paused Mac was destroyed: the lifecycle replaces it. One that is still running (a resume racing a pause) is fine as it is.
      const d = await client.describeInstance(instanceOf(boxId)).catch((e) => Promise.reject(isGoneError(e) ? new BoxNotFoundError("namespace: instance gone") : e));
      if (d.metadata?.status !== "RUNNING") throw new BoxNotFoundError("namespace: a sleeping Mac is not kept");
    },
    // Nothing is kept across a sleep: the VM is destroyed, and its minutes stop.
    pause: (boxId) => destroy(boxId, "Dorks: the worker went to sleep"),
    delete: (boxId) => destroy(boxId, "Dorks: the worker was deleted"),
    bridgeEndpoint: async () => {
      throw new Error("a Mac box is not dialled: its bridge connects out");
    },
  };
}
