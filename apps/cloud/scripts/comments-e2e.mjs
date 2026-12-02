// Preview comments for a cloud session through a REAL cloud session (scripts/lib/cloud-e2e.mjs: real s2, Boat, Claude and
// handlemotion/dorks's bridge): members comment through the session API, the 5 s comments_notify timer folds both comments into
// ONE notify turn, the real agent answers in one thread (comment_reply) and resolves the other (comment_resolve) through the
// bridge's `comment` op, and who may edit, delete and moderate.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/comments-e2e.mjs'
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { runE2E } from "./lib/cloud-e2e.mjs";

await runE2E("comments", async (h) => {
  const { call, ok, check, alice, bob, mallory, api } = h;
  const s = await h.startSession("Reply with exactly one word: ready");
  h.startBridge(s.id);
  await h.waitFor("the first answer", () => s.assistantText().some((t) => /ready/i.test(t)), 180_000);
  await h.waitFor("idle", async () => (await h.row(s.id)).state === "idle", 60_000);
  const K = (p = "") => api(`/dorks/${s.id}/comments${p}`);
  const anchor = (selector, label) => ({ kind: "element", path: "/", selector, label });
  const m1 = `ack-${randomBytes(4).toString("hex")}`;
  const m2 = `done-${randomBytes(4).toString("hex")}`;

  const refused = {
    noAnchor: (await call("POST", K(), { token: bob.token, body: { body: "x", port: 3000 } })).status,
    imageAnchor: (await call("POST", K(), { token: bob.token, body: { body: "x", anchor: { kind: "image", image: "a".repeat(32), label: "shot", x: 0.5, y: 0.5 } } })).status,
    badPort: (await call("POST", K(), { token: bob.token, body: { body: "x", anchor: anchor("h1", "h1"), port: 0 } })).status,
    empty: (await call("POST", K(), { token: bob.token, body: { body: "  ", anchor: anchor("h1", "h1"), port: 3000 } })).status,
    outsider: (await call("GET", K(), { token: mallory.token })).status,
  };
  assert.deepEqual(refused, { noAnchor: 400, imageAnchor: 404, badPort: 400, empty: 400, outsider: 404 });

  const t0 = Date.now();
  const feedBefore = h.feed.length;
  const a = await ok(call("POST", K(), { token: bob.token, body: { body: `Answer this thread with comment_reply saying exactly: ${m1}`, anchor: anchor("h1", "h1"), port: 3000 } }), "comment a");
  const b = await ok(
    call("POST", K(), {
      token: alice.token,
      body: { body: `Resolve this thread with comment_resolve and the note: ${m2}`, anchor: { ...anchor("button.save", "button"), html: "<button>Save</button>" }, port: 3000 },
    }),
    "comment b",
  );
  const listed = await ok(call("GET", K(), { token: bob.token }), "list");
  assert.deepEqual(
    listed.map((c) => [c.id, c.author, c.by?.name, c.port, c.anchor.kind]),
    [
      [a.id, "owner", "bob", 3000, "element"],
      [b.id, "owner", "alice", 3000, "element"],
    ],
  );
  await h.waitFor("the comments invalidation", () => h.feed.slice(feedBefore).some((f) => f.t === "comments" && f.dorkId === s.id), 15_000);
  check("members comment (CommentView shapes, writer names), refusals, the feed says comments", { refused, comments: listed.map((c) => ({ id: c.id.slice(0, 8), by: c.by.name })) });

  const done = await h.waitFor(
    "the agent's answers",
    async () => {
      const all = await ok(call("GET", K(), { token: bob.token }), "list");
      const reply = all.find((c) => c.parentId === a.id && c.author === "agent");
      const root = all.find((c) => c.id === b.id);
      return reply?.body.includes(m1) && root?.resolvedBy === "agent" ? { all, reply, root, ms: Date.now() - t0 } : null;
    },
    240_000,
  );
  const notifies = (await ok(call("GET", `/v1/dev/runtime/orgs/${h.org}/sessions/${s.id}`, { token: alice.token }), "session")).outbox.filter((o) => o.cid.startsWith("cmt-"));
  assert.equal(notifies.length, 1, "both comments folded into one notify");
  const note = done.all.find((c) => c.parentId === b.id && c.author === "agent");
  assert.ok(note?.body.includes(m2), "resolve with a note writes the note as a reply");
  check("5 s fold -> ONE notify turn; the real agent replied in A and resolved B through the bridge's comment op", {
    notifyCommands: notifies.length,
    secondsFromCommentToAnswers: Math.round(done.ms / 1000),
    replyA: done.reply.body,
    resolvedB: { resolvedBy: done.root.resolvedBy, note: note.body },
  });

  const perms = {
    aliceEditsBobs: (await call("PATCH", K(`/${a.id}`), { token: alice.token, body: { body: "hijack" } })).status,
    bobEditsOwn: (await call("PATCH", K(`/${a.id}`), { token: bob.token, body: { body: "edited by bob" } })).status,
    bobDeletesAlices: (await call("DELETE", K(`/${b.id}`), { token: bob.token })).status,
    bobDeletesAgents: (await call("DELETE", K(`/${done.reply.id}`), { token: bob.token })).status,
    bobReopensB: (await call("POST", K(`/${b.id}/replies`), { token: bob.token, body: { body: "one more thing" } })).status,
  };
  assert.deepEqual(perms, { aliceEditsBobs: 403, bobEditsOwn: 200, bobDeletesAlices: 403, bobDeletesAgents: 403, bobReopensB: 200 });
  let all = await ok(call("GET", K(), { token: bob.token }), "list");
  assert.equal(all.find((c) => c.id === a.id).body, "edited by bob");
  assert.ok(all.find((c) => c.id === a.id).editedAt);
  assert.equal(all.find((c) => c.id === b.id).resolvedAt, null, "a person's reply reopens a resolved thread");
  perms.aliceModeratesBobs = (await call("DELETE", K(`/${a.id}`), { token: alice.token })).status;
  all = await ok(call("GET", K(), { token: bob.token }), "list");
  assert.equal(perms.aliceModeratesBobs, 200);
  assert.ok(!all.some((c) => c.id === a.id || c.parentId === a.id), "the thread's replies go with it");
  check("edit by its writer only, delete by the writer or an owner/admin (with its replies), a reply reopens", { perms, left: all.length });

  await ok(call("POST", api(`/dorks/${s.id}/archive`), { token: alice.token, body: { archived: true } }), "archive");
  const archived = (await call("POST", K(), { token: bob.token, body: { body: "late", anchor: anchor("h1", "h1"), port: 3000 } })).status;
  const archivedReply = (await call("POST", K(`/${b.id}/replies`), { token: bob.token, body: { body: "late reply" } })).status;
  assert.deepEqual([archived, archivedReply], [409, 409]);
  const after = await ok(call("GET", K(), { token: bob.token }), "list");
  assert.ok(!after.some((c) => c.body === "late reply"));
  // Nothing left waiting: every person's comment was told to the agent (notified 1), none stuck claimed.
  check("archived: no new comments and no replies (nothing waits for an agent that is never told)", { comment: archived, reply: archivedReply });
});
