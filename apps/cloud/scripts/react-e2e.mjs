// A dork's acknowledgements (@dorks/shared dorkVoice.ts DORK_TEXTING, ackReason; infra/bridge guidance.ts and the Stop hook), end to end
// through the real Worker (wrangler dev --local, started here) with REAL s2, the REAL bridge run here as one process per session
// (scripts/lib/cloud-e2e.mjs) and REAL Claude. The owner thanks their nerd: it reacts and sends nothing. Then they ask it to pass a
// message to a worker: it forwards their words (dork_forward), reacts, and again sends no "Sent to the worker." A few cents.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN E2E_FAKE_BOAT=1 BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/react-e2e.mjs'
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ackReason } from "@dorks/shared/dorkVoice";
import { StreamReader } from "@dorks/shared/s2Reader";
import { transcriptEvents } from "@dorks/shared/s2Records";
import { runE2E } from "./lib/cloud-e2e.mjs";

void runE2E("react", async (h) => {
  const { check, call, ok, waitFor } = h;
  const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
  const rpc = (id, op, args = {}) => {
    const text = JSON.stringify({ op, args });
    const path = "/v1/bridge/" + id + "/rpc";
    const ts = Date.now();
    const proof = hmac(h.secretOf(id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
    return call("POST", path, { body: text, headers: { authorization: "DorksBridge " + ts + "." + proof } });
  };
  // The nerd runs on a model dorks run on (E2E_NERD_MODEL, sonnet); the worker stays on haiku.
  const bridgeFor = (id, model = "haiku") => {
    const dir = mkdtempSync(join(tmpdir(), "react-e2e-"));
    return h.startBridge(id, { HOME: dir, DORKS_STATE_DIR: join(dir, "state"), DORKS_SOCK_DIR: dir, DORKS_WORKDIR: join(dir, "work"), DORKS_CLAUDE_ARGS: "--model " + model });
  };
  const follow = (id) => {
    const items = [];
    const reader = new StreamReader({ grant: () => ok(call("POST", "/v1/realtime/orgs/" + h.org + "/sessions/" + id + "/read-token", { token: h.alice.token }), "read token") });
    void (async () => {
      for await (const item of reader.items(new AbortController().signal)) items.push(item);
    })().catch(() => {});
    return () => items.flatMap((i) => transcriptEvents(id, i));
  };
  /** What the nerd wrote after the owner's message (seq), once its turn ended: every text but (pass). */
  const turnAfter = async (events, seq, what) => {
    await waitFor(what, async () => events().some((e) => e.type === "turn_complete" && e.seq > seq), 240_000);
    // The Stop hook may send a reply back once: let the rewrite land.
    await new Promise((r) => setTimeout(r, 5000));
    const turn = events().filter((e) => e.seq > seq);
    h.log(
      "the nerd's turn: " +
        JSON.stringify(
          turn
            .filter((e) => /assistant_message|tool_use|tool_result|message_/.test(e.type))
            .map((e) =>
              e.type === "assistant_message"
                ? "said " + e.text.slice(0, 200)
                : e.type === "tool_use"
                  ? "called " + e.name + " " + JSON.stringify(e.input ?? {}).slice(0, 200)
                  : e.type === "tool_result"
                    ? "result " + String(e.preview ?? "").slice(0, 200)
                    : e.type,
            ),
        ),
    );
    return turn
      .filter((e) => e.type === "assistant_message")
      .map((e) => e.text.trim())
      .filter((t) => t && t !== "(pass)");
  };
  const reactionOn = (events, seq) => events().find((e) => e.type === "message_reaction" && e.messageSeq === seq);

  // --- The owner thanks their nerd: a reaction, no message.
  const nerd = await h.startSession("Thanks, that's all I needed for today!", h.alice, { mode: "nerd" });
  const nerdEvents = follow(nerd.id);
  bridgeFor(nerd.id, process.env.E2E_NERD_MODEL ?? "sonnet");
  const thanks = await waitFor("the owner's thanks in the nerd's chat", async () => nerdEvents().find((e) => e.type === "user_message" && !e.from), 180_000);
  const said = await turnAfter(nerdEvents, thanks.seq, "the nerd's turn on the thanks");
  const heart = await waitFor("a reaction on the thanks", async () => reactionOn(nerdEvents, thanks.seq), 30_000);
  assert.deepEqual(said, [], "a thanks gets a reaction and (pass), no message: " + JSON.stringify(said));
  check("a thanks gets a reaction and no message", { emoji: heart.emoji });

  // --- A worker the nerd runs (started here so the test pays for one model call less).
  const worker = (
    await ok(
      rpc(nerd.id, "crew", { tool: "dork_create", args: { target: "none", title: "Pay button label", message: "Automated test: reply to every message with one word: received. Use no tools." } }),
      "worker",
    )
  ).result;
  bridgeFor(worker.id);
  const workerEvents = follow(worker.id);
  await waitFor("the worker's first turn", async () => workerEvents().some((e) => e.type === "turn_complete"), 180_000);
  // Its report wakes the nerd: let that turn end, so the owner's ask starts a turn of its own.
  const before = Math.max(
    0,
    ...nerdEvents()
      .filter((e) => e.type === "turn_complete")
      .map((e) => e.seq),
  );
  await waitFor("the nerd's turn on the worker's report", async () => nerdEvents().some((e) => e.type === "turn_complete" && e.seq > before), 180_000);
  await new Promise((r) => setTimeout(r, 3000));

  // --- The owner asks to pass something on: forwarded as they wrote it, a reaction, no "Sent to the worker."
  const ask = "Pass this to the Pay button label worker (id " + worker.id + "): the button should say Pay now, not Pay.";
  await ok(call("POST", h.api("/dorks/" + nerd.id + "/messages"), { token: h.alice.token, body: { text: ask } }), "ask");
  const asked = await waitFor("the owner's ask in the nerd's chat", async () => nerdEvents().find((e) => e.type === "user_message" && !e.from && e.text.startsWith("Pass this")), 60_000);
  const after = await turnAfter(nerdEvents, asked.seq, "the nerd's turn on the ask");
  const card = await waitFor("Forwarded to on the ask", async () => nerdEvents().find((e) => e.type === "message_forwarded" && e.messageSeq === asked.seq), 30_000);
  assert.equal(card.to.id, worker.id);
  const fwd = await waitFor("the forwarded message in the worker's chat", async () => workerEvents().find((e) => e.type === "user_message" && e.forwarded), 60_000);
  assert.ok(fwd.text.startsWith("Pass this to the Pay button label worker"), fwd.text);
  const thumbs = reactionOn(nerdEvents, asked.seq);
  assert.ok(thumbs, "the nerd reacted to the ask");
  assert.ok(
    after.every((t) => ackReason(t) === null),
    "no bare ack in words: " + JSON.stringify(after),
  );
  assert.deepEqual(after, [], "a forward ends on (pass): " + JSON.stringify(after));
  check("a hand-over is forwarded as the owner wrote it, with a reaction and no message", { to: card.to.title, emoji: thumbs.emoji, worker: fwd.text.slice(0, 60) });
});
