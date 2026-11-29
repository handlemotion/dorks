import { Effect, Option, Schema } from "effect";
import { BoxNotFoundError, BRIDGE_PORT, type BoxInspection, type BoxProvider, type CommandLogPage, type DesktopOptions, type HostPortOptions } from "./box";
import {
  BoatError,
  BOX_ID,
  createdId,
  decodeOr,
  deleteSandbox,
  getSandbox,
  isBoatStatus,
  isGone,
  isTransient,
  listSandboxes,
  makeBoatCall,
  pauseWith,
  POLL_MS,
  pollUntil,
  READY,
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
    resume: (id) => run(ops.wake(id)),
    pause: (id) => run(ops.pause(id)),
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
  /** Polls until the sandbox reaches one of `states`; a vanished sandbox is `BoxNotFoundError`. */
  const waitFor = (id: string, states: Set<string>) =>
    pollUntil(
      getSandbox(call, id).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(notFound()),
            onSome: (s) =>
              isGone(s)
                ? Effect.fail(notFound())
                : s.state === "error"
                  ? Effect.fail(new BoatError("boat: sandbox entered error state"))
                  : Effect.succeed(states.has(s.state) ? Option.some(s) : Option.none()),
          }),
        ),
      ),
      { everyMs: POLL_MS, withinMs: WAIT_MS, pause, onTimeout: () => new BoatError(`boat: sandbox did not reach ${[...states].join("/")} in time`) },
    );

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

  /** Starts the bridge once; the `flock` keeps a second start (a resume racing a create) from running two. */
  const start = (id: string) =>
    Effect.gen(function* () {
      const commands = yield* sandboxPath(id, "/commands");
      const check = yield* call("check", "POST", commands, {
        body: { command: 'command -v flock >/dev/null && command -v dorks-bridge >/dev/null && sha256sum "$(command -v dorks-bridge)"' },
      });
      if (check?.exitCode !== 0) return yield* new BoatError("boat: base snapshot is missing flock or dorks-bridge");
      const bridge = opts.bridge ? yield* Effect.promise(() => opts.bridge!().catch(() => undefined)) : undefined;
      if (bridge && !String(check?.stdout ?? "").startsWith(bridge.sha256)) yield* refreshBridge(id, commands, bridge);
      yield* call("start", "POST", commands, { body: { command: "flock -n /tmp/dorks-bridge.lock dorks-bridge", detached: true } });
    });

  const resumeArchived = (id: string) =>
    sandboxPath(id, "/resume").pipe(
      Effect.flatMap((p) => call("resume", "POST", p, { body: { ttlSeconds: null } })),
      Effect.catchIf(
        (e) => e.code === "snapshot_data_expired" || isBoatStatus(e, 404),
        () => Effect.fail(notFound()),
      ),
    );

  const wake = (id: string) =>
    Effect.gen(function* () {
      let sandbox = Option.getOrUndefined(yield* getSandbox(call, id));
      if (!sandbox || isGone(sandbox)) return yield* Effect.fail(notFound());
      if (sandbox.state === "archiving") sandbox = yield* waitFor(id, new Set(["archived"]));
      if (sandbox.state === "archived" || sandbox.state === "error") yield* resumeArchived(id);
      yield* waitFor(id, READY);
      yield* start(id);
    });

  /** Adopts this name's live sandbox (a retried create after a lost response), replacing it if it turns out to be gone. */
  const adopt = (live: Sandbox) =>
    wake(live.id).pipe(
      Effect.as(Option.some({ id: live.id })),
      Effect.catchIf(
        (e) => e instanceof BoxNotFoundError,
        () => deleteSandbox(call, live.id).pipe(Effect.as(Option.none())),
      ),
    );

  /** Waits for a new sandbox and starts its bridge, deleting it on failure so it cannot bill indefinitely. */
  const bringUp = (id: string) =>
    waitFor(id, READY).pipe(
      Effect.andThen(start(id)),
      Effect.as({ id }),
      Effect.tapError(() => deleteSandbox(call, id).pipe(Effect.catch(() => Effect.sync(() => console.error("boat create: could not clean up sandbox", id))))),
    );

  const create = (snapshotId: string, { name, initCommand, env, generation, machineType }: CreateOptions) =>
    Effect.gen(function* () {
      if (initCommand !== "dorks-bridge") return yield* new BoatError("boat: unsupported bridge command");
      const label = yield* labelFor(name);
      const existing = yield* listSandboxes(call, "dorks", label);
      const live = existing.find((b) => b.state !== "error" && !isGone(b));
      if (live) {
        const adopted = yield* adopt(live);
        if (Option.isSome(adopted)) return adopted.value;
      }
      for (const stale of existing.filter((b) => b.id !== live?.id && (b.state === "error" || b.dataExpiredAt))) yield* deleteSandbox(call, stale.id);
      const body = {
        from: snapshotId,
        name,
        labels: { dorks: label },
        env,
        ...(machineType ? { type: machineType } : {}),
        // Boat injects nothing: every agent signs in with Dorks' own sign-in, over the bridge's configure (docs/boat.md).
        noEnv: true,
        ttlSeconds: null,
      };
      const headers = { "Idempotency-Key": `dorks-${label}-${generation ?? 0}` };
      const created = yield* retryWhile(call("create", "POST", "/sandboxes", { body, headers }), { retryable: isTransient, everyMs: POLL_MS, withinMs: WAIT_MS, pause });
      return yield* bringUp(yield* createdId(created));
    });

  const pauseBox = (id: string) =>
    Effect.gen(function* () {
      const sandbox = Option.getOrUndefined(yield* getSandbox(call, id));
      if (!sandbox || sandbox.state === "archived" || sandbox.state === "cancelled") return;
      if (sandbox.state !== "archiving") {
        const stopped = yield* sandboxPath(id, "/stop").pipe(
          Effect.flatMap((p) => call("stop", "POST", p)),
          Effect.as(true),
          Effect.catchIf(
            (e) => isBoatStatus(e, 404),
            () => Effect.succeed(false),
          ),
        );
        if (!stopped) return;
      }
      yield* waitFor(id, new Set(["archived"]));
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
