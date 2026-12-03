import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { decrypt, encrypt } from "@dorks/core/crypto";
import { fail, OWNER, type App } from "../app";
import { aad } from "../lib/aad";
import { findOn, localTools } from "../lib/localTools";

// Local sessions in the Mac app (docs/local-dorks.md): dorks-cloud runs a local session's box here instead of on Boat, through the
// relay (the Worker's src/runtime/macBox.ts). A box is a folder under `<data dir>/local/sessions/<session id>` and one bridge process
// (infra/bridge, the bundle this app carries, run with the owner's Node.js) that talks to s2 and the Worker itself
// (DORKS_TRANSPORT=s2), as a sandbox's bridge does. Its agents are the CLIs installed on this Mac, with the owner's own logins,
// working unsandboxed in the session's folder; the bridge clones the session's repository there.
//
//   create  -> the row (the bridge secret sealed), then the bridge; idempotent on the session id
//   pause   -> the bridge and everything it started stop
//   resume  -> the bridge starts again
//   delete  -> stop, then the folder and the row go
//
// The `mac_boxes` row is the provider's own state: a box that should run gets its bridge started again when the app starts.

const STOP_GRACE_MS = 5_000;
const RESPAWN_MS = 2_000;
const MAX_QUICK_EXITS = 5;
const QUICK_MS = 60_000;
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Row = { id: string; secret_enc: string; running: number };
type Proc = { child: ChildProcess; startedAt: number; stopping: boolean; exited: Promise<void> };
type Host = { procs: Map<string, Proc>; chains: Map<string, Promise<unknown>>; quickExits: Map<string, number> };

const hosts = new WeakMap<App, Host>();
const hostOf = (app: App): Host => {
  let h = hosts.get(app);
  if (!h) hosts.set(app, (h = { procs: new Map(), chains: new Map(), quickExits: new Map() }));
  return h;
};

const root = (app: App) => join(app.cfg.dataDir, "local");
const boxDir = (app: App, id: string) => join(root(app), "sessions", id);
const rowOf = (app: App, id: string) => app.db.get<Row>("SELECT id, secret_enc, running FROM mac_boxes WHERE id = ?", id);
const setRunning = (app: App, id: string, running: boolean) => app.db.run("UPDATE mac_boxes SET running = ? WHERE id = ?", running ? 1 : 0, id);

/** One operation at a time per box: a pause must not run under a start that is still writing the bridge's files. */
function serial<A>(app: App, id: string, f: () => Promise<A>): Promise<A> {
  const { chains } = hostOf(app);
  const run = (chains.get(id) ?? Promise.resolve()).then(f, f);
  const settled = run.catch(() => {});
  chains.set(id, settled);
  void settled.then(() => chains.get(id) === settled && chains.delete(id));
  return run;
}

/** The bridge bundle this app carries, written once per version under the data directory. */
async function bridgeBundle(app: App): Promise<string> {
  const assets = await app.snapshotAssets();
  if (assets.bridge.length < 1024) throw new Error("The bridge bundle is not available. Build it with `pnpm --filter @dorks/bridge build`, or use a release build of the app.");
  const dir = join(root(app), "bridge");
  const file = join(dir, `dorks-bridge-${assets.bridgeSha256.slice(0, 12)}.mjs`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.tmp`, assets.bridge, { mode: 0o755 });
    renameSync(`${file}.tmp`, file);
  }
  return file;
}

/** `dorks` and `gh` on the agent's PATH are the bridge's own entry points, as in a sandbox (infra/snapshot/boat-install.sh). */
function linkShims(binDir: string, bundle: string) {
  for (const name of ["dorks", "gh"]) {
    const link = join(binDir, name);
    rmSync(link, { force: true });
    symlinkSync(bundle, link);
  }
}

/** The owner's git identity (their global config), so a local session's commits are theirs; the bridge falls back to `dorks` without one. */
async function writeGitConfig(file: string) {
  if (existsSync(file)) return;
  const keys = ["user.name", "user.email"];
  const read = (key: string) => new Promise<string>((r) => execFile("git", ["config", "--global", "--get", key], { timeout: 5_000 }, (err, out) => r(err ? "" : String(out).trim())));
  const values = await Promise.all(keys.map(read));
  // Written by hand, not with `git config --file` per key: one write instead of two more git processes before the bridge starts.
  const quote = (v: string) => `"${v.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
  const lines = keys.flatMap((k, i) => (values[i] && !/[\n\r]/.test(values[i]!) ? [`\t${k.split(".")[1]} = ${quote(values[i]!)}`] : []));
  writeFileSync(file, lines.length ? `[user]\n${lines.join("\n")}\n` : "", { mode: 0o600 });
}

// CLAUDE_CONFIG_DIR passes through: when the owner set one, their Claude login lives there.
const PASS = [
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "XDG_RUNTIME_DIR",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
];

/** Starts the box's bridge unless it already runs. */
async function ensureRunning(app: App, id: string) {
  const host = hostOf(app);
  if (host.procs.has(id)) return;
  const row = rowOf(app, id);
  if (!row) throw fail("not_found", "No such box");
  const dir = boxDir(app, id);
  for (const d of ["work", "state", "skills", "bin"]) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
  await writeGitConfig(join(dir, "gitconfig"));
  const bundle = await bridgeBundle(app);
  linkShims(join(dir, "bin"), bundle);
  const tools = await localTools(app.cfg.localNodeBin);
  if (!tools.node) throw fail("failed", "Node.js is not installed on this Mac. Install it, then send the message again.");
  // The secret goes in a 0400 file the bridge reads and unlinks at once, never in its environment (infra/bridge config.ts).
  const secretFile = join(dir, "bridge.secret");
  rmSync(secretFile, { force: true });
  writeFileSync(secretFile, await decrypt(app.ring, row.secret_enc, aad.macBox(OWNER, id)), { mode: 0o400 });
  const claude = findOn(tools.path, "claude");
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(PASS.filter((k) => process.env[k]).map((k) => [k, process.env[k]])),
    // An app started from Finder has no locale, and Ruby tools (CocoaPods) fail on paths outside ASCII without a UTF-8 one.
    LANG: process.env.LANG || "en_US.UTF-8",
    PATH: [join(dir, "bin"), tools.path].join(process.platform === "win32" ? ";" : ":"),
    HOME: homedir(),
    DORK_ID: id,
    BRIDGE_SECRET_FILE: secretFile,
    // Only the cloud this app is signed in to: whatever the request carried, the bridge talks to it.
    DORKS_TRANSPORT: "s2",
    DORKS_WORKER_URL: app.cfg.cloudUrl,
    GIT_CONFIG_GLOBAL: join(dir, "gitconfig"),
    DORKS_STATE_DIR: join(dir, "state"),
    DORKS_WORKDIR: join(dir, "work"),
    // The agents run with their own CLI logins and config (HOME is the owner's): Dorks' skills go in a folder of the box that each
    // agent is pointed at, so they stay out of the owner's ~/.claude.
    DORKS_SKILLS_ROOT: join(dir, "skills"),
    DORKS_PARENT_PID: String(process.pid),
    DORKS_LOCAL_BOX: "1",
    ...(tools.gh ? { DORKS_REAL_GH: tools.gh } : {}),
    ...(claude ? { CLAUDE_BIN: claude } : {}),
  };
  if (host.procs.has(id)) return;
  const log = openSync(join(dir, "bridge.log"), "a", 0o600);
  // Its own process group, so a pause stops the agent and whatever it started (dev servers) with it.
  const child = spawn(tools.node, [bundle], { cwd: dir, env, detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  const proc: Proc = { child, startedAt: Date.now(), stopping: false, exited: new Promise((r) => child.once("exit", () => r())) };
  host.procs.set(id, proc);
  child.once("error", (e) => console.error("mac box: bridge failed to start", id.slice(0, 8), e.message.slice(0, 200)));
  child.once("exit", (code, signal) => onExit(app, id, proc, code, signal));
}

/** A bridge that exits by itself while its box should run is started again, unless it keeps dying right away. */
function onExit(app: App, id: string, proc: Proc, code: number | null, signal: NodeJS.Signals | null) {
  const host = hostOf(app);
  if (host.procs.get(id) === proc) host.procs.delete(id);
  killGroup(proc.child.pid, "SIGKILL"); // what the agent started outlives the bridge otherwise
  if (proc.stopping) return;
  console.error("mac box: bridge exited", id.slice(0, 8), code ?? signal);
  const quick = Date.now() - proc.startedAt < QUICK_MS ? (host.quickExits.get(id) ?? 0) + 1 : 0;
  host.quickExits.set(id, quick);
  // The cloud notices a bridge that stopped (its stall watchdog) and says so in the session; the next message resumes it.
  if (quick > MAX_QUICK_EXITS) return void console.error(`mac box: bridge keeps exiting; log: ${join(boxDir(app, id), "bridge.log")}`);
  setTimeout(() => {
    if (rowOf(app, id)?.running) void serial(app, id, () => ensureRunning(app, id)).catch(() => {});
  }, RESPAWN_MS).unref?.();
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals) {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // gone already
  }
}

/** Stops the bridge (SIGTERM, then SIGKILL after a grace period) and every process of its group. */
async function stop(app: App, id: string) {
  const proc = hostOf(app).procs.get(id);
  if (!proc) return;
  proc.stopping = true;
  killGroup(proc.child.pid, "SIGTERM");
  const timedOut = await Promise.race([proc.exited.then(() => false), new Promise<boolean>((r) => setTimeout(() => r(true), STOP_GRACE_MS))]);
  if (timedOut) killGroup(proc.child.pid, "SIGKILL");
  await proc.exited;
  hostOf(app).procs.delete(id);
}

const start = async (app: App, id: string) => {
  setRunning(app, id, true);
  hostOf(app).quickExits.delete(id);
  await ensureRunning(app, id);
};

const sessionId = (v: unknown): string => {
  if (typeof v !== "string" || !SESSION_ID.test(v)) throw fail("invalid", "id must be a session id");
  return v;
};

/** {id, env} from the Worker's create: the session's box, made once (a retry gets the same box). Only the bridge secret is kept. */
export async function createMacBox(app: App, body: Record<string, unknown>): Promise<{ id: string }> {
  const id = sessionId(body.id);
  const env = (body.env ?? {}) as Record<string, unknown>;
  const secret = env.BRIDGE_SECRET;
  if (typeof secret !== "string" || !secret || secret.length > 512) throw fail("invalid", "env.BRIDGE_SECRET is required");
  if (env.DORK_ID !== undefined && env.DORK_ID !== id) throw fail("invalid", "env.DORK_ID must be the box's id");
  const secretEnc = (await encrypt(app.ring, secret, aad.macBox(OWNER, id))).value;
  app.db.run("INSERT INTO mac_boxes (id, secret_enc, running, created_at) VALUES (?, ?, 1, ?) ON CONFLICT (id) DO UPDATE SET secret_enc = excluded.secret_enc", id, secretEnc, app.now());
  await serial(app, id, () => start(app, id));
  return { id };
}

export function resumeMacBox(app: App, raw: string) {
  const id = sessionId(raw);
  if (!rowOf(app, id)) throw fail("not_found", "No such box");
  return serial(app, id, () => start(app, id));
}

export function pauseMacBox(app: App, raw: string) {
  const id = sessionId(raw);
  return serial(app, id, async () => {
    if (!rowOf(app, id)) return;
    setRunning(app, id, false);
    await stop(app, id);
  });
}

export function deleteMacBox(app: App, raw: string) {
  const id = sessionId(raw);
  return serial(app, id, async () => {
    setRunning(app, id, false);
    await stop(app, id);
    rmSync(boxDir(app, id), { recursive: true, force: true });
    app.db.run("DELETE FROM mac_boxes WHERE id = ?", id);
  });
}

/** The app started: every box that should run gets its bridge back. */
export function startMacBoxes(app: App) {
  // What every box's start needs, made ready now rather than on the first local session: the owner's login-shell PATH (a login
  // shell can take seconds) and the bridge bundle on disk.
  void localTools(app.cfg.localNodeBin).catch(() => {});
  void bridgeBundle(app).catch(() => {});
  for (const { id } of app.db.all<{ id: string }>("SELECT id FROM mac_boxes WHERE running = 1"))
    void serial(app, id, () => ensureRunning(app, id)).catch((e: unknown) => console.error("mac box: could not start", id.slice(0, 8), e instanceof Error ? e.message : e));
}

/** The app is quitting: its bridges stop. Their boxes stay `running`, so the next start brings them back. */
export async function stopMacBoxes(app: App) {
  const host = hosts.get(app);
  if (host) await Promise.all([...host.procs.keys()].map((id) => stop(app, id).catch(() => {})));
}

/** Whether a box's bridge process is up (checks). */
export const macBoxRunning = (app: App, id: string) => hostOf(app).procs.has(id);
