import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseTrace, type Sample } from "@dorks/core/theseus";
import type { ResizeConfig, ResizeReply, ResizeRequest } from "@dorks/shared";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { Bridge } from "../src/bridge";
import { loadConfig } from "../src/config";
import { makeLogger, Redactor } from "../src/redact";
import { checkpointPath, continuationPrompt, readCheckpoint, type Checkpoint } from "../src/resize/checkpoint";
import { applyWorkCgroup, ResizeWatcher } from "../src/resize/watcher";
import { rpcCall } from "../src/rpc";
import { FAKE_CLAUDE, FakeTransport, makeRemote, sleep, tmp, waitFor } from "./helpers";

const FIXTURES = new URL("./fixtures/", import.meta.url);
const trace = (name: string) => parseTrace(readFileSync(new URL(name, FIXTURES), "utf8"));
const GROW: ResizeConfig = { enabled: true, size: "small", min: "small", max: "default" };
const quiet = () => {};

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

async function setup(opts: { resume?: string; resize?: ResizeConfig; deltas?: number; hookWaitMs?: number } = {}) {
  const remote = makeRemote();
  const state = tmp("state-");
  const work = tmp("work-");
  const home = tmp("home-");
  const hostEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    DORK_ID: "dork_test_1",
    DORKS_WORKER_URL: "https://worker.example.com",
    BRIDGE_SECRET: "b".repeat(64),
    DORKS_STATE_DIR: state,
    DORKS_SOCK_DIR: state,
    DORKS_WORKDIR: work,
    DORKS_GIT_BASE_URL: remote.baseUrl,
    CLAUDE_BIN: FAKE_CLAUDE,
    DELTA_BATCH_MS: "20",
    DORKS_BATCH_MS: "5",
    HEARTBEAT_MS: "60000",
  };
  if (opts.resume) {
    const dir = join(home, ".claude", "projects", "-work");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${opts.resume}.jsonl`), "{}\n");
  }
  const report = join(tmp("report-"), "child.json");
  const redactor = new Redactor();
  const t = new FakeTransport();
  t.configureFrame = {
    t: "configure",
    env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-UNIT-TEST-TOKEN", FAKE_CLAUDE_REPORT: report, FAKE_CLAUDE_DELTAS: String(opts.deltas ?? 3), FAKE_CLAUDE_GAP_MS: "10" },
    ghToken: "ghs_unitTestInstallationToken",
    repo: { fullName: "acme/demo", branch: "dork/abc" },
    resumeSessionId: opts.resume ?? null,
    ...(opts.resize ? { resize: opts.resize } : {}),
  };
  const bridge = new Bridge({
    cfg: loadConfig(hostEnv),
    transport: t,
    log: makeLogger("t", redactor, quiet),
    redactor,
    baseEnv: hostEnv,
    selfCommand: [process.execPath, "unused"],
    resize: { hookWaitMs: opts.hookWaitMs ?? 3000 },
  });
  cleanup.push(() => bridge.stop(500));
  const sock = join(state, "cred.sock");
  const file = checkpointPath(state);
  // What the fake CLI recorded as written to the session (one line per turn it ran), in order.
  const written = () => {
    const dir = join(home, ".claude", "projects", "-fake");
    return existsSync(dir)
      ? readdirSync(dir).flatMap((f) =>
          readFileSync(join(dir, f), "utf8")
            .split("\n")
            .filter(Boolean)
            .map((l) => (JSON.parse(l) as { text: string }).text),
        )
      : [];
  };
  return { bridge, t, state, file, sock, report, written };
}

const configure = (t: FakeTransport) => t.emit([{ cid: "cfg1", frame: { t: "fetch_configure" } }]);
const msg = (id: string, text: string) => ({ cid: id, frame: { t: "user_message" as const, id, text } });
const cmd = (cid: string, frame: Record<string, unknown>) => ({ cid, frame }) as never;
const results = (t: FakeTransport) => t.events().flatMap((e) => ((e.raw as { type?: string; result?: string }).type === "result" ? [(e.raw as { result: string }).result] : []));
const saved: Checkpoint = { v: 1, at: Date.now(), bootId: "an-older-boot", direction: "grow", to: "default", turn: true, text: "make the build pass", step: { tool: "Bash", command: "pnpm test" } };

describe("the continuation after a resize", () => {
  it("says the machine moved, names the step to run again, and carries on", () => {
    const text = continuationPrompt({ to: "default", step: { tool: "Bash", command: "pnpm test" } });
    expect(text).toBe(
      "This machine was just moved to one with 8 GB of memory, which restarted it. Running processes, background jobs, dev servers and /tmp are gone; files on disk are kept. The command `pnpm test` had not run yet: run it again. Then carry on with what you were doing.",
    );
  });

  it("without a step, says a command may have been cut off", () => {
    const text = continuationPrompt({ to: "large" });
    expect(text).toContain("16 GB");
    expect(text).toContain("A command may have been cut off: check its result and run it again if needed.");
    expect(text).not.toContain("had not run yet");
  });

  it("repeats the request only when the session could not be resumed", () => {
    const cp = { to: "default", text: "make the build pass", step: undefined } as const;
    expect(continuationPrompt(cp)).not.toContain("make the build pass");
    expect(continuationPrompt(cp, true)).toContain("make the build pass");
  });

  it("puts a command with a backtick or a line break in a block", () => {
    const text = continuationPrompt({ to: "default", step: { tool: "Bash", command: "echo `date`\npnpm build" } });
    expect(text).toContain("```\necho `date`\npnpm build\n```");
  });

  it("keeps what a checkpoint saved and drops a file that is not one", () => {
    const dir = tmp("cp-");
    const path = checkpointPath(dir);
    writeFileSync(path, JSON.stringify(saved));
    expect(readCheckpoint(path)).toEqual(saved);
    writeFileSync(path, JSON.stringify({ ...saved, to: "huge" }));
    expect(readCheckpoint(path)).toBeNull();
    writeFileSync(path, "{nope");
    expect(readCheckpoint(path)).toBeNull();
  });
});

describe("a box that starts on the machine a resize moved it to", () => {
  it("resumes the saved session, tells the agent once before a queued message, deletes the file and does not say turn_idle", async () => {
    const s = await setup({ resume: "sess-1", resize: GROW });
    mkdirSync(s.state, { recursive: true, mode: 0o700 });
    writeFileSync(s.file, JSON.stringify(saved));
    await s.bridge.start();
    // A message was already waiting when the agent came up.
    s.t.emit([{ cid: "cfg1", frame: { t: "fetch_configure" } }, msg("m1", "and then deploy")]);
    await waitFor(() => s.t.of("ack").some((a) => a.id === "m1"), "queued message delivered");
    await waitFor(() => results(s.t).length >= 1, "a turn ended");
    const rep = JSON.parse(readFileSync(s.report, "utf8")) as { argv: string[] };
    expect(rep.argv).toEqual(expect.arrayContaining(["--resume", "sess-1"]));
    const all = results(s.t).join("\n");
    expect(all.match(/had not run yet/g)).toHaveLength(1);
    expect(all).toContain("`pnpm test`");
    expect(all.indexOf("pnpm test")).toBeLessThan(all.indexOf("and then deploy"));
    expect(existsSync(s.file)).toBe(false);
    expect(s.t.of("ready")).toHaveLength(1);
    expect(s.t.of("turn_idle")).toHaveLength(0);
  });

  it("carries the turn on from the Worker's word when the old bridge saved no checkpoint", async () => {
    const s = await setup({ resume: "sess-1", resize: { ...GROW, size: "default", carryOn: { direction: "grow", to: "default" } } });
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => results(s.t).length >= 1, "the continuation ran");
    expect(results(s.t).join("\n")).toContain("A command may have been cut off");
    expect(s.t.of("turn_idle")).toHaveLength(0);
    // A second configure in the same process (a reconnect) does not tell the agent again.
    s.t.emit([{ cid: "cfg2", frame: { t: "fetch_configure" } }]);
    await sleep(150);
    expect(
      results(s.t)
        .join("\n")
        .match(/just moved/g),
    ).toHaveLength(1);
  });

  it("ignores a checkpoint from a resize that never happened: an old file says nothing at a later start", async () => {
    const s = await setup({ resume: "sess-1", resize: GROW });
    mkdirSync(s.state, { recursive: true, mode: 0o700 });
    writeFileSync(s.file, JSON.stringify({ ...saved, at: Date.now() - 31 * 60_000 }));
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => s.t.of("turn_idle").length, "idle at ready");
    expect(existsSync(s.file)).toBe(false);
    expect(s.written()).toEqual([]);
  });

  it("deletes the file and tells the agent nothing when no turn was running", async () => {
    const s = await setup({ resume: "sess-1", resize: GROW });
    mkdirSync(s.state, { recursive: true, mode: 0o700 });
    writeFileSync(s.file, JSON.stringify({ ...saved, turn: false }));
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => s.t.of("turn_idle").length, "idle at ready");
    expect(existsSync(s.file)).toBe(false);
    expect(s.written()).toEqual([]);
  });
});

describe("a checkpoint and a restore on a bridge that stays alive", () => {
  it("holds a message that arrives after the checkpoint, unacked and unwritten, and delivers it after the restore with no continuation", async () => {
    const s = await setup({ resize: GROW });
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => s.t.of("ready").length, "ready");
    s.t.emit([cmd("ck1", { t: "checkpoint", direction: "grow", to: "default" })]);
    const done = await waitFor(() => s.t.of("checkpointed")[0], "checkpointed");
    expect(done).toEqual({ t: "checkpointed", cid: "ck1", turn: false });
    expect(s.t.of("ack").some((a) => a.id === "ck1")).toBe(true);
    const cp = readCheckpoint(s.file)!;
    expect(cp).toMatchObject({ v: 1, direction: "grow", to: "default", turn: false });
    expect(cp.bootId === null || typeof cp.bootId === "string").toBe(true);

    const held = [cmd("ck1", { t: "checkpoint", direction: "grow", to: "default" }), msg("m1", "after the checkpoint")];
    s.t.emit(held);
    await sleep(300);
    expect(s.t.of("ack").some((a) => a.id === "m1")).toBe(false);
    expect(s.written()).toEqual([]);

    s.t.emit([...held, cmd("rs1", { t: "restore", resized: false, size: "small" })]);
    await waitFor(() => s.t.of("ack").some((a) => a.id === "m1"), "held message delivered");
    expect(existsSync(s.file)).toBe(false);
    await waitFor(() => results(s.t).length, "a turn ended");
    const all = results(s.t).join("\n");
    expect(all).toContain("after the checkpoint");
    expect(all).not.toContain("just moved");
    expect(s.written().join("\n")).not.toContain("just moved");
  });

  it("saves the running turn: its text, and that a turn was running", async () => {
    const s = await setup({ resize: GROW, deltas: 200 });
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => s.t.of("ready").length, "ready");
    s.t.emit([msg("m1", "migrate the database")]);
    await waitFor(() => s.t.events().some((e) => (e.raw as { type?: string }).type === "stream_event"), "streaming");
    s.t.emit([msg("m1", "migrate the database"), cmd("ck1", { t: "checkpoint", direction: "grow", to: "default" })]);
    const done = await waitFor(() => s.t.of("checkpointed")[0], "checkpointed");
    expect(done.turn).toBe(true);
    expect(readCheckpoint(s.file)).toMatchObject({ turn: true, text: "migrate the database" });
  });
});

describe("the check before a heavy command", () => {
  const hook = (s: { sock: string }, command: string, tool = "Bash") => rpcCall(s.sock, "hook.preToolUse", { tool_name: tool, tool_input: { command }, cwd: "/" }, 10_000);
  const started = async (resize: ResizeConfig | undefined, reply: ResizeReply) => {
    const s = await setup({ resize });
    s.t.resizeReply = reply;
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => s.t.of("ready").length, "ready");
    return s;
  };

  it("asks for a bigger machine once for a heavy command, and not again while a refusal stands", async () => {
    const s = await started(GROW, { action: "refused", reason: "cooldown", retryAfterSec: 600 });
    expect(await hook(s, "pnpm test")).not.toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(await hook(s, "cd app && pnpm run build")).not.toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(s.t.resizeCalls).toEqual<ResizeRequest[]>([{ direction: "grow", reason: "heavy_step", detail: "test", minMemoryGB: 8, step: { tool: "Bash", command: "pnpm test" } }]);
  });

  it("asks nothing for a command that is not heavy, another tool, a box that may not grow or one that is big enough", async () => {
    const s = await started(GROW, { action: "refused" });
    await hook(s, "git status");
    await hook(s, "git commit -m 'fix npm test'");
    await hook(s, "pnpm test", "Edit");
    expect(s.t.resizeCalls).toEqual([]);
    for (const resize of [undefined, { ...GROW, enabled: false }, { ...GROW, size: "default" as const }, { ...GROW, max: "small" as const }]) {
      const other = await started(resize, { action: "refused" });
      await hook(other, "pnpm test");
      expect(other.t.resizeCalls, JSON.stringify(resize)).toEqual([]);
    }
  });

  it("holds the hook while the machine stops under it, saves the step, and lets the command through on a restore", async () => {
    const s = await started(GROW, { action: "resizing", to: "default" });
    let answered = false;
    const pending = hook(s, "pnpm test").then((r) => ((answered = true), r));
    await waitFor(() => s.t.resizeCalls.length, "the grow was asked for");
    await sleep(200);
    expect(answered).toBe(false);
    s.t.emit([cmd("ck1", { t: "checkpoint", direction: "grow", to: "default" })]);
    await waitFor(() => s.t.of("checkpointed")[0], "checkpointed");
    expect(readCheckpoint(s.file)?.step).toEqual({ tool: "Bash", command: "pnpm test" });
    s.t.emit([cmd("ck1", { t: "checkpoint", direction: "grow", to: "default" }), cmd("rs1", { t: "restore", resized: false, size: "small" })]);
    const reply = await pending;
    expect(reply).not.toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(existsSync(s.file)).toBe(false);
    expect(s.written()).toEqual([]); // no continuation prompt on a warm restore
  });

  it("lets the command through when the machine does not stop within the wait", async () => {
    const s = await setup({ resize: GROW, hookWaitMs: 150 });
    s.t.resizeReply = { action: "resizing" };
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => s.t.of("ready").length, "ready");
    const t0 = Date.now();
    const reply = await hook(s, "pnpm test");
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(reply).not.toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
    expect(s.t.resizeCalls).toHaveLength(1);
  });
});

describe("the memory watcher on a recorded Boat machine", () => {
  /** Feeds the recording one sample per tick, with the clock at the sample's own time. */
  function replay(samples: Sample[], reply: ResizeReply) {
    let i = 0;
    const asks: { at: number; req: ResizeRequest }[] = [];
    const watcher = new ResizeWatcher({
      config: () => GROW,
      ask: async (req) => (asks.push({ at: i, req }), reply),
      log: quiet as never,
      sampler: { read: () => samples[i]! },
      now: () => samples[i]!.t,
    });
    return {
      asks,
      async run(until = samples.length) {
        for (i = 0; i < until; i++) await watcher.tick();
      },
    };
  }

  it("asks to grow before the last sample, for low memory, and once inside the retry window", async () => {
    const samples = trace("boat-small-ramp.jsonl");
    const r = replay(samples, { action: "refused", reason: "cooldown", retryAfterSec: 3600 });
    await r.run();
    expect(r.asks.length).toBe(1);
    expect(r.asks[0]!.at).toBeLessThan(samples.length - 1);
    expect(r.asks[0]!.req).toMatchObject({ direction: "grow", reason: "low_memory" });
  });

  it("stays quiet on a machine that is already the largest it may be", async () => {
    const samples = trace("boat-small-ramp.jsonl").map((s) => ({ ...s, memTotalKb: 8_000_000 }));
    const r = replay(samples, { action: "refused" });
    await r.run();
    expect(r.asks).toEqual([]);
  });

  it("asks nothing when resize is off", async () => {
    let asked = 0;
    const w = new ResizeWatcher({ config: () => null, ask: async () => (asked++, null), log: quiet as never, sampler: { read: () => trace("boat-small-ramp.jsonl").at(-1)! } });
    expect(await w.tick()).toBeNull();
    expect(asked).toBe(0);
  });

  it("asks nothing while the worker is idle", async () => {
    const samples = trace("boat-small-ramp.jsonl");
    let i = 0;
    const asks: ResizeRequest[] = [];
    const w = new ResizeWatcher({
      config: () => GROW,
      ask: async (req) => (asks.push(req), { action: "resizing", to: "default" }),
      log: quiet as never,
      busy: () => false,
      sampler: { read: () => samples[i]! },
      now: () => samples[i]!.t,
    });
    for (i = 0; i < samples.length; i++) expect(await w.tick()).toBeNull();
    expect(asks).toEqual([]);
  });

  it("keeps host swap when user.slice has more headroom than the host (e.g. root lazyfs hydration)", () => {
    const kb = (mb: number) => mb * 1024;
    const host: Sample = {
      t: 1_000,
      memTotalKb: kb(4000),
      memAvailableKb: kb(350),
      swapTotalKb: kb(2048),
      swapFreeKb: kb(1800),
      mem: { some10: 0, some60: 0, full10: 0, full60: 0, someTotalUs: 0, fullTotalUs: 0 },
      cpu: { some10: 0, some60: 0, full10: 0, full60: 0, someTotalUs: 0, fullTotalUs: 0 },
      oomKills: 0,
      cpuBusyPct: 20,
      vcpus: 2,
    };
    const roomyCgroup = {
      memoryCurrent: String(950 * 1024 * 1024),
      memoryMax: String(3500 * 1024 * 1024),
      memoryStat: "inactive_file 0\nactive_file 0\n",
      memorySwapCurrent: "0",
      memorySwapMax: "0",
      memoryEvents: "oom_kill 0\n",
      memoryPressure: null,
      cpuPressure: null,
    };
    const hydrated = applyWorkCgroup(host, roomyCgroup, "user.slice");
    expect(hydrated.memAvailableKb).toBe(kb(350));
    expect(hydrated.swapTotalKb).toBe(kb(2048));
    expect(hydrated.swapFreeKb).toBe(kb(1800));

    const tightCgroup = { ...roomyCgroup, memoryCurrent: String(3300 * 1024 * 1024) };
    const tight = applyWorkCgroup(host, tightCgroup, "user.slice");
    expect(tight.memAvailableKb).toBe(kb(200));
    expect(tight.swapTotalKb).toBe(0);
    expect(tight.swapFreeKb).toBe(0);
  });

  it("never throws into the bridge when the sampler or the request fails", async () => {
    const w = new ResizeWatcher({
      config: () => GROW,
      ask: async () => Promise.reject(new Error("worker down")),
      log: quiet as never,
      sampler: { read: () => trace("boat-small-ramp.jsonl").at(-1)! },
    });
    w.start();
    await expect(w.tick()).resolves.toBeDefined();
    w.stop();
  });
});
