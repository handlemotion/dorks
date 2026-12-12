// A turn that dies is never silent (handlemotion/dorks docs/turn-recovery.md), end to end through the real Worker (wrangler dev
// --local, started here) with REAL s2 and REAL Claude (haiku), and handlemotion/dorks's REAL bridge run here as a process per session
// (scripts/lib/cloud-e2e.mjs), the worker's inside a memory cgroup of its own (systemd-run --user --scope -p MemoryMax). A coordinator
// starts a worker; then, in the worker:
//   1. the agent's process is killed (kill -9) in the middle of a turn: the bridge restarts it on its session and the turn finishes;
//   2. the kernel's OOM killer kills the agent under the cgroup's limit, during a "typecheck" that eats memory: the bridge reads the
//      kernel's OOM count, says the turn ran out of memory, restarts it, and the turn finishes;
//   3. the bridge and the agent are killed together (the machine going away) and a new bridge is started, as Boat or the Worker's
//      lost-bridge check would: it finds the turn that never ended and carries it on;
//   4. the agent is killed three times in one turn: after two restarts the worker goes to error with the reason, stays in error when
//      its box is paused, its coordinator gets a report and reads the reason in dork_list, and the next message wakes it.
// The OOM victim is steered (the agent's oom_score_adj is raised first): which process the kernel picks on a real box depends on
// sizes this script does not reproduce. About four cents of Claude. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN E2E_FAKE_BOAT=1 BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/turn-death-e2e.mjs'
//
// E2E_HOLD_FILE=<path>: once the worker is in error, writes {url, token, orgId, userId, worker, nerd} there (mode 0600) and waits until
// the file is deleted, so the web app can be pointed at this Worker (MOCK_ORG_RUNTIME) and looked at.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { StreamReader } from "@dorks/shared/s2Reader";
import { transcriptEvents } from "@dorks/shared/s2Records";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";

const MEMORY_MAX = process.env.E2E_MEMORY_MAX ?? "900M";
const HOLD = process.env.E2E_HOLD_FILE;
const test = (s) => "This is an automated test; follow it exactly and keep every message to one line. " + s;
const NERD_MESSAGE = test(
  "Reply now with exactly: Ready. Use no tools. Later, when a report says one of your workers stopped with an error, reply with exactly one line: Coordinator heard: <the reason the report quotes>. Call no tools then either.",
);
const run = (command, marker) =>
  test(
    "Run this exact command once with the Bash tool, in the foreground: " +
      command +
      "   Then reply with exactly: DONE " +
      marker +
      ". If you are told the command was cut off, run it again as you are told, then give that same reply.",
  );

void runE2E("turn-death", async (h) => {
  const { log, check, call, ok, waitFor } = h;
  const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
  const rpc = (id, op, args = {}) => {
    const text = JSON.stringify({ op, args });
    const path = "/v1/bridge/" + id + "/rpc";
    const ts = Date.now();
    const proof = hmac(h.secretOf(id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
    return call("POST", path, { body: text, headers: { authorization: "DorksBridge " + ts + "." + proof } });
  };
  const crew = (id, tool, args = {}) => rpc(id, "crew", { tool, args });
  /** A session's transcript as alice reads it. */
  const follow = (id) => {
    const items = [];
    const stop = new AbortController();
    const reader = new StreamReader({ grant: () => ok(call("POST", "/v1/realtime/orgs/" + h.org + "/sessions/" + id + "/read-token", { token: h.alice.token }), "read token") });
    void (async () => {
      for await (const item of reader.items(stop.signal)) items.push(item);
    })().catch(() => {});
    return { events: () => items.flatMap((i) => transcriptEvents(id, i)), stop: () => stop.abort() };
  };
  const of = (t, type) => t.events().filter((e) => e.type === type);
  const answers = (t) => of(t, "assistant_message").map((e) => e.text.trim());

  // The worker's box: its own home and state, a fake tsc that eats memory the first time it runs, and a memory cgroup around the
  // bridge and everything it starts.
  const box = mkdtempSync(join(tmpdir(), "turn-death-e2e-"));
  const bin = join(box, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "tsc"),
    [
      "#!/bin/sh",
      "# Stands in for a typecheck that needs more memory than the machine has: it allocates until something gives, once.",
      'if [ ! -f "' + box + '/ate" ]; then',
      '  : > "' + box + '/ate"',
      "  echo 0 > /proc/$$/oom_score_adj # not the agent's raised score, which it inherited: the kernel is to pick the agent",
      "  exec node -e 'const a=[];const t=Date.now();while(Date.now()-t<90000)a.push(Buffer.alloc(32<<20,1))'",
      "fi",
      'echo "typecheck ok"',
    ].join("\n") + "\n",
  );
  chmodSync(join(bin, "tsc"), 0o755);
  // A command that takes a while (Claude Code refuses a bare `sleep N` before another command).
  writeFileSync(join(bin, "slow-check"), '#!/bin/sh\nsleep "$1"\necho "$2"\n');
  chmodSync(join(bin, "slow-check"), 0o755);
  const running = (what) => {
    try {
      return execFileSync("pgrep", ["-f", what]).toString().trim().length > 0;
    } catch {
      return false;
    }
  };
  const stopOrphans = (what) => {
    try {
      execFileSync("pkill", ["-f", what]);
    } catch {
      /* none */
    }
  };
  const state = join(box, "state");
  const bridges = [];
  let workerId = null;
  const startBridge = () => {
    const child = spawn(
      "systemd-run",
      // OOMPolicy=continue, as a box's own scopes have it: systemd leaves the survivors of an OOM kill running.
      ["--user", "--scope", "--quiet", "-p", "MemoryMax=" + MEMORY_MAX, "-p", "MemorySwapMax=0", "-p", "OOMPolicy=continue", process.execPath, resolve(process.env.BRIDGE_CLI)],
      {
        env: {
          PATH: bin + ":" + process.env.PATH,
          HOME: box,
          XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
          DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
          DORK_ID: workerId,
          BRIDGE_SECRET: h.secretOf(workerId),
          DORKS_TRANSPORT: "s2",
          DORKS_WORKER_URL: h.BASE,
          DORKS_STATE_DIR: state,
          DORKS_SOCK_DIR: box,
          DORKS_WORKDIR: join(box, "work"),
          DORKS_CLAUDE_ARGS: "--model haiku",
        },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true, // its own process group: killing the group is the machine going away
      },
    );
    const n = bridges.length + 1;
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => h.bridgeLogs.push("[worker bridge " + n + "] " + d));
    bridges.push(child);
    return child;
  };
  const killGroup = (child) => {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      /* gone */
    }
  };
  /** The agent CLI the bridge started: its child that speaks stream-json. */
  const agentPid = () => {
    try {
      return (
        Number(
          execFileSync("pgrep", ["-P", String(bridges.at(-1).pid), "-f", "stream-json"])
            .toString()
            .trim()
            .split("\n")[0],
        ) || null
      );
    } catch {
      return null;
    }
  };
  const cgroupOf = (pid) =>
    "/sys/fs/cgroup" +
    readFileSync("/proc/" + pid + "/cgroup", "utf8")
      .trim()
      .split("::")[1];
  const oomKills = (file) => Number(/^oom_kill (\d+)$/m.exec(readFileSync(file, "utf8"))?.[1] ?? 0);
  const deaths = () =>
    existsSync(join(state, "turn-deaths.jsonl"))
      ? readFileSync(join(state, "turn-deaths.jsonl"), "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const row = () => h.row(workerId);
  /** Every state the session was seen in while fn ran, in order. */
  const statesDuring = async (fn) => {
    const seen = [];
    let on = true;
    const loop = (async () => {
      while (on) {
        const s = (await row()).state;
        if (seen.at(-1) !== s) seen.push(s);
        await sleep(250);
      }
    })();
    try {
      return { result: await fn(), states: seen };
    } finally {
      on = false;
      await loop;
    }
  };
  let nerdId = null;
  let w = null;
  try {
    // --- A coordinator and its worker.
    const nerd = await h.startSession(NERD_MESSAGE, h.alice, { mode: "nerd" });
    nerdId = nerd.id;
    const nerdDir = join(box, "nerd");
    h.startBridge(nerd.id, { HOME: nerdDir, DORKS_STATE_DIR: join(nerdDir, "state"), DORKS_SOCK_DIR: nerdDir, DORKS_WORKDIR: join(nerdDir, "work") });
    await waitFor("the coordinator ready", async () => nerd.assistantText().some((t) => /Ready/.test(t)), 240_000);
    await waitFor("the coordinator idle", async () => (await h.row(nerd.id)).state === "idle", 60_000);
    const created = (await ok(crew(nerd.id, "dork_create", { title: "Typecheck worker", message: run("slow-check 25 marker-one", "marker-one") }), "dork_create")).result;
    workerId = created.id;
    w = follow(workerId);
    await waitFor("the worker's box", async () => (await row()).box_id, 120_000);
    const tools = (re) => of(w, "tool_use").filter((e) => re.test(JSON.stringify(e))).length;
    const turnsDone = () => of(w, "turn_complete").length;
    const recovered = () => of(w, "turn_recovered");
    startBridge();

    // --- 1. kill -9 of the agent in the middle of a turn.
    await waitFor("the first command running", () => tools(/slow-check 25/) >= 1 && running("slow-check 25"), 240_000);
    assert.equal((await row()).state, "working");
    const first = agentPid();
    assert.ok(first, "the agent's process");
    const one = await statesDuring(async () => {
      process.kill(first, "SIGKILL");
      log("killed the agent (pid " + first + ") mid-turn");
      const line = await waitFor("the restart's line in the chat", () => recovered()[0], 60_000);
      await waitFor("the turn finished", () => turnsDone() >= 1 && answers(w).some((t) => /DONE marker-one/.test(t)), 240_000);
      return line;
    });
    await waitFor("idle after the turn", async () => (await row()).state === "idle", 30_000);
    assert.match(one.result.message, /^The agent was killed \(SIGKILL\) while running `slow-check 25 marker-one` in the middle of the turn\. Restarted the agent and carried on \(restart 1 of 2\)\.$/);
    // working until the restarted turn's own end: never idle, sleeping or error in between
    assert.deepEqual(one.states.slice(0, -1).concat(one.states.at(-1) === "idle" ? [] : one.states.slice(-1)), ["working"], one.states.join(","));
    assert.notEqual(agentPid(), first);
    assert.equal((await row()).last_error, null);
    check("1. agent killed mid-turn: restarted on its session, the turn finished", {
      line: one.result.message,
      states: one.states,
      answer: answers(w).at(-1),
      record: deaths().map((d) => [d.action, d.death.cause, d.death.signal]),
    });

    // --- 2. the kernel's OOM killer, under the cgroup's memory limit.
    const agent = agentPid();
    const events = cgroupOf(bridges.at(-1).pid) + "/memory.events";
    const before = oomKills(events);
    writeFileSync("/proc/" + agent + "/oom_score_adj", "1000"); // the kernel picks the agent, as when it is the biggest process on the box
    const two = await statesDuring(async () => {
      await h.say(workerId, run("tsc --noEmit", "typecheck"));
      const line = await waitFor("the out-of-memory line in the chat", () => recovered()[1], 240_000);
      await waitFor("the turn finished", () => turnsDone() >= 2 && answers(w).some((t) => /DONE typecheck/.test(t)), 300_000);
      return line;
    });
    await waitFor("idle after the turn", async () => (await row()).state === "idle", 30_000);
    const killed = oomKills(events) - before;
    assert.ok(killed >= 1, "the kernel counted an OOM kill in the bridge's cgroup");
    assert.match(two.result.message, /^The worker ran out of memory during a typecheck in the middle of the turn\. Restarted the agent and carried on \(restart 1 of 2\)\.$/);
    assert.ok(!two.states.includes("error") && !two.states.includes("sleeping"), two.states.join(","));
    const oom = deaths().at(-1);
    assert.deepEqual([oom.death.cause, oom.death.signal, oom.death.kind, oom.action], ["out_of_memory", "SIGKILL", "typecheck", "retry"]);
    check("2. agent OOM-killed under a " + MEMORY_MAX + " cgroup: read from the kernel's count, restarted, the turn finished", {
      line: two.result.message,
      cgroupOomKills: killed,
      counted: oom.death.oomKills,
      states: two.states,
      answer: answers(w).at(-1),
    });

    // --- 3. the bridge and the agent die together, and a new bridge starts (Boat, or the Worker's lost-bridge check, does that).
    const three = await statesDuring(async () => {
      await h.say(workerId, run("slow-check 20 marker-three", "marker-three"));
      await waitFor("the third command running", () => tools(/slow-check 20/) >= 1 && running("slow-check 20"), 240_000);
      killGroup(bridges.at(-1));
      log("killed the bridge and everything under it");
      await sleep(3000);
      assert.equal((await row()).state, "working");
      startBridge();
      const line = await waitFor("the restart's line in the chat", () => recovered()[2], 120_000);
      await waitFor("the turn finished", () => turnsDone() >= 3 && answers(w).some((t) => /DONE marker-three/.test(t)), 240_000);
      return line;
    });
    await waitFor("idle after the turn", async () => (await row()).state === "idle", 30_000);
    assert.match(
      three.result.message,
      /^The worker's process was restarted while running `slow-check 20 marker-three` in the middle of the turn\. Restarted the agent and carried on \(restart 1 of 2\)\.$/,
    );
    assert.ok(!three.states.includes("error") && !three.states.includes("sleeping"), three.states.join(","));
    check("3. bridge and agent killed together: the next bridge carried the turn on", { line: three.result.message, states: three.states, answer: answers(w).at(-1) });

    // --- 4. a turn that keeps dying: two restarts, then an error with the reason, and a report to the coordinator.
    await h.say(workerId, run("slow-check 300 marker-four", "marker-four"));
    const restartsBefore = recovered().length;
    for (let n = 0; n < 3; n++) {
      // Each time the restarted agent runs the command again, as it is told to, and dies under it again.
      await waitFor("the fourth command running, time " + (n + 1), () => tools(/slow-check 300/) >= n + 1 && running("slow-check 300"), 240_000);
      process.kill(agentPid(), "SIGKILL");
      stopOrphans("slow-check 300"); // on a real box the OOM killer or the restart takes the command too
      log("killed the agent, time " + (n + 1));
      if (n < 2) await waitFor("restart " + (n + 1), () => recovered().length === restartsBefore + n + 1, 60_000);
    }
    const exited = await waitFor("the turn given up", () => of(w, "agent_exited")[0], 60_000);
    // The restarted agent may word the command its own way: the reason names the one it last started.
    const reason = exited.message;
    assert.match(reason, /^The turn died: the agent was killed \(SIGKILL\) while running `slow-check 300 marker-four.*`\. It was restarted twice and died again\.$/);
    const failed = await waitFor("the error state", async () => ((await row()).state === "error" ? row() : null), 30_000);
    assert.equal(failed.last_error, reason);
    // Its box is paused next. That used to turn the error into "sleeping".
    killGroup(bridges.at(-1)); // the pause stops the box's processes
    await sleep(10_000);
    const later = await row();
    assert.equal(later.state, "error", "still in error after the box paused");
    const view = await ok(call("GET", h.api("/dorks/" + workerId), { token: h.alice.token }), "worker view");
    assert.equal(view.state, "error");
    assert.equal(view.error, reason);
    check("4a. killed three times in one turn: error with the reason, which stays after the box is paused", {
      state: later.state,
      error: view.error,
      restarts: recovered().length - restartsBefore,
      record: deaths()
        .slice(-3)
        .map((d) => [d.action, d.death.attempts]),
    });

    const report = await waitFor(
      "the report in the coordinator's chat",
      async () => nerd.events().find((e) => e.type === "crew" && e.kind === "report" && e.peer?.id === workerId && /^Stopped with an error/.test(e.text)),
      120_000,
    );
    assert.equal(report.text, "Stopped with an error: " + reason);
    const heard = await waitFor("the coordinator's answer", async () => nerd.assistantText().find((t) => /Coordinator heard/i.test(t)), 240_000);
    const list = (await ok(crew(nerd.id, "dork_list"), "dork_list")).result;
    const listed = list.dorks.find((d) => d.id === workerId);
    assert.equal(listed.state, "error");
    assert.equal(listed.error, reason);
    check("4b. the coordinator was told the turn died and why, and reads it in dork_list", { report: report.text, coordinatorSaid: heard, list: { state: listed.state, error: listed.error } });

    if (HOLD) {
      writeFileSync(HOLD, JSON.stringify({ url: h.BASE, token: h.alice.token, orgId: h.org, userId: h.alice.id, worker: workerId, nerd: nerd.id }), { mode: 0o600 });
      log("holding for a look: delete " + HOLD + " to go on");
      while (existsSync(HOLD)) await sleep(1000);
    }

    // --- The next message wakes it from error: Boat starts the box's bridge again.
    await h.say(workerId, test("Reply with exactly: BACK. Use no tools."));
    await waitFor("on its way up", async () => (await row()).state !== "error", 30_000);
    startBridge();
    await waitFor("its answer", () => answers(w).some((t) => /BACK/.test(t)), 240_000);
    const back = await waitFor("idle again", async () => ((await row()).state === "idle" ? row() : null), 60_000);
    check("4c. the next message wakes it from error", { state: back.state, answer: answers(w).at(-1) });
  } finally {
    for (const b of bridges) killGroup(b);
    w?.stop();
    for (const id of [workerId, nerdId].filter(Boolean)) await call("DELETE", h.api("/dorks/" + id), { token: h.alice.token }).catch(() => {});
    await sleep(3000);
    if (HOLD) rmSync(HOLD, { force: true });
    rmSync(box, { recursive: true, force: true });
    log("deleted the coordinator and its worker");
  }
});
