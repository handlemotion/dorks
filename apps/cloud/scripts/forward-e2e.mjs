// Forwarding and reactions (src/runtime/crew.ts dork_forward, message_react; docs/crew.md "Forwarding and reactions"), end to end
// through the real Worker (wrangler dev --local, started here) with REAL s2, the REAL bridge run here as one process per session
// (scripts/lib/cloud-e2e.mjs) and REAL Claude (haiku). The owner's first message to a nerd carries a red square; the nerd starts a
// worker from it (dork_create forward), which sees the real image and names its colour; then the nerd forwards a second message with a
// note and reacts to the owner's message. Both chats are read back as every client projects them. About a cent.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN E2E_FAKE_BOAT=1 BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/forward-e2e.mjs'
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { StreamReader } from "@dorks/shared/s2Reader";
import { transcriptEvents } from "@dorks/shared/s2Records";
import { runE2E } from "./lib/cloud-e2e.mjs";

/** A 32×32 PNG of one colour. */
function square([r, g, b]) {
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const x of buf) c = table[(c ^ x) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, "latin1");
    data.copy(out, 8);
    out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(32, 0);
  ihdr.writeUInt32BE(32, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: 32 }, () => [r, g, b]).flat())]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(Array(32).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

void runE2E("forward", async (h) => {
  const { check, call, ok, waitFor } = h;
  const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
  const rpc = (id, op, args = {}) => {
    const text = JSON.stringify({ op, args });
    const path = "/v1/bridge/" + id + "/rpc";
    const ts = Date.now();
    const proof = hmac(h.secretOf(id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
    return call("POST", path, { body: text, headers: { authorization: "DorksBridge " + ts + "." + proof } });
  };
  const crew = (id, tool, args = {}) => rpc(id, "crew", { tool, args });
  const bridgeFor = (id) => {
    const dir = mkdtempSync(join(tmpdir(), "forward-e2e-"));
    return h.startBridge(id, { HOME: dir, DORKS_STATE_DIR: join(dir, "state"), DORKS_SOCK_DIR: dir, DORKS_WORKDIR: join(dir, "work") });
  };
  /** A session's transcript as the app reads it (user messages from the command records, cards from the notes). */
  const follow = (id) => {
    const items = [];
    const reader = new StreamReader({ grant: () => ok(call("POST", "/v1/realtime/orgs/" + h.org + "/sessions/" + id + "/read-token", { token: h.alice.token }), "read token") });
    void (async () => {
      for await (const item of reader.items(new AbortController().signal)) items.push(item);
    })().catch(() => {});
    return () => items.flatMap((i) => transcriptEvents(id, i));
  };
  const upload = async (png) => {
    const res = await fetch(h.BASE + h.api("/images"), { method: "POST", headers: { authorization: "Bearer " + h.alice.token, "content-type": "image/png" }, body: png });
    assert.equal(res.status, 201, await res.clone().text());
    return (await res.json()).id;
  };

  // --- The owner texts their nerd a screenshot.
  const red = await upload(square([220, 20, 20]));
  const first = "The square in this screenshot should be blue.\n\n![square.png](dorks-image:" + red + ")";
  const nerd = await h.startSession(first + "\n\n(Automated test, use no tools. A coordinator replies with exactly (pass). A worker replies with one word: the colour of the square.)", h.alice, {
    mode: "nerd",
  });
  const nerdEvents = follow(nerd.id);
  bridgeFor(nerd.id);
  const owner = await waitFor("the owner's message in the nerd's chat", async () => nerdEvents().find((e) => e.type === "user_message" && !e.from), 180_000);
  check("the owner's message is in the nerd's chat", { seq: owner.seq });

  // --- The nerd starts a worker from it: the owner's words and image, its brief as the note.
  const brief = "Automated test: look at the user's image and reply with one word, its colour. Use no tools.";
  const started = (await ok(crew(nerd.id, "dork_create", { target: "none", title: "Square colour", message: brief, forward: 1 }), "dork_create forward")).result;
  const workerEvents = follow(started.id);
  bridgeFor(started.id);
  const fwd = await waitFor("the forwarded message in the worker's chat", async () => workerEvents().find((e) => e.type === "user_message"), 120_000);
  assert.equal(fwd.forwarded?.by.id, nerd.id);
  assert.equal(fwd.forwarded?.note, brief);
  assert.ok(fwd.text.startsWith("The square in this screenshot should be blue."), fwd.text);
  assert.ok(!fwd.text.includes(red), "the worker's message names its own copy of the image");
  assert.match(fwd.text, /!\[square\.png\]\(dorks-image:[0-9a-f]{32}\)/);
  check("the worker's chat shows the owner's words, forwarded by the nerd, with the note apart", { by: fwd.forwarded.by.title, note: fwd.forwarded.note, text: fwd.text.split("\n")[0] });
  const colour = await waitFor("the worker's answer", async () => workerEvents().findLast((e) => e.type === "assistant_message")?.text, 240_000);
  assert.match(colour, /red/i);
  check("the worker's model saw the real image", { answer: colour.trim().slice(0, 40) });

  // --- The nerd forwards the owner's message again, to the same worker, with a note; then reacts to it.
  const sent = (await ok(crew(nerd.id, "dork_forward", { id: started.id, note: "Reply with exactly: NOTED." }), "dork_forward")).result;
  assert.deepEqual({ messages: sent.messages, images: sent.images }, { messages: 1, images: 1 });
  const second = await waitFor(
    "the second forward",
    async () =>
      workerEvents()
        .filter((e) => e.type === "user_message")
        .at(1),
    120_000,
  );
  assert.equal(second.forwarded?.note, "Reply with exactly: NOTED.");
  check("dork_forward hands the worker the owner's message with its image and the nerd's note", { images: sent.images, note: second.forwarded.note });
  const reacted = (await ok(crew(nerd.id, "message_react", { emoji: "👍" }), "react")).result;
  const replaced = (await ok(crew(nerd.id, "message_react", { emoji: "👀" }), "react again")).result;
  assert.equal(replaced.replaced ?? reacted.emoji, "👍");
  const cards = await waitFor(
    "the cards in the nerd's chat",
    async () => {
      const es = nerdEvents();
      const f = es.filter((e) => e.type === "message_forwarded");
      const r = es.filter((e) => e.type === "message_reaction");
      return f.length >= 2 && r.length >= 2 ? { f, r } : null;
    },
    120_000,
  );
  assert.ok(cards.f.every((e) => e.messageSeq === owner.seq && e.to.id === started.id));
  assert.deepEqual(
    cards.r.map((e) => [e.messageSeq, e.emoji]),
    [
      [owner.seq, "👍"],
      [owner.seq, "👀"],
    ],
  );
  check("the nerd's chat has Forwarded to and the reaction on the owner's message", { forwarded: cards.f.map((e) => e.to.title), reactions: cards.r.map((e) => e.emoji) });
  const refused = await crew(started.id, "message_react", { emoji: "👍" });
  assert.equal(refused.status, 403);
  check("a worker cannot react or forward", { status: refused.status });
});
