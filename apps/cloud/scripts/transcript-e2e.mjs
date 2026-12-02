// A cloud session's transcript as the app reads it (src/runtime/events.ts), through a REAL cloud session (scripts/lib/cloud-e2e.mjs:
// real s2, Boat, Claude and handlemotion/dorks's bridge, which must have the `{t: "note"}` command: BRIDGE_CLI from dorks with it):
// people's messages (their command echoes, with who wrote them), the agent's events, a secure-input card and the build cards (the
// agent's machine draft, the owner's decision) as note records, all in GET /api/dorks/:id/events with the numbering the app's live
// s2 read uses; the Worker's own message to the agent stays out. HOLD=1 keeps the session up after the checks (LIVE_OUT_FILE gets
// what handlemotion/dorks's mock server or apps/server need to show it, LIVE_STOP_FILE ends it) for screenshots of the app.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/transcript-e2e.mjs'
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";

await runE2E("transcript", async (h) => {
  const { call, ok, check, alice, bob, mallory, api } = h;
  const s = await h.startSession("Reply with exactly one word: ready");
  h.startBridge(s.id);
  await h.waitFor("the first answer", () => s.assistantText().some((t) => /ready/i.test(t)), 180_000);
  await h.waitFor("idle", async () => (await h.row(s.id)).state === "idle", 60_000);
  const events = async (q = "") => ok(call("GET", api(`/dorks/${s.id}/events${q}`), { token: bob.token }), "events");

  const first = await events();
  const types = first.events.map((e) => e.type);
  const msg = first.events.find((e) => e.type === "user_message");
  assert.deepEqual([msg?.text, msg?.by?.name], ["Reply with exactly one word: ready", "alice"], "the first message, from its echo, with who wrote it");
  assert.ok(types.includes("assistant_message") && types.includes("turn_complete"), types.join(","));
  assert.ok(
    first.events.every((e, i) => i === 0 || e.seq < first.events[i - 1].seq),
    "newest first",
  );
  assert.ok(first.events.every((e) => e.dorkId === s.id && typeof e.ts === "number"));
  const older = await events(`?before=${first.events[1].seq}&limit=1`);
  const newer = await events(`?after=${first.events.at(-1).seq}&limit=100`);
  assert.deepEqual(
    older.events.map((e) => e.seq),
    [first.events[2].seq],
  );
  assert.deepEqual(
    newer.events.map((e) => e.seq),
    first.events
      .slice(0, -1)
      .map((e) => e.seq)
      .reverse(),
  );
  assert.equal((await call("GET", api(`/dorks/${s.id}/events`), { token: mallory.token })).status, 404);
  check("REST transcript: the first message (alice), the agent's events, newest first; before/after pages line up; outsider 404", { types, seqs: first.events.map((e) => e.seq) });

  await h.say(s.id, 'Use your input_request tool to ask me for one value: name API_KEY, label "API key", kind secret, title "Deploy key". Do not wait for it; reply asked.', bob);
  const card = await h.waitFor("the input card", async () => (await events()).events.find((e) => e.type === "input_request"), 180_000);
  check("secure-input card (a note record) in the transcript", { title: card.title, fields: card.fields?.map((f) => f.name) });
  // The starter dismisses it, so the agent stops waiting; the dismissal is a card too.
  const pending = await h.waitFor("the pending input", async () => (await ok(call("GET", api(`/dorks/${s.id}/inputs`), { token: alice.token }), "inputs")).inputs?.[0], 60_000);
  await ok(call("POST", api(`/dorks/${s.id}/inputs/${pending.requestId}`), { token: alice.token, body: { dismiss: true } }), "dismiss");
  const response = await h.waitFor("the dismissal card", async () => (await events()).events.find((e) => e.type === "input_response"), 120_000);
  check("dismissed by the starter: its card too", { status: response.status });
  await h.waitFor("idle", async () => (await h.row(s.id)).state === "idle", 180_000);

  await h.say(
    s.id,
    'Propose a machine for this session: use machine_draft with machineType small and the setup script "sudo apt-get install -y jq", then submit it with machine_submit and the note "adds jq". Do not start a run. Reply done when submitted.',
  );
  const draft = await h.waitFor("the build draft card", async () => (await events()).events.find((e) => e.type === "build_draft"), 240_000);
  assert.equal(draft.note, "adds jq");
  assert.ok(draft.changes, "what the draft changes, as submitted");
  await h.waitFor("idle", async () => (await h.row(s.id)).state === "idle", 120_000);
  const builds = await ok(call("GET", api("/builds"), { token: alice.token }), "builds");
  const b = builds.find((x) => x.id === draft.buildId);
  const d = b.drafts.find((x) => x.id === draft.draftId);
  await ok(call("POST", api(`/builds/${b.id}/drafts/${d.id}/approve`), { token: alice.token, body: { reviewed: d.updatedAt, run: false } }), "approve");
  const decision = await h.waitFor("the decision card", async () => (await events()).events.find((e) => e.type === "build_decision"), 120_000);
  assert.deepEqual([decision.draftId, decision.approved], [draft.draftId, true]);
  await sleep(3000);
  const all = (await events("?limit=500")).events;
  const messages = all.filter((e) => e.type === "user_message").map((e) => [e.by?.name ?? null, e.text.slice(0, 40)]);
  assert.ok(!all.some((e) => e.type === "user_message" && e.text.includes("dorks-event")), "the Worker's message to the agent stays out of the transcript");
  check("build cards: the agent's draft (with its changes) and the owner's approval; people's messages only", {
    draft: { buildName: draft.buildName, note: draft.note, setup: draft.changes?.setupScript ? "changed" : "?" },
    decision: { approved: decision.approved },
    messages,
  });

  if (process.env.HOLD === "1") {
    const out = process.env.LIVE_OUT_FILE ?? "/tmp/live-out.json";
    writeFileSync(out, JSON.stringify({ sessionId: s.id, runtime: { url: h.BASE, token: bob.token, userId: bob.id, orgId: h.org, name: "Cloud team" }, alice: alice.token }));
    h.log(`holding for screenshots: ${out}`);
    const stop = process.env.LIVE_STOP_FILE ?? "/tmp/live-stop";
    while (!existsSync(stop)) await sleep(1000);
  }
});
