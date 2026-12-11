// Crews in cloud sessions (handlemotion/dorks docs/crew.md), end to end through the real Worker (wrangler dev --local, started here)
// with REAL s2, REAL Boat sandboxes and REAL Claude (haiku), and handlemotion/dorks's REAL bridge run here as one process per
// session (scripts/lib/cloud-e2e.mjs). A nerd is configured as a coordinator, uses its own dork_create to start a worker, the worker
// is configured as its worker and shows the nerd's first message as the nerd's, the worker's turn reaches the nerd as a report that
// wakes it, and the nerd's dork_send steers the worker; a screenshot in a worker's report loads for the nerd (#854); the worker's crew
// tools are scoped to its crew. About two cents.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/crew-e2e.mjs'
//
// Without a base snapshot, E2E_FAKE_BOAT=1 (in place of BOAT_SNAPSHOT) gives the sessions fake Boat boxes; wrangler must be on PATH.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StreamReader } from "@dorks/shared/s2Reader";
import { transcriptEvents } from "@dorks/shared/s2Records";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";

const NERD_MESSAGE = [
  "This is an automated test of your crew tools; follow it exactly and keep every message to one line.",
  'Call dork_create with title "Pong worker", no repo, and message "Reply with exactly the word PONG and nothing else. Use no tools."',
  "Then end your turn by saying: Started.",
  "When that worker's report arrives, reply with exactly: Worker said <the worker's answer>. Do nothing else.",
].join(" ");

/** A 1×1 PNG, as screenshot_share would send one. */
const PNG_1PX = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

void runE2E("crew", async (h) => {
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
  const dirs = [];
  /** A bridge of its own per session: home, state, socket and work directory. */
  const bridgeFor = (id) => {
    const dir = mkdtempSync(join(tmpdir(), "crew-e2e-"));
    dirs.push(dir);
    return h.startBridge(id, { HOME: dir, DORKS_STATE_DIR: join(dir, "state"), DORKS_SOCK_DIR: dir, DORKS_WORKDIR: join(dir, "work") });
  };
  /** A session's transcript as alice reads it. */
  const follow = (id) => {
    const items = [];
    const stop = new AbortController();
    const reader = new StreamReader({ grant: () => ok(call("POST", "/v1/realtime/orgs/" + h.org + "/sessions/" + id + "/read-token", { token: h.alice.token }), "read token") });
    void (async () => {
      for await (const item of reader.items(stop.signal)) items.push(item);
    })().catch(() => {});
    // The transcript as every reader projects it (user messages from the command records, with their `from`).
    const events = () => items.flatMap((i) => transcriptEvents(id, i));
    return { events, items, stop: () => stop.abort() };
  };
  const toolNames = (events) =>
    events()
      .filter((e) => e.type === "tool_use")
      .map((e) => e.name);
  const answers = (events) =>
    events()
      .filter((e) => e.type === "assistant_message")
      .map((e) => e.text.trim());
  let workerId = null;
  let nerdId = null;
  try {
    // --- A nerd: no repository, configured as a coordinator.
    const nerd = await h.startSession(NERD_MESSAGE, h.alice, { mode: "nerd" });
    nerdId = nerd.id;
    const cfg = (await ok(rpc(nerd.id, "configure"), "nerd configure")).result;
    assert.equal(cfg.role, "coordinator");
    assert.equal(cfg.mode, "nerd");
    assert.equal(cfg.repo, null);
    assert.equal(cfg.threads, undefined);
    check("a nerd is configured as a coordinator", { role: cfg.role, mode: cfg.mode, repo: cfg.repo });
    const nerdBridge = bridgeFor(nerd.id);
    void nerdBridge;

    // --- Its own dork_create starts a worker: a child of the nerd, its first message shown as the nerd's.
    const worker = await waitFor("the nerd's worker", async () => (await ok(call("GET", h.api("/dorks"), { token: h.alice.token }), "list")).find((d) => d.parentId === nerd.id), 300_000);
    workerId = worker.id;
    assert.ok(
      toolNames(nerd.events).some((n) => /dork_create/.test(n)),
      "the nerd called dork_create: " + toolNames(nerd.events).join(","),
    );
    check("the nerd started a worker with its own dork_create", {
      worker: worker.id,
      title: worker.title,
      parentId: worker.parentId,
      mode: worker.mode,
      tools: toolNames(nerd.events).filter((n) => /dork_/.test(n)),
    });
    const w = follow(worker.id);
    const wcfg = (await ok(rpc(worker.id, "configure"), "worker configure")).result;
    assert.equal(wcfg.role, "worker");
    check("the worker is configured as the nerd's worker", { role: wcfg.role, threads: wcfg.threads ?? null });

    // --- The worker's crew tools: its crew only, nothing a coordinator does.
    const crewList = (await ok(crew(worker.id, "dork_list"), "worker dork_list")).result;
    assert.equal(crewList.dorks[0].id, nerd.id);
    assert.equal(crewList.dorks[0].role, "coordinator");
    const refused = await crew(worker.id, "dork_create", { message: "x" });
    assert.equal(refused.status, 403);
    const peek = await crew(worker.id, "dork_read", { id: nerd.id });
    assert.equal(peek.status, 403);
    check("a worker sees its crew and cannot start or read sessions", { list: crewList.dorks.map((d) => d.role ?? "worker"), create: refused.status, read: peek.status });

    // --- The worker runs: its first message is the nerd's, and its turn reaches the nerd as a report that wakes it.
    bridgeFor(worker.id);
    const first = await waitFor("the worker's first message", async () => w.events().find((e) => e.type === "user_message"), 120_000);
    assert.equal(first.from?.id, nerd.id);
    assert.equal(first.by, undefined);
    check("the worker's first message is the nerd's", { from: first.from });
    await waitFor("the worker's answer", async () => answers(w.events).some((t) => /PONG/.test(t)), 240_000);
    const report = await waitFor("the report in the nerd's chat", async () => nerd.events().find((e) => e.type === "crew" && e.kind === "report" && e.peer?.id === worker.id), 120_000);
    check("the worker's turn reached the nerd as a report", { report: report.text.slice(0, 80), direction: report.direction });
    const said = await waitFor("the nerd's answer to the report", async () => answers(nerd.events).find((t) => /Worker said/i.test(t) && /PONG/.test(t)), 240_000);
    check("the report woke the nerd, which acted on it", { answer: said.slice(0, 80) });

    // --- The worker's status row: a note and "needs you", shown in the nerd's Sessions list.
    await ok(crew(worker.id, "status_set", { note: "Waiting on the owner", needsYou: true }), "status_set");
    const flagged = await ok(call("GET", h.api("/dorks/" + worker.id), { token: h.alice.token }), "worker view");
    assert.equal(flagged.statusNote, "Waiting on the owner");
    assert.equal(flagged.needsAttention, true);
    check("status_set shows on the worker's row", { statusNote: flagged.statusNote, needsAttention: flagged.needsAttention, attention: flagged.attention });

    // --- The nerd steers its worker: a user message from the nerd, which clears "needs you" once taken.
    const sent = (await ok(crew(nerd.id, "dork_send", { id: worker.id, text: "Now reply with exactly the word PING and nothing else." }), "dork_send")).result;
    assert.equal(sent.delivery, "message");
    const steer = await waitFor(
      "the steer in the worker's chat",
      async () =>
        w
          .events()
          .filter((e) => e.type === "user_message")
          .find((e) => /PING/.test(e.text)),
      60_000,
    );
    assert.equal(steer.from?.id, nerd.id);
    await waitFor("the worker's second answer", async () => answers(w.events).some((t) => /PING/.test(t) && !/PONG/.test(t)), 240_000);
    // "Needs you" ends when it takes the message, its note when that turn ends.
    await waitFor(
      "the worker's row cleared",
      async () => {
        const v = await ok(call("GET", h.api("/dorks/" + worker.id), { token: h.alice.token }), "worker view");
        return !v.needsAttention && !v.statusNote && v;
      },
      60_000,
    );
    await waitFor("the second report", async () => nerd.events().filter((e) => e.type === "crew" && e.kind === "report").length >= 2, 120_000);
    check("dork_send steers the worker as the nerd, and its next turn is reported", { delivery: sent.delivery, from: steer.from, reports: nerd.events().filter((e) => e.type === "crew").length });

    // --- The nerd's other tools, and the end of the worker.
    const nlist = (await ok(crew(nerd.id, "dork_list"), "nerd dork_list")).result;
    assert.deepEqual(
      nlist.dorks.map((d) => d.id),
      [worker.id],
    );
    const got = (await ok(crew(nerd.id, "dork_get", { id: worker.id }), "dork_get")).result;
    assert.match(got.dork.lastAnswer.text, /PING/);
    // worker_share: the line that attaches the worker to the nerd's message as a card.
    const shared = (await ok(crew(nerd.id, "worker_share", { id: worker.id }), "worker_share")).result;
    assert.equal(shared.markdown, "[" + shared.title + "](dorks-worker:" + worker.id + ")");

    // --- A screenshot in a worker's report (in a code block, as #854 saw it): the nerd loads it as its own copy, under an id it can forward.
    const nf = follow(nerd.id);
    const shot = (await ok(rpc(worker.id, "share_image", { data: PNG_1PX, caption: "After" }), "share_image")).result;
    await ok(
      crew(nerd.id, "dork_send", {
        id: worker.id,
        text:
          "Your screenshot's id is " +
          shot.id +
          ". Now reply with exactly three lines and nothing else, using no tools: a line of three backticks, then ![After](dorks-image:ID) with ID replaced by that id, then a line of three backticks.",
      }),
      "dork_send screenshot",
    );
    await waitFor("the third report", async () => nerd.events().filter((e) => e.type === "crew" && e.kind === "report").length >= 3, 240_000).catch((e) => {
      log(
        "worker answers: " +
          JSON.stringify(answers(w.events).slice(-3)) +
          " messages: " +
          JSON.stringify(
            w
              .events()
              .filter((x) => x.type === "user_message")
              .map((x) => x.text.slice(0, 120))
              .slice(-2),
          ),
      );
      throw e;
    });
    log("the worker answered: " + JSON.stringify(answers(w.events).at(-1)));
    const copy = await waitFor(
      "the report naming the nerd's copy",
      async () => [...JSON.stringify(nf.items).matchAll(/dorks-image:([0-9a-f]{32})/g)].map((m) => m[1]).find((id) => id !== shot.id),
      120_000,
    );
    const asNerd = (await ok(rpc(nerd.id, "get_image", { id: copy }), "nerd get_image")).result;
    const original = (await ok(rpc(nerd.id, "get_image", { id: shot.id }), "nerd get_image original")).result;
    assert.equal(asNerd?.data, PNG_1PX);
    assert.equal(original, null);
    nf.stop();
    check("a worker's screenshot reaches the nerd as an image it loads and an id it can forward", { shared: shot.id, copy, loads: !!asNerd, originalLoadsForNerd: !!original });

    // --- Quiet reports (crew.ts quietTurn): a worker turn that only handled a PR comment does not wake the nerd; its report rides along
    // with the next report that does (a milestone), as one held digest.
    const reports = () => nerd.events().filter((e) => e.type === "crew" && e.kind === "report").length;
    const nerdTurns = () => nerd.events().filter((e) => e.type === "turn_complete").length;
    const prEvent = (kinds, ask) =>
      ok(
        call("POST", "/v1/dev/runtime/orgs/" + h.org + "/sessions/" + worker.id + "/notify", {
          token: h.alice.token,
          body: { kinds, text: '<dorks-event source="github" kinds="' + kinds.join(",") + '" prs="acme/demo#7">\n' + ask + "\n</dorks-event>" },
        }),
        "dev notify " + kinds.join(","),
      );
    await waitFor("the nerd idle", async () => (await h.row(nerd.id)).state !== "working", 240_000);
    await sleep(10_000);
    const [reportsBefore, turnsBefore] = [reports(), nerdTurns()];
    await prEvent(["comment"], "A review bot commented on your PR: nothing to change. Reply with exactly the word NOTED and nothing else, using no tools.");
    await waitFor("the worker's NOTED", async () => answers(w.events).some((t) => /NOTED/.test(t)), 240_000);
    await waitFor("the quiet report's card in the nerd's chat", async () => reports() > reportsBefore, 120_000);
    await sleep(20_000);
    assert.equal(nerdTurns(), turnsBefore, "a quiet report must not wake the nerd");
    check("a worker turn that only answered a PR comment shows its card but does not wake the nerd", { cards: reports() - reportsBefore, nerdTurns: nerdTurns() - turnsBefore });
    await prEvent(["ready"], "CI passed and the PR is approved. Reply with exactly the word READY and nothing else, using no tools.");
    await waitFor("the nerd woken by the milestone", async () => nerdTurns() > turnsBefore, 300_000);
    const digest = await waitFor("the held digest in the nerd's chat", async () => /held while you were idle/.test(JSON.stringify(nerd.items)) && true, 60_000);
    check("the milestone's report wakes the nerd and carries the held report", { digest, nerdTurns: nerdTurns() - turnsBefore });
    // E2E_DUMP=<file>: the nerd's transcript items and events as read here, to look at the quiet phase afterwards.
    if (process.env.E2E_DUMP) writeFileSync(process.env.E2E_DUMP, JSON.stringify({ turnsBefore, events: nerd.events(), items: nerd.items }));

    const builds = await crew(nerd.id, "build_list");
    const repos = await crew(nerd.id, "repo_list");
    assert.equal(builds.status, 200);
    assert.equal(repos.status, 200);
    const nested = await crew(nerd.id, "dork_create", { message: "x", mode: "nerd" });
    assert.equal(nested.status, 403);
    await ok(crew(nerd.id, "dork_archive", { id: worker.id }), "dork_archive");
    await waitFor("the archived worker", async () => (await h.row(worker.id)).archived === 1, 30_000);
    // Under the live-worker cap, an archived worker comes back.
    await ok(crew(nerd.id, "dork_archive", { id: worker.id, archived: false }), "unarchive");
    await waitFor("the restored worker", async () => (await h.row(worker.id)).archived === 0, 30_000);
    const mode = await call("POST", h.api("/dorks/" + nerd.id + "/mode"), { token: h.alice.token, body: { mode: "code" } });
    assert.equal(mode.status, 400);
    check("the nerd lists, reads and archives its worker; it cannot start a nerd", {
      workers: nlist.dorks.length,
      lastAnswer: got.dork.lastAnswer.text.slice(0, 20),
      builds: builds.status,
      repos: repos.status,
      nested: nested.status,
      archived: true,
      switchToCode: mode.status,
    });
    w.stop();
  } finally {
    // Both sandboxes go with their sessions (the harness removes only the last one it started).
    for (const id of [workerId, nerdId].filter(Boolean)) await call("DELETE", h.api("/dorks/" + id), { token: h.alice.token }).catch(() => {});
    await sleep(5000);
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
    log("deleted the nerd and its worker");
  }
});
