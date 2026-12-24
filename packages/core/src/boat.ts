import { Effect, Option, Schema } from "effect";
import { BoxNotFoundError, BRIDGE_PORT, type BoxInspection, type BoxProvider, type CommandLogPage, type DesktopOptions, type HostPortOptions } from "./box";
import {
  BoatError,
  createdId,
  decodeOr,
  deleteSandbox,
  getSandbox,
  isBoatStatus,
  ignoreStatus,
  isGone,
  isTransient,
  listSandboxes,
  makeBoatCall,
  pauseWith,
  POLL_MS,
  pollUntil,
  READY,
  SESSION_LIFETIME_SECONDS,
  retryWhile,
  sandboxPath,
  withNetworkRetry,
  type BoatCall,
  type BoatOptions,
  type BridgeAsset,
  type Sandbox,
} from "./boatHttp";

export { BoatError, BOX_ID, DEFAULT_BASE_URL, READY, type BoatCall, type BoatOptions } from "./boatHttp";

const WAIT_MS = 240_000;
/** Where a replacement bridge is uploaded before it is installed over the box's own (tmpfs, outside the lazily restored home). */
const BRIDGE_UPLOAD = "/tmp/dorks-bridge.upload.mjs";
/**
 * The Claude Code every box runs (infra/snapshot/boat-install.sh pins the same). The CLI decides what `opus` and `sonnet` run and
 * refuses a model id it does not know, so a box made from an older image keeps running the older models until it is upgraded here.
 */
export const CLAUDE_CODE_VERSION = "2.1.355";
/**
 * Printed after the start check: the box's Claude Code version, if it has one. Read from its package.json: a new box restores its disk
 * lazily, so running the 300 MB CLI for its version downloads it first (10 s and more). A CLI not installed by npm is asked itself.
 */
export const CLAUDE_VERSION_CHECK =
  '{ c="$(readlink -f "$(command -v claude)" 2>/dev/null)"; v="$(sed -n \'s/^ *"version": *"\\([0-9.]*\\)".*/\\1/p\' "${c%/*/*}/package.json" 2>/dev/null | head -n 1)"; ' +
  'if [ -n "$v" ]; then echo "$v (Claude Code)"; else claude --version 2>/dev/null || true; fi; }';
/**
 * Starts the bridge on the base image's own Node (/usr/local/bin/node) when that is recent enough. The login shell's `node` can be one a
 * build installed under the home directory, which a new box is still downloading: the bridge then waited 20 s for it. The agent's
 * PATH is untouched.
 */
export const BRIDGE_START =
  'b="$(command -v dorks-bridge)"; n=/usr/local/bin/node; ' +
  'if "$n" -e "process.exit(parseInt(process.versions.node) >= 22 ? 0 : 1)" 2>/dev/null; then exec flock -n /tmp/dorks-bridge.lock "$n" "$b"; else exec flock -n /tmp/dorks-bridge.lock "$b"; fi';

/** Whether `claude --version` output names a version older than `pinned` (nothing printed: no Claude Code, nothing to upgrade). */
export function claudeCodeOutdated(stdout: string, pinned = CLAUDE_CODE_VERSION): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+) \(Claude Code\)/m.exec(stdout);
  if (!m) return false;
  const want = pinned.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const have = Number(m[i + 1]);
    if (have !== want[i]) return have < want[i]!;
  }
  return false;
}
/** How long a `provisioning` desktop (the first noVNC start) is waited for before the caller is told to retry. */
const DESKTOP_WAIT_MS = 30_000;
const DESKTOP_POLL_MS = 1_000;

type Pause = (ms: number) => Effect.Effect<void>;
type CreateOptions = Parameters<BoxProvider["createFromSnapshot"]>[1];

const notFound = () => new BoxNotFoundError("boat: sandbox no longer exists");

/** The Boat sandbox provider (box.ts). Each method is an Effect run at the Promise edge the lifecycle expects. */
export function boatBox(opts: BoatOptions): BoxProvider {
  if (!opts.scope) throw new BoatError("boat: a scope is required");
  const pause = pauseWith(opts.sleep);
  const call = withNetworkRetry(makeBoatCall(opts), pause);
  const ops = boatOps(call, pause, opts);
  const run = <A>(e: Effect.Effect<A, BoatError | BoxNotFoundError>) => Effect.runPromise(e);
  return {
    createFromSnapshot: (snapshotId, o) => run(ops.create(snapshotId, o)),
    resume: (id, options) => run(ops.wake(id, options?.onlyIfRunning)),
    pause: (id, isCurrent) => run(ops.pause(id, isCurrent)),
    delete: (id) => run(deleteSandbox(call, id)),
    desktopUrl: (id, o) => run(sandboxPath(id, "/desktop").pipe(Effect.flatMap((p) => desktopUrl(call, p, o, pause)))),
    hostPort: (id, port, o) => run(sandboxPath(id, "/host").pipe(Effect.flatMap((p) => hostPort(call, p, port, o)))),
    bridgeEndpoint: (id) => run(sandboxPath(id, "/host").pipe(Effect.flatMap((p) => bridgeEndpoint(call, p)))),
    inspect: (id) => run(inspect(call, id)),
    commandLog: (id, commandId, o) => run(commandLog(call, id, commandId, o)),
  };
}

// ---------------------------------------------------------------- read-only inspection (docs/debugging.md)
// Fields are picked one by one: a sandbox's URLs, address, SSH endpoint and labels never leave, whatever Boat adds later.

const SANDBOX_FIELDS = [
  "id",
  "state",
  "error",
  "health",
  "healthReason",
  "degradedSince",
  "type",
  "vcpu",
  "memoryGB",
  "hydrated",
  "hydratedAt",
  "stoppedAt",
  "createdAt",
  "updatedAt",
  "archiveAfter",
  "ttlSeconds",
];
const PROCESS_FIELDS = ["pid", "parentPid", "user", "cpuPercent", "memoryMB", "commandId"];
const HISTORY_FIELDS = ["commandId", "mode", "status", "exitCode", "signal", "stdoutBytes", "stderrBytes", "outputTruncated", "repeatCount", "startedAt", "finishedAt"];
const COMMAND_ID = /^cmd_[a-z0-9]{6,40}$/;
const CUT = 400;

const pick = (o: unknown, fields: string[]): Record<string, unknown> => {
  const src = (o ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of fields) if (src[f] !== undefined) out[f] = src[f];
  return out;
};
const cut = (v: unknown) => (typeof v === "string" ? (v.length > CUT ? v.slice(0, CUT) + "…" : v) : undefined);
const refused = (what: string) => (e: BoatError) => Effect.succeed({ value: null, error: `${what}: ${e.message}` });

export const inspect = (call: BoatCall, id: string): Effect.Effect<BoxInspection, BoatError> =>
  Effect.gen(function* () {
    const base = yield* sandboxPath(id);
    const [sandbox, processes, history] = yield* Effect.all(
      [
        call("inspect", "GET", base).pipe(
          Effect.map((r) => ({ value: pick(r?.sandbox, SANDBOX_FIELDS), error: null })),
          Effect.catch(refused("sandbox")),
        ),
        call("processes", "GET", `${base}/processes`).pipe(
          Effect.map((r) => ({
            value: {
              live: r?.live === true,
              sampledAt: typeof r?.sampledAt === "string" ? r.sampledAt : null,
              total: typeof r?.total === "number" ? r.total : 0,
              list: (Array.isArray(r?.processes) ? r.processes : []).slice(0, 40).map((p: unknown) => ({ ...pick(p, PROCESS_FIELDS), command: cut((p as { command?: unknown })?.command) })),
            },
            error: null,
          })),
          Effect.catch(refused("processes")),
        ),
        call("history", "GET", `${base}/command-history?limit=40`).pipe(
          Effect.map((r) => ({
            value: (Array.isArray(r?.commands) ? r.commands : []).map((c: unknown) => ({
              ...pick(c, HISTORY_FIELDS),
              command: cut((c as { command?: unknown })?.command),
              cwd: cut((c as { cwd?: unknown })?.cwd),
            })),
            error: null,
          })),
          Effect.catch(refused("command history")),
        ),
      ],
      { concurrency: "unbounded" },
    );
    return {
      sandbox: sandbox.value,
      processes: processes.value,
      history: history.value,
      errors: [sandbox.error, processes.error, history.error].filter((e): e is string => !!e),
    };
  });

export const commandLog = (call: BoatCall, id: string, commandId: string, o: { stream: "stdout" | "stderr"; offset: number }): Effect.Effect<CommandLogPage, BoatError> =>
  Effect.gen(function* () {
    if (!COMMAND_ID.test(commandId)) return yield* new BoatError("boat: invalid command id");
    const offset = Number.isInteger(o.offset) && o.offset > 0 ? o.offset : 0;
    const base = yield* sandboxPath(id, `/command-history/${commandId}/logs`);
    const r = yield* call("logs", "GET", `${base}?stream=${o.stream}&offset=${offset}`);
    return {
      data: typeof r?.data === "string" ? r.data : "",
      nextOffset: typeof r?.nextOffset === "number" ? r.nextOffset : offset,
      size: typeof r?.size === "number" ? r.size : 0,
      done: r?.done !== false,
    };
  });

function boatOps(call: BoatCall, pause: Pause, opts: BoatOptions) {
  const stopped = (state?: string) => state === "stopped" || state === "archived";
  const inStop = (state?: string) => state === "stopping" || state === "archiving";
  const stopping = (s: Sandbox) => inStop(s.state) || s.stop?.status === "pending" || s.stop?.status === "failing";
  const get = (id: string) => getSandbox(call, id).pipe(Effect.map(Option.getOrUndefined));
  const retry = <A>(operation: Effect.Effect<A, BoatError>, retryable: (e: BoatError) => boolean) => retryWhile(operation, { retryable, everyMs: POLL_MS, withinMs: WAIT_MS, pause });

  const labelFor = (name: string) =>
    Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${opts.scope}\n${name}`))).pipe(
      Effect.map((digest) => [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")),
    );

  /**
   * Replaces the box's bridge with this server's. A box keeps the bridge of the image it was made from, so after the app updates, a
   * box from before (or from an image not yet rebuilt on the new base) would run a bridge that cannot speak to this server.
   */
  const refreshBridge = (id: string, commands: string, bridge: BridgeAsset) =>
    Effect.gen(function* () {
      const files = yield* sandboxPath(id, "/files");
      yield* call("upload bridge", "PUT", files, { body: { path: BRIDGE_UPLOAD, content: bridge.base64, encoding: "base64" }, timeoutMs: 120_000 });
      const install = `echo "${bridge.sha256}  ${BRIDGE_UPLOAD}" | sha256sum -c - >/dev/null && sudo install -m 0755 ${BRIDGE_UPLOAD} "$(command -v dorks-bridge)"; s=$?; rm -f ${BRIDGE_UPLOAD}; exit $s`;
      const done = yield* call("install bridge", "POST", commands, { body: { command: install, timeoutSeconds: 60 }, timeoutMs: 90_000 });
      if (done?.exitCode !== 0) return yield* new BoatError("boat: could not update the bridge on the sandbox");
    });

  /**
   * Upgrades a box's Claude Code to `CLAUDE_CODE_VERSION`, so a worker made from an older image runs the same models as a new one.
   * A failed upgrade still starts the bridge on the CLI the box has: an older model beats a worker that cannot start.
   */
  const refreshClaude = (commands: string) =>
    call("upgrade claude", "POST", commands, {
      body: { command: `sudo npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} >/dev/null 2>&1`, timeoutSeconds: 240 },
      timeoutMs: 270_000,
    }).pipe(Effect.ignore);

  /** Starts the bridge once; the `flock` keeps a second start (a resume racing a create) from running two. */
  const start = (id: string) =>
    Effect.gen(function* () {
      const commands = yield* sandboxPath(id, "/commands");
      // Boat waits for a provisioning sandbox for up to 60 seconds when it receives a command.
      const canRetry = (e: BoatError) => e.code === "boat_starting" || isTransient(e);
      const bridge = opts.bridge ? yield* Effect.promise(() => opts.bridge!().catch(() => undefined)) : undefined;
      const check = yield* retry(
        call("check", "POST", commands, {
          body: {
            command: `${bridge ? 'command -v flock >/dev/null && sha256sum "$(command -v dorks-bridge)"' : "command -v flock >/dev/null && command -v dorks-bridge >/dev/null"} && ${CLAUDE_VERSION_CHECK}`,
            timeoutSeconds: 10,
          },
          timeoutMs: 75_000,
        }),
        canRetry,
      );
      if (check?.exitCode !== 0) return yield* new BoatError("boat: base snapshot is missing flock or dorks-bridge");
      if (bridge && !String(check?.stdout ?? "").startsWith(bridge.sha256)) yield* refreshBridge(id, commands, bridge);
      if (claudeCodeOutdated(String(check?.stdout ?? ""))) yield* refreshClaude(commands);
      yield* retry(call("start", "POST", commands, { body: { command: BRIDGE_START, detached: true } }), canRetry);
    });

  const resume = (id: string) =>
    Effect.gen(function* () {
      const path = yield* sandboxPath(id, "/resume");
      // A plain resume can take back the machine from an in-flight stop. Boat asks for a retry if it cannot hand it back yet.
      const attempt = call("resume", "POST", path, { body: { ttlSeconds: SESSION_LIFETIME_SECONDS } }).pipe(
        Effect.asVoid,
        Effect.catchIf(isTransient, (e) =>
          get(id).pipe(Effect.flatMap((s) => (s && !stopping(s) && (READY.has(s.state) || s.state === "provisioning" || s.state === "resuming") ? Effect.void : Effect.fail(e)))),
        ),
      );
      yield* retry(attempt, (e) => e.code === "sandbox_stopping" || isTransient(e)).pipe(
        Effect.catchIf(
          (e) => e.code === "snapshot_data_expired" || isBoatStatus(e, 404),
          () => Effect.fail(notFound()),
        ),
      );
    });

  const wake = (id: string, onlyIfRunning = false) =>
    Effect.gen(function* () {
      const sandbox = yield* get(id);
      if (!sandbox || isGone(sandbox)) return yield* Effect.fail(notFound());
      if (onlyIfRunning && (!READY.has(sandbox.state) || stopping(sandbox))) return yield* new BoatError("boat: sandbox is offline; wake the worker to resume it");
      if (stopping(sandbox) || stopped(sandbox.state) || sandbox.state === "error") yield* resume(id);
      else if (sandbox.ttlSeconds === null) {
        const path = yield* sandboxPath(id);
        yield* call("set auto-stop", "PATCH", path, { body: { ttlSeconds: SESSION_LIFETIME_SECONDS } });
      }
      yield* start(id);
    });

  const create = (snapshotId: string, { name, initCommand, env, generation, machineType, onAllocated }: CreateOptions) =>
    Effect.gen(function* () {
      if (initCommand !== "dorks-bridge") return yield* new BoatError("boat: unsupported bridge command");
      const label = yield* labelFor(name);
      const key = `dorks-${label}-${generation ?? 0}`;
      const existing = yield* listSandboxes(call, "dorks-generation", key);
      const live = existing.find((b) => !isGone(b));
      const body = {
        from: snapshotId,
        name,
        labels: { dorks: label },
        env,
        ...(machineType ? { type: machineType } : {}),
        // Boat injects nothing: every agent signs in with Dorks' own sign-in, over the bridge's configure (docs/boat.md).
        noEnv: true,
        ttlSeconds: SESSION_LIFETIME_SECONDS,
      };
      const post = (body: unknown) => retry(call("create", "POST", "/sandboxes", { body, headers: { "Idempotency-Key": key } }), isTransient);
      // A job started by the previous driver can still replay its original request using the same key.
      const created = live
        ? undefined
        : yield* post({ ...body, labels: { ...body.labels, "dorks-generation": key } }).pipe(
            Effect.catchIf(
              (e) => e.code === "idempotency_key_reused",
              () => post(body),
            ),
          );
      const id = live?.id ?? (yield* createdId(created));
      if (onAllocated && !(yield* Effect.promise(() => onAllocated(id)))) return { id };
      // An idempotent replay may return a box that has since stopped.
      if (live || stopped(created?.sandbox?.state) || inStop(created?.sandbox?.state) || created?.sandbox?.state === "error") yield* wake(id);
      else yield* start(id);
      return { id };
    });

  const pauseBox = (id: string, isCurrent?: () => Promise<boolean>) =>
    Effect.gen(function* () {
      const sandbox = yield* get(id);
      if (!sandbox || isGone(sandbox) || stopped(sandbox.state)) return;
      if (!stopping(sandbox)) {
        const path = yield* sandboxPath(id, "/stop");
        yield* call("stop", "POST", path).pipe(ignoreStatus(404));
      }
      const archived = Effect.gen(function* () {
        if (isCurrent && !(yield* Effect.promise(isCurrent))) return Option.some(undefined);
        const s = yield* get(id);
        return !s || isGone(s) || stopped(s.state) ? Option.some(undefined) : Option.none();
      });
      yield* pollUntil(archived, {
        everyMs: POLL_MS,
        withinMs: WAIT_MS,
        pause,
        onTimeout: () => new BoatError("boat: sandbox did not finish stopping in time"),
      });
    });

  return { create, wake, pause: pauseBox };
}

const DesktopAnswer = Schema.Struct({ desktopUrl: Schema.optional(Schema.Unknown), provisioning: Schema.optional(Schema.Unknown) });

/**
 * Boat's live view (https://docs.boat.dev/api/reference/agent/get-desktop-streaming-url): `POST /desktop` streams the whole screen
 * over WebRTC. (Boat's `POST /browser` streams Chrome alone; not used: the desktop already shows Chrome, and a second viewer of it
 * takes the stream over.) A `provisioning` answer means the stream is still starting: ask again. The URL carries
 * its token in the `#fragment` and must be opened within 10 minutes, so it is minted per view and never kept. `overlay=0` hides
 * Boat's viewer chrome; it goes in the query, before the fragment.
 */
export const desktopUrl = (call: BoatCall, path: string, opts: DesktopOptions, pause: Pause, waitMs = DESKTOP_WAIT_MS) => {
  const op = "desktop";
  const ask = call(op, "POST", `${path}?${new URLSearchParams({ theme: opts.theme })}`).pipe(
    Effect.flatMap(decodeOr(DesktopAnswer, `boat ${op}: response had no stream URL`)),
    Effect.flatMap((json) => {
      const url = json.desktopUrl;
      if (typeof url === "string" && url.startsWith("https://")) return Effect.succeed(Option.some(withOverlayOff(url)));
      return json.provisioning ? Effect.succeedNone : Effect.fail(new BoatError(`boat ${op}: response had no stream URL`));
    }),
  );
  return pollUntil(ask, { everyMs: DESKTOP_POLL_MS, withinMs: waitMs, pause, onTimeout: () => new BoatError(`boat ${op}: the stream is still starting`, 503, "provisioning") });
};

function withOverlayOff(url: string): string {
  const hash = url.indexOf("#");
  const [base, fragment] = hash < 0 ? [url, ""] : [url.slice(0, hash), url.slice(hash)];
  return `${base}${base.includes("?") ? "&" : "?"}overlay=0${fragment}`;
}

const HostAnswer = Schema.Struct({ url: Schema.String.check(Schema.isStartingWith("https://")) });

/**
 * Boat's hosted ports (https://docs.boat.dev/hosting): `POST /host` answers `https://<sub>-<port>.on.boat.dev`, the same URL on every
 * call. Hosted `public`: a protected URL gates the page with a `_port_auth` cookie, which is third-party inside a running preview's
 * iframe, and the desktop shell's WebKit blocks it (the frame stays blank). A proxy through the server would have to rewrite every
 * root-relative asset and HMR socket of an unknown dev server. The URL is only as private as the sandbox subdomain.
 */
/**
 * The bridge's port, hosted protected (Boat's default): the answer carries `?_token=`, which Boat also takes as the `_port_auth`
 * cookie, so the server dials the bare `wss://` URL with that cookie. The token is a bearer credential and is never stored; the
 * handshake on the socket is the authentication (docs/architecture.md, "Bridge protocol").
 */
export const bridgeEndpoint = (call: BoatCall, path: string) =>
  call("host bridge", "POST", path, { body: { port: BRIDGE_PORT, public: false, localhost: true, title: "Dorks bridge" } }).pipe(
    Effect.flatMap(decodeOr(HostAnswer, "boat host: response had no URL")),
    Effect.flatMap(({ url }) => {
      const u = new URL(url);
      const token = u.searchParams.get("_token");
      if (!token) return Effect.fail(new BoatError("boat host: the bridge port is not protected"));
      u.search = "";
      u.hash = "";
      u.protocol = "wss:";
      return Effect.succeed({ url: u.toString(), headers: { cookie: `_port_auth=${token}` } });
    }),
  );

export const hostPort = (call: BoatCall, path: string, port: number, opts: HostPortOptions) =>
  call("host", "POST", path, { body: { port, public: true, ...(opts.title ? { title: opts.title } : {}), ...(opts.localhost ? { localhost: true } : {}) } }).pipe(
    Effect.flatMap(decodeOr(HostAnswer, "boat host: response had no URL")),
    Effect.map(({ url }) => {
      // Never keep a token: if Boat ever answers a protected URL despite `public`, drop the query rather than store a credential.
      const u = new URL(url);
      u.search = "";
      u.hash = "";
      return { url: u.toString() };
    }),
  );
