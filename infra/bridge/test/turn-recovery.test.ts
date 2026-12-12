import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { turnDiedMessage, turnRecoveredMessage, type ResizeConfig, type TurnDeath } from "@dorks/shared";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { Bridge } from "../src/bridge";
import { loadConfig } from "../src/config";
import { makeLogger, Redactor } from "../src/redact";
import { checkpointPath, readCheckpoint, type Checkpoint } from "../src/resize/checkpoint";
import { rpcCall } from "../src/rpc";
import {
  deathsPath,
  diagnose,
  MAX_RECOVERIES,
  nextStep,
  readOpenTurn,
  recoveryPrompt,
  stalled,
  STALL_QUIET_MS,
  STALL_TOOL_MS,
  TurnJournal,
  turnPath,
  type OpenTurn,
  type Probes,
} from "../src/turn-recovery";
import { FAKE_CLAUDE, FakeTransport, makeRemote, sleep, tmp, waitFor } from "./helpers";

const GROW: ResizeConfig = { enabled: true, size: "small", min: "small", max: "default" };
const open = (o: Partial<OpenTurn> = {}): OpenTurn => ({ v: 1, at: 1000, bootId: "boot-a", oomKills: 4, attempts: 0, ...o });
const machine = (bootId: string | null, oomKills: number | null) => ({ bootId: () => bootId, oomKills: () => oomKills });

describe("why a turn died", () => {
  it("blames memory only when the kernel counted an OOM kill during the turn and the agent was killed", () => {
    const turn = open({ step: "cd apps/web && npx tsc --noEmit" });
    expect(diagnose(turn, { how: "exit", code: null, signal: "SIGKILL" }, machine("boot-a", 5))).toEqual({
      cause: "out_of_memory",
      signal: "SIGKILL",
      attempts: 0,
      step: "cd apps/web && npx tsc --noEmit",
      kind: "typecheck",
      oomKills: 1,
    });
    // the same kill with no OOM counted is a kill by someone else
    expect(diagnose(turn, { how: "exit", code: null, signal: "SIGKILL" }, machine("boot-a", 4))).toMatchObject({ cause: "agent_killed", signal: "SIGKILL" });
    // an OOM kill somewhere on the box does not explain an agent that exited by itself
    expect(diagnose(turn, { how: "exit", code: 1, signal: null }, machine("boot-a", 6))).toMatchObject({ cause: "agent_exited", code: 1, oomKills: 2 });
    // a shell reports a SIGKILL as 137
    expect(diagnose(turn, { how: "exit", code: 137, signal: null }, machine("boot-a", 5))).toMatchObject({ cause: "out_of_memory", signal: "SIGKILL" });
  });

  it("tells a restarted machine from a restarted bridge by the boot ID", () => {
    expect(diagnose(open(), { how: "restart" }, machine("boot-b", 0))).toEqual({ cause: "machine_restarted", attempts: 0 });
    expect(diagnose(open(), { how: "restart" }, machine("boot-a", 4))).toEqual({ cause: "bridge_restarted", attempts: 0 });
    // the bridge went with the agent in one OOM kill
    expect(diagnose(open(), { how: "restart" }, machine("boot-a", 7))).toEqual({ cause: "out_of_memory", attempts: 0, oomKills: 3 });
    // a machine with no counter and no boot ID (a Mac): the bridge restarted, nothing more is known
    expect(diagnose(open({ bootId: null, oomKills: null }), { how: "restart" }, machine(null, null))).toEqual({ cause: "bridge_restarted", attempts: 0 });
  });

  it("carries how often the turn was already restarted, and a stall is a stall", () => {
    expect(diagnose(open({ attempts: 2 }), { how: "stalled" }, machine("boot-a", 9))).toEqual({ cause: "stalled", attempts: 2, oomKills: 5 });
  });

  it("restarts a bounded number of times, and grows first only when memory did it and a bigger machine exists", () => {
    const death = (cause: TurnDeath["cause"], attempts = 0): TurnDeath => ({ cause, attempts });
    expect(MAX_RECOVERIES).toBe(2);
    expect(nextStep(death("agent_killed"), { canGrow: true })).toBe("retry");
    expect(nextStep(death("out_of_memory"), { canGrow: true })).toBe("grow");
    expect(nextStep(death("out_of_memory"), { canGrow: false })).toBe("retry");
    expect(nextStep(death("out_of_memory", 1), { canGrow: true })).toBe("grow");
    expect(nextStep(death("out_of_memory", 2), { canGrow: true })).toBe("give_up");
    expect(nextStep(death("machine_restarted", 2), { canGrow: false })).toBe("give_up");
    expect(nextStep(death("agent_exited", 0), { canGrow: false, max: 0 })).toBe("give_up");
  });

  it("takes a silent agent for hung after half an hour, three hours while a tool runs", () => {
    const at = (quietMin: number, toolsRunning: number) => stalled({ now: quietMin * 60_000, lastOutputAt: 0, toolsRunning });
    expect(STALL_QUIET_MS).toBe(30 * 60_000);
    expect(STALL_TOOL_MS).toBe(3 * 60 * 60_000);
    expect(at(29, 0)).toBe(false);
    expect(at(31, 0)).toBe(true);
    expect(at(31, 1)).toBe(false); // a long test suite is not a hang
    expect(at(181, 1)).toBe(true);
  });
});

describe("the words for a dead turn", () => {
  it("says the reason plainly, and how often it was restarted", () => {
    expect(turnDiedMessage({ cause: "out_of_memory", kind: "typecheck", attempts: 2 })).toBe("The turn died: it ran out of memory during a typecheck. It was restarted twice and died again.");
    expect(turnDiedMessage({ cause: "machine_restarted", attempts: 0 })).toBe("The turn died: the machine restarted.");
    expect(turnDiedMessage({ cause: "agent_killed", signal: "SIGKILL", step: "pnpm dev", attempts: 1 })).toBe(
      "The turn died: the agent was killed (SIGKILL) while running `pnpm dev`. It was restarted once and died again.",
    );
    expect(turnDiedMessage({ cause: "agent_exited", code: 3, attempts: 0 })).toBe("The turn died: the agent exited with code 3.");
    expect(turnDiedMessage({ cause: "stalled", attempts: 0 })).toBe("The turn died: the agent stopped responding.");
    expect(turnDiedMessage({ cause: "machine_lost", attempts: 0 })).toBe("The turn died: the machine stopped responding.");
  });

  it("says a restart carried the turn on, and where", () => {
    expect(turnRecoveredMessage({ cause: "out_of_memory", kind: "test", attempts: 0 }, 1, 2, 8)).toBe(
      "The worker ran out of memory during a test run in the middle of the turn. Moved to a machine with 8 GB and carried on (restart 1 of 2).",
    );
    expect(turnRecoveredMessage({ cause: "machine_restarted", attempts: 1 }, 2, 2)).toBe("The machine restarted in the middle of the turn. Restarted the agent and carried on (restart 2 of 2).");
  });

  it("tells the restarted agent what happened, what to run again, and repeats the request only without its session", () => {
    const turn = { text: "make the build pass", step: "npx tsc --noEmit" };
    const oom: TurnDeath = { cause: "out_of_memory", kind: "typecheck", attempts: 0 };
    expect(recoveryPrompt(turn, oom)).toBe(
      "This machine ran out of memory during a typecheck in the middle of your turn, and you were restarted. Running processes, background jobs and dev servers are gone; files on disk are kept. The command `npx tsc --noEmit` was cut off: run it again by itself, with nothing heavy beside it. Then carry on with what you were doing.",
    );
    const grown = recoveryPrompt(turn, oom, { grewToGB: 8 });
    expect(grown).toContain("you were restarted on a machine with 8 GB of memory");
    expect(grown).toContain("check its result and run it again if needed");
    expect(recoveryPrompt(turn, oom)).not.toContain("make the build pass");
    expect(recoveryPrompt(turn, oom, { includeText: true })).toContain("The request you were working on:\n\nmake the build pass");
    expect(recoveryPrompt({}, { cause: "machine_restarted", attempts: 0 })).toBe(
      "The machine restarted in the middle of your turn, and you were restarted. Running processes, background jobs and dev servers are gone; files on disk are kept. A command may have been cut off: check its result and run it again if needed. Then carry on with what you were doing.",
    );
  });
});

describe("the file about the running turn", () => {
  it("is on disk from the turn's start to its end, with the session, the last command and the restarts", () => {
    const file = turnPath(tmp("turn-"));
    let ooms = 2;
    const probes: Probes = { bootId: () => "boot-a", oomKills: () => ooms, now: () => 5000 };
    const j = new TurnJournal(file, probes);
    expect(readOpenTurn(file)).toBeNull();
    j.open({ text: "fix the bug" });
    j.open({ text: "a message steered into the turn", sessionId: "sess-1" }); // the turn stays the first one's
    j.step("pnpm test");
    expect(readOpenTurn(file)).toEqual({ v: 1, at: 5000, bootId: "boot-a", oomKills: 2, attempts: 0, text: "fix the bug", sessionId: "sess-1", step: "pnpm test" });
    ooms = 3;
    const next = j.retry({ cause: "out_of_memory", attempts: 0 });
    expect(next).toMatchObject({ attempts: 1, oomKills: 3, death: { cause: "out_of_memory" } }); // the next death is judged from here
    expect(readOpenTurn(file)?.attempts).toBe(1);
    j.close();
    expect(existsSync(file)).toBe(false);
    expect(j.current).toBeNull();
  });

  it("ignores a file it did not write", () => {
    const file = turnPath(tmp("turn-"));
    for (const junk of ["", "not json", "null", JSON.stringify({ v: 2, at: 1, attempts: 0 }), JSON.stringify({ v: 1, attempts: "many" })]) {
      writeFileSync(file, junk);
      expect(readOpenTurn(file), junk).toBeNull();
    }
  });
});

// ---------------------------------------------------------------- the bridge, with the fake CLI

let cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of cleanup.splice(0)) await c();
});

interface Opts {
  resume?: string;
  resize?: ResizeConfig;
  env?: Record<string, string>;
  /** What the Worker's configure says about the session: a turn is running. */
  working?: boolean;
  /** Files in the state directory before the bridge starts: what the last process left. */
  left?: { turn?: OpenTurn; checkpoint?: Checkpoint };
  probes?: Partial<Probes>;
  recovery?: { max?: number; quietMs?: number; toolMs?: number; checkMs?: number; growWaitMs?: number };
}

async function setup(opts: Opts = {}) {
  const remote = makeRemote();
  const state = tmp("state-");
  const home = tmp("home-");
  const hostEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    DORK_ID: "dork_test_1",
    DORKS_WORKER_URL: "https://worker.example.com",
    BRIDGE_SECRET: "b".repeat(64),
    DORKS_STATE_DIR: state,
    DORKS_SOCK_DIR: state,
    DORKS_WORKDIR: tmp("work-"),
    DORKS_GIT_BASE_URL: remote.baseUrl,
    CLAUDE_BIN: FAKE_CLAUDE,
    DELTA_BATCH_MS: "20",
    DORKS_BATCH_MS: "5",
    HEARTBEAT_MS: "60000",
  };
  if (opts.resume) {
    const dir = join(home, ".claude", "projects", "-work");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, opts.resume + ".jsonl"), "{}\n");
  }
  mkdirSync(state, { recursive: true, mode: 0o700 });
  if (opts.left?.turn) writeFileSync(turnPath(state), JSON.stringify(opts.left.turn));
  if (opts.left?.checkpoint) writeFileSync(checkpointPath(state), JSON.stringify(opts.left.checkpoint));
  const report = join(tmp("report-"), "child.json");
  const redactor = new Redactor();
  const logs: string[] = [];
  const t = new FakeTransport();
  t.configureFrame = {
    t: "configure",
    env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-UNIT-TEST-TOKEN", FAKE_CLAUDE_REPORT: report, FAKE_CLAUDE_DELTAS: "3", FAKE_CLAUDE_GAP_MS: "10", ...opts.env },
    ghToken: "ghs_unitTestInstallationToken",
    repo: { fullName: "acme/demo", branch: "dork/abc" },
    resumeSessionId: opts.resume ?? null,
    ...(opts.resize ? { resize: opts.resize } : {}),
    ...(opts.working !== undefined ? { working: opts.working } : {}),
  };
  const probes: Probes = { bootId: () => "boot-a", oomKills: () => 0, now: () => Date.now(), ...opts.probes };
  const bridge = new Bridge({
    cfg: loadConfig(hostEnv),
    transport: t,
    log: makeLogger("t", redactor, (l) => logs.push(l)),
    redactor,
    baseEnv: hostEnv,
    selfCommand: [process.execPath, "unused"],
    resize: { hookWaitMs: 3000 },
    recovery: { probes, ...opts.recovery },
  });
  cleanup.push(() => bridge.stop(500));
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
  const child = () =>
    waitFor(() => existsSync(report) && readFileSync(report, "utf8").endsWith("}") && (JSON.parse(readFileSync(report, "utf8")) as { argv: string[]; pid: number }), "the agent's process");
  const deaths = () =>
    existsSync(deathsPath(state))
      ? readFileSync(deathsPath(state), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l) as { at: number; action: string; death: TurnDeath; bootId: string | null; sessionId?: string })
      : [];
  return { bridge, t, state, home, turnFile: turnPath(state), checkpointFile: checkpointPath(state), sock: join(state, "cred.sock"), written, child, deaths, logs };
}

const configure = (t: FakeTransport) => t.emit([{ cid: "cfg1", frame: { t: "fetch_configure" } }]);
const msg = (id: string, text: string) => ({ cid: id, frame: { t: "user_message" as const, id, text } });
const cmd = (cid: string, frame: Record<string, unknown>) => ({ cid, frame }) as never;
const results = (t: FakeTransport) => t.events().flatMap((e) => ((e.raw as { type?: string; result?: string }).type === "result" ? [(e.raw as { result: string }).result] : []));
const ready = async (opts: Opts = {}) => {
  const s = await setup(opts);
  await s.bridge.start();
  configure(s.t);
  await waitFor(() => s.t.of("ready").length, "ready");
  return s;
};

describe("an agent that dies in the middle of a turn", () => {
  it("is restarted on its session and told to carry on: the turn ends, and nothing says the worker is idle in between", async () => {
    const s = await ready();
    const first = await s.child();
    s.t.emit([msg("m1", "die")]);
    const recovered = await waitFor(() => s.t.of("turn_recovered")[0], "the restart");
    expect(recovered).toEqual({ t: "turn_recovered", death: { cause: "agent_killed", signal: "SIGKILL", attempts: 0 }, attempt: 1, max: 2 });
    await waitFor(() => results(s.t).length, "the carried-on turn ended");
    expect(results(s.t)[0]).toContain("The agent was killed (SIGKILL) in the middle of your turn, and you were restarted.");
    expect(results(s.t)[0]).not.toContain("The request you were working on"); // its session is on disk: it remembers
    const second = await s.child();
    expect(second.pid).not.toBe(first.pid);
    expect(second.argv).toContain("--resume");
    expect(s.t.of("agent_exited")).toEqual([]);
    // the Worker hears no turn end between the death and the restarted turn's own end
    const frames = s.t.frames.map((f) => f.t);
    expect(frames.slice(frames.indexOf("turn_recovered")).filter((f) => f === "ready")).toHaveLength(1);
    expect(frames.slice(frames.indexOf("turn_recovered"), frames.lastIndexOf("ready") + 2)).not.toContain("turn_idle");
    await waitFor(() => !existsSync(s.turnFile), "the turn's file is gone once it ended");
    // the box keeps the record, with no message text in it
    expect(s.deaths()).toMatchObject([{ action: "retry", bootId: "boot-a", death: { cause: "agent_killed", signal: "SIGKILL", attempts: 0 } }]);
    expect(s.logs.join("\n")).toContain("turn died: agent_killed SIGKILL");
  });

  it("keeps a file about the turn while it runs, with the command it last started", async () => {
    const s = await ready();
    s.t.emit([msg("m1", "hang")]);
    await waitFor(() => readOpenTurn(s.turnFile)?.sessionId, "the turn's file");
    await rpcCall(s.sock, "hook.preToolUse", { tool_name: "Bash", tool_input: { command: "npx tsc --noEmit" }, cwd: "/" }, 10_000);
    expect(readOpenTurn(s.turnFile)).toMatchObject({ v: 1, text: "hang", step: "npx tsc --noEmit", attempts: 0, bootId: "boot-a", oomKills: 0 });
  });

  it("is restarted twice when it keeps dying, then reported with the reason and the exit signal", async () => {
    const s = await ready({ env: { FAKE_CLAUDE_DIE: "always" } });
    s.t.emit([msg("m1", "run the tests")]);
    const exited = await waitFor(() => s.t.of("agent_exited")[0], "the turn was given up");
    expect(exited).toMatchObject({ signal: "SIGKILL", death: { cause: "agent_killed", signal: "SIGKILL", attempts: 2 } });
    expect(turnDiedMessage(exited.death!)).toBe("The turn died: the agent was killed (SIGKILL). It was restarted twice and died again.");
    expect(s.t.of("turn_recovered").map((f) => f.attempt)).toEqual([1, 2]);
    expect(existsSync(s.turnFile)).toBe(false);
    expect(s.deaths().map((d) => [d.action, d.death.attempts])).toEqual([
      ["retry", 0],
      ["retry", 1],
      ["give_up", 2],
    ]);
    // The session is failed, not dead for good: the next configure (the user's next message) starts an agent again.
    s.t.configureFrame = { ...s.t.configureFrame!, env: { ...s.t.configureFrame!.env, FAKE_CLAUDE_DIE: "" } };
    s.t.emit([{ cid: "cfg2", frame: { t: "fetch_configure" } }, msg("m2", "try again")]);
    await waitFor(() => results(s.t).some((r) => r.includes("try again")), "the next message runs");
  });

  it("repeats the request when the session cannot be resumed", async () => {
    const s = await ready();
    s.t.emit([msg("m1", "hang")]);
    await waitFor(() => readOpenTurn(s.turnFile)?.sessionId, "the turn's file");
    const { pid } = await s.child();
    rmSync(join(s.home, ".claude", "projects", "-fake"), { recursive: true, force: true }); // its transcript is gone from the disk
    process.kill(pid, "SIGKILL");
    await waitFor(() => results(s.t).length, "the carried-on turn ended");
    expect(results(s.t)[0]).toContain("The request you were working on:\n\nhang");
    expect((await s.child()).argv).not.toContain("--resume");
  });
});

describe("a turn that died of memory", () => {
  it("asks for a bigger machine before restarting, saves the turn for it, and stays working meanwhile", async () => {
    let ooms = 0;
    const s = await ready({ resize: GROW, probes: { oomKills: () => ooms }, recovery: { growWaitMs: 60_000 } });
    s.t.resizeReply = { action: "resizing", to: "default" };
    s.t.emit([msg("m1", "hang")]);
    await waitFor(() => readOpenTurn(s.turnFile)?.sessionId, "the turn's file");
    await rpcCall(s.sock, "hook.preToolUse", { tool_name: "Edit", tool_input: {}, cwd: "/" }, 10_000);
    const { pid } = await s.child();
    ooms = 1; // the kernel's OOM killer ran…
    process.kill(pid, "SIGKILL"); // …and took the agent
    await waitFor(() => s.t.resizeCalls.length, "the grow was asked for");
    expect(s.t.resizeCalls).toEqual([{ direction: "grow", reason: "oom_kill", urgent: true }]);
    await sleep(150);
    expect(s.t.of("turn_recovered")).toEqual([]); // not restarted here: this machine would kill it again
    expect(s.t.of("agent_exited")).toEqual([]);
    expect(readOpenTurn(s.turnFile)).toMatchObject({ attempts: 1, death: { cause: "out_of_memory", signal: "SIGKILL", oomKills: 1 } });
    // the Worker's checkpoint finds a turn to carry across, though no agent is running
    s.t.emit([cmd("ck1", { t: "checkpoint", direction: "grow", to: "default" })]);
    const done = await waitFor(() => s.t.of("checkpointed")[0], "checkpointed");
    expect(done.turn).toBe(true);
    expect(readCheckpoint(s.checkpointFile)).toMatchObject({ turn: true, text: "hang" });
  });

  it("carries on on the bigger machine, saying so and counting the restart", async () => {
    const death: TurnDeath = { cause: "out_of_memory", signal: "SIGKILL", kind: "typecheck", step: "npx tsc --noEmit", oomKills: 1, attempts: 0 };
    const s = await setup({
      resume: "sess-1",
      resize: { ...GROW, size: "default" },
      working: true,
      probes: { bootId: () => "boot-b" },
      left: {
        turn: open({ attempts: 1, death, text: "make the build pass", step: "npx tsc --noEmit", sessionId: "sess-1" }),
        checkpoint: { v: 1, at: Date.now(), bootId: "boot-a", direction: "grow", to: "default", turn: true, text: "make the build pass" },
      },
    });
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => results(s.t).length, "the continuation ran");
    expect(s.t.of("turn_recovered")).toEqual([{ t: "turn_recovered", death, attempt: 1, max: 2, grewToGB: 8 }]);
    expect(results(s.t)[0]).toContain("This machine ran out of memory during a typecheck in the middle of your turn, and you were restarted on a machine with 8 GB of memory.");
    expect(results(s.t)[0]).toContain("The command `npx tsc --noEmit` was cut off: check its result and run it again if needed.");
    expect(results(s.t)[0]).not.toContain("just moved"); // one note, not the resize's as well
    expect(s.t.of("turn_idle")).toEqual([]);
    expect(existsSync(s.checkpointFile)).toBe(false);
  });

  it("restarts in place when no bigger machine comes: refused, or promised and never delivered", async () => {
    for (const reply of [
      { action: "refused", reason: "at_max" },
      { action: "resizing", to: "default" },
    ] as const) {
      let ooms = 0;
      const s = await ready({ resize: GROW, probes: { oomKills: () => ooms }, recovery: { growWaitMs: 200 } });
      s.t.resizeReply = reply;
      s.t.emit([msg("m1", "hang")]);
      await waitFor(() => readOpenTurn(s.turnFile)?.sessionId, "the turn's file");
      await rpcCall(s.sock, "hook.preToolUse", { tool_name: "Bash", tool_input: { command: "echo ok" }, cwd: "/" }, 10_000);
      const { pid } = await s.child();
      ooms = 1;
      process.kill(pid, "SIGKILL");
      const recovered = await waitFor(() => s.t.of("turn_recovered")[0], "restarted in place: " + reply.action);
      expect(recovered).toMatchObject({ attempt: 1, death: { cause: "out_of_memory", oomKills: 1 } });
      expect(recovered.grewToGB).toBeUndefined();
      await waitFor(() => results(s.t).length, "the carried-on turn ended");
      expect(results(s.t)[0]).toContain("The command `echo ok` was cut off: run it again by itself, with nothing heavy beside it.");
    }
  });

  it("does not ask to grow on a box that may not", async () => {
    let ooms = 0;
    const s = await ready({ resize: { ...GROW, enabled: false }, probes: { oomKills: () => ooms } });
    s.t.emit([msg("m1", "hang")]);
    await waitFor(() => readOpenTurn(s.turnFile)?.sessionId, "the turn's file");
    const { pid } = await s.child();
    ooms = 1;
    process.kill(pid, "SIGKILL");
    await waitFor(() => s.t.of("turn_recovered")[0], "restarted in place");
    expect(s.t.resizeCalls).toEqual([]);
  });
});

describe("a bridge that starts and finds a turn that never ended", () => {
  const left = open({ text: "ship it", sessionId: "sess-1", step: "pnpm install" });

  it("carries it on when the Worker still holds the worker as mid-turn: the machine restarted", async () => {
    const s = await setup({ resume: "sess-1", working: true, probes: { bootId: () => "boot-b" }, left: { turn: left } });
    await s.bridge.start();
    configure(s.t);
    await waitFor(() => results(s.t).length, "the carried-on turn ended");
    expect(s.t.of("turn_recovered")).toEqual([{ t: "turn_recovered", death: { cause: "machine_restarted", attempts: 0, step: "pnpm install", kind: "install" }, attempt: 1, max: 2 }]);
    expect(results(s.t)[0]).toContain("The machine restarted during an install in the middle of your turn, and you were restarted.");
    expect((await s.child()).argv).toEqual(expect.arrayContaining(["--resume", "sess-1"]));
    expect(s.t.of("turn_idle")).toEqual([]); // never the idle that used to put the worker to sleep
    expect(s.deaths()).toMatchObject([{ action: "retry", bootId: "boot-b", sessionId: "sess-1" }]);
  });

  it("says the bridge was restarted when the boot is the same", async () => {
    const s = await setup({ resume: "sess-1", working: true, left: { turn: left } });
    await s.bridge.start();
    configure(s.t);
    const recovered = await waitFor(() => s.t.of("turn_recovered")[0], "the restart");
    expect(recovered.death.cause).toBe("bridge_restarted");
  });

  it("gives up at once when the turn was already restarted twice, and starts no agent for it", async () => {
    const s = await setup({ resume: "sess-1", working: true, probes: { bootId: () => "boot-b" }, left: { turn: { ...left, attempts: 2 } } });
    await s.bridge.start();
    configure(s.t);
    const exited = await waitFor(() => s.t.of("agent_exited")[0], "given up");
    expect(exited.death).toMatchObject({ cause: "machine_restarted", attempts: 2 });
    expect(s.t.of("ack").map((a) => a.id)).toContain("cfg1");
    expect(s.t.of("ready")).toEqual([]);
    expect(s.written()).toEqual([]);
    expect(existsSync(s.turnFile)).toBe(false);
  });

  it("drops it when the worker is not mid-turn: it was stopped on purpose, or the turn's end was heard", async () => {
    for (const working of [false, undefined]) {
      const s = await setup({ resume: "sess-1", working, left: { turn: left } });
      await s.bridge.start();
      configure(s.t);
      await waitFor(() => s.t.of("turn_idle").length, "idle at ready");
      expect(s.t.of("turn_recovered")).toEqual([]);
      expect(existsSync(s.turnFile)).toBe(false);
      expect(s.written()).toEqual([]);
    }
  });

  it("takes the Worker's word when the last bridge left no file", async () => {
    const s = await setup({ resume: "sess-1", working: true });
    await s.bridge.start();
    configure(s.t);
    const recovered = await waitFor(() => s.t.of("turn_recovered")[0], "the restart");
    expect(recovered).toMatchObject({ attempt: 1, death: { cause: "bridge_restarted", attempts: 0 } });
    await waitFor(() => results(s.t).length, "the carried-on turn ended");
    // a second configure in the same process (a reconnect) is no restart
    s.t.emit([{ cid: "cfg2", frame: { t: "fetch_configure" } }]);
    await sleep(200);
    expect(s.t.of("turn_recovered")).toHaveLength(1);
  });
});

describe("an agent that stops writing", () => {
  it("is stopped and its turn restarted", async () => {
    const s = await ready({ recovery: { quietMs: 250, toolMs: 60_000, checkMs: 40 } });
    s.t.emit([msg("m1", "hang")]);
    const recovered = await waitFor(() => s.t.of("turn_recovered")[0], "the restart", 15_000);
    expect(recovered.death).toEqual({ cause: "stalled", attempts: 0 });
    await waitFor(() => results(s.t).length, "the carried-on turn ended");
    expect(results(s.t)[0]).toContain("The agent stopped responding in the middle of your turn");
  }, 20_000);

  it("is left alone while it works, and between turns", async () => {
    const s = await ready({ recovery: { quietMs: 400, checkMs: 40 } });
    s.t.emit([msg("m1", "a normal turn")]);
    await waitFor(() => results(s.t).length, "the turn ended");
    await sleep(700); // idle for longer than the limit
    expect(s.t.of("turn_recovered")).toEqual([]);
    expect(s.t.of("agent_exited")).toEqual([]);
    expect(existsSync(s.turnFile)).toBe(false);
  });
});
