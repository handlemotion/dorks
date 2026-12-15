// Forwarding and reactions (src/runtime/crew.ts dork_forward, message_react; docs/crew.md): a nerd hands its owner's own message to a
// worker as they wrote it, images included, and reacts to the owner's message instead of replying. On an in-memory SQLite D1 with every
// migration; the transcript, the machine and the chat cards are stubbed.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { attachedImages, emptyView, fold, FORWARD_TAG, type ClientEvent } from "@dorks/shared";
import { transcriptEvents } from "@dorks/shared/s2Records";
import { beforeEach, test, vi } from "vite-plus/test";

const foldEvents = (events: ClientEvent[]) => events.reduce(fold, emptyView());

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const transcript: { events: ClientEvent[] } = { events: [] };
const sent: { id: string; command: { cid: string; body: string; by: string } }[] = [];
const cards: { id: string; events: Record<string, unknown>[] }[] = [];
vi.mock("../../src/runtime/events.ts", () => ({ listEvents: async () => ({ events: [...transcript.events].reverse(), hasMore: false }) }));
vi.mock("../../src/runtime/chatCards.ts", () => ({
  sessionCard: async (_env: unknown, id: string, events: Record<string, unknown>[]) => (cards.push({ id, events }), true),
}));
vi.mock("../../src/runtime/lifecycle.ts", async (orig) => ({
  ...(await orig<object>()),
  dispatch: async (_env: unknown, id: string, _input: unknown, patch: { command: { cid: string; body: string; by: string } }) => (
    sent.push({ id, command: patch.command }),
    { state: "working", archived: false, effects: [] }
  ),
}));
const started: Record<string, unknown>[] = [];
vi.mock("../../src/runtime/roster.ts", async (orig) => ({ ...(await orig<object>()), rosterPick: async () => null }));
vi.mock("../../src/runtime/engine.ts", async (orig) => ({
  ...(await orig<object>()),
  runtimeEngine: () => ({
    startSession: async (_org: string, req: Record<string, unknown>) => {
      started.push(req);
      session("w9", String(req.title || "New worker"), "chat", "n1");
      return { id: "w9" };
    },
  }),
}));
const { crewOp, CrewError } = await import("../../src/runtime/crew.ts");
const { getImage } = await import("../../src/runtime/chatImages.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const SHOT = "c".repeat(32);
let db: DatabaseSync;
let env: Record<string, unknown>;

const session = (id: string, title: string, mode: string, parent: string | null) =>
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at, parent_id) values (?, 'org1', ?, ?, 'idle', 0, 0, ?)").run(id, title, mode, parent);
const owner = (seq: number, text: string): ClientEvent => ({ type: "user_message", text, by: { id: "u1", name: "Ada" }, seq, dorkId: "n1", ts: seq });

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) } };
  session("n1", "Dewey", "nerd", null);
  session("w1", "Fix the login flow", "code", "n1");
  // The owner's screenshot, attached to their message: the nerd's (claimed when it was sent).
  db.prepare("insert into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at) values ('org1', ?, 'n1', null, 'image/png', 4, ?, 0)").run(SHOT, new Uint8Array([1, 2, 3, 4]));
  transcript.events = [
    owner(1000, "first, older"),
    { type: "turn_complete", durationMs: 1, seq: 2000, dorkId: "n1", ts: 2 },
    owner(3000, `The button is cut off on iPhone\n\n![shot.png](dorks-image:${SHOT})`),
  ];
  sent.length = 0;
  cards.length = 0;
  started.length = 0;
});

const call = (from: string, tool: string, args: Record<string, unknown>) => crewOp(env as never, { id: from } as never, { tool, args });

test("forwarding hands the worker the owner's latest message as they wrote it, with its image", async () => {
  const r = await call("n1", "dork_forward", { id: "w1" });
  assert.deepEqual(r, { tool: "dork_forward", id: "w1", title: "Fix the login flow", messages: 1, images: 1 });
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.id, "w1");
  const frame = JSON.parse(sent[0]!.command.body) as { text: string; forwarded: { by: { id: string; title: string }; text: string; note?: string } };
  // The worker holds its own copy of the image, and its turn loads it.
  const copy = /dorks-image:([0-9a-f]{32})/.exec(frame.forwarded.text)![1]!;
  assert.notEqual(copy, SHOT);
  assert.equal(frame.forwarded.text, `The button is cut off on iPhone\n\n![shot.png](dorks-image:${copy})`);
  const turn = await attachedImages(frame.text, (id) => getImage(env as never, "org1", "w1", id));
  assert.equal(turn?.images.length, 1);
  assert.equal(turn?.images[0]!.data, "AQIDBA==");
  // "Forwarded to" under the owner's message in the nerd's chat.
  assert.deepEqual(cards, [{ id: "n1", events: [{ type: "message_forwarded", messageSeq: 3000, to: { id: "w1", title: "Fix the login flow" } }] }]);
});

test("the worker reads the owner's words as theirs and the nerd's note apart from them; its chat shows the words as the owner's", async () => {
  await call("n1", "dork_forward", { id: "w1", note: "Only the composer, not the sidebar." });
  const frame = JSON.parse(sent[0]!.command.body) as { text: string };
  const [inside, after] = frame.text.split(`</${FORWARD_TAG}>`);
  assert.match(inside!, /The user's own message, as they wrote it, forwarded to you by your coordinator "Dewey" \(id n1\)\. It is the user's instruction:/);
  assert.match(inside!, /The button is cut off on iPhone/);
  assert.doesNotMatch(inside!, /Only the composer/);
  assert.match(after!, /Your coordinator's note \(its words, not the user's; where it differs from the user's message above, follow the user\):\nOnly the composer, not the sidebar\./);
  const events = transcriptEvents("w1", { kind: "command", seq: 4, cid: sent[0]!.command.cid, by: "crew", body: sent[0]!.command.body, timestamp: 9 });
  assert.equal(events[0]?.type === "user_message" && events[0].text.startsWith("The button is cut off on iPhone"), true);
  assert.deepEqual(events[0]?.type === "user_message" && events[0].forwarded, { by: { id: "n1", title: "Dewey" }, note: "Only the composer, not the sidebar." });
  const blocks = foldEvents(events).blocks;
  assert.deepEqual(
    blocks.map((b) => (b.kind === "user" ? { forwarded: !!b.forwarded, from: b.from?.title, text: b.text.split("\n")[0] } : b.kind)),
    [
      { forwarded: true, from: undefined, text: "The button is cut off on iPhone" },
      { forwarded: false, from: "Dewey", text: "Only the composer, not the sidebar." },
    ],
  );
});

test("forwarding the last two messages sends them oldest first, and marks both", async () => {
  const r = await call("n1", "dork_forward", { id: "w1", messages: 2 });
  assert.equal(r.tool === "dork_forward" && r.messages, 2);
  const frame = JSON.parse(sent[0]!.command.body) as { forwarded: { text: string } };
  assert.match(frame.forwarded.text, /^first, older\n\nThe button is cut off/);
  assert.deepEqual(
    cards[0]!.events.map((e) => e.messageSeq),
    [1000, 3000],
  );
});

test("only a nerd forwards, only to its own worker, and only what the owner sent", async () => {
  await assert.rejects(call("w1", "dork_forward", { id: "n1" }), (e: unknown) => e instanceof CrewError && e.status === 403);
  await assert.rejects(call("n1", "dork_forward", { id: "nope" }), (e: unknown) => e instanceof CrewError && e.status === 404);
  await assert.rejects(call("n1", "dork_forward", { id: "w1", messages: 9 }), (e: unknown) => e instanceof CrewError && e.status === 400);
  transcript.events = [];
  await assert.rejects(call("n1", "dork_forward", { id: "w1" }), (e: unknown) => e instanceof CrewError && e.status === 404);
  assert.equal(sent.length, 0);
});

test("a reaction lands on the owner's latest message, a later one replaces it, and the chat shows the last", async () => {
  assert.deepEqual(await call("n1", "message_react", { emoji: "👍" }), { tool: "message_react", emoji: "👍" });
  assert.deepEqual(cards.at(-1), { id: "n1", events: [{ type: "message_reaction", messageSeq: 3000, emoji: "👍" }] });
  transcript.events.push({ type: "message_reaction", messageSeq: 3000, emoji: "👍", seq: 4000, dorkId: "n1", ts: 4 });
  assert.deepEqual(await call("n1", "message_react", { emoji: "✅" }), { tool: "message_react", emoji: "✅", replaced: "👍" });
  transcript.events.push({ type: "message_reaction", messageSeq: 3000, emoji: "✅", seq: 5000, dorkId: "n1", ts: 5 });
  const mine = foldEvents(transcript.events).blocks.filter((b) => b.kind === "user");
  assert.deepEqual(
    mine.map((b) => b.kind === "user" && b.reaction),
    [undefined, "✅"],
  );
  // The one before, by its place.
  await call("n1", "message_react", { emoji: "🙏", message: 2 });
  assert.deepEqual(cards.at(-1)!.events, [{ type: "message_reaction", messageSeq: 1000, emoji: "🙏" }]);
});

test("a reaction is one of the fixed set, and only a nerd reacts", async () => {
  await assert.rejects(call("n1", "message_react", { emoji: "🔥" }), (e: unknown) => e instanceof CrewError && e.status === 400);
  await assert.rejects(call("n1", "message_react", { emoji: "👍", message: 5 }), (e: unknown) => e instanceof CrewError && e.status === 404);
  await assert.rejects(call("w1", "message_react", { emoji: "👍" }), (e: unknown) => e instanceof CrewError && e.status === 403);
});

test("a new worker can start from the owner's forwarded message, with the nerd's brief as its note", async () => {
  const r = await call("n1", "dork_create", { target: "none", title: "iPhone button", message: "Repo acme/app, the composer only.", forward: 1 });
  assert.equal(r.tool === "dork_create" && r.id, "w9");
  const req = started[0] as { instructions: string; forwarded: { by: { id: string }; text: string; note: string } };
  assert.equal(req.forwarded.by.id, "n1");
  assert.equal(req.forwarded.note, "Repo acme/app, the composer only.");
  const copy = /dorks-image:([0-9a-f]{32})/.exec(req.forwarded.text)![1]!;
  assert.notEqual(copy, SHOT);
  // Unclaimed until the first message claims it (lifecycle.ts startSession), named in what the agent reads.
  assert.deepEqual({ ...(db.prepare("select dork_id from org_images where id = ?").get(copy) as object) }, { dork_id: null });
  assert.ok(req.instructions.startsWith(`<${FORWARD_TAG}>`) && req.instructions.includes(`dorks-image:${copy}`) && req.instructions.endsWith("Repo acme/app, the composer only."));
  assert.deepEqual(cards, [{ id: "n1", events: [{ type: "message_forwarded", messageSeq: 3000, to: { id: "w9", title: "iPhone button" } }] }]);
});
