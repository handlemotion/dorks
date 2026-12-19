// Quiet crew reports (src/runtime/crew.ts quietTurn): a worker turn that only handled PR events its worker deals with alone, a turn on
// a user-opened worker (unless the coordinator messaged it), or a direct user message to a coordinator-opened worker (whatever its
// outcome) does not wake the coordinator; its report waits for the next wake (heldDigest).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { clearHeldReports, heldDigest, heldReports, lastMessageDirectFromOwner, quietTurn } = await import("../../src/runtime/crew.ts");

const pr = (...kinds: string[]) => ({ type: "notify" as const, kinds });
const msg = { type: "user_message" as const, fromCrew: true };
const directMsg = { type: "user_message" as const, fromCrew: false };

test("a turn that only answered comments, reviews, CI or conflicts is quiet", () => {
  assert.equal(quietTurn([pr("comment"), pr("comment")], "done"), true);
  assert.equal(quietTurn([pr("ci_failed")], "done"), true);
  assert.equal(quietTurn([pr("review", "comment")], "done"), true);
  assert.equal(quietTurn([pr("conflict")], undefined), true);
});

test("milestones, coordinator messages, notes, failed turns and unknown starts still wake the coordinator", () => {
  for (const k of ["ready", "closed", "deployed", "ship_failed"]) assert.equal(quietTurn([pr(k)], "done"), false, k);
  assert.equal(quietTurn([pr("comment"), pr("closed")], "done"), false);
  assert.equal(quietTurn([msg], "done"), false);
  assert.equal(quietTurn([{ type: "user_message" }], "done"), false);
  assert.equal(quietTurn([msg, pr("comment")], "done"), false);
  assert.equal(quietTurn([pr()], "done"), false); // a note or a preview comment: no PR kinds
  assert.equal(quietTurn([pr("comment")], "failed"), false);
  assert.equal(quietTurn([pr("comment")], "stopped"), false);
  assert.equal(quietTurn(null, "done"), false); // the turn before it was not in the page read
  assert.equal(quietTurn([], "done"), false);
});

test("user-opened workers stay quiet unless the coordinator messaged them this turn", () => {
  assert.equal(quietTurn(null, "done", { userOpened: true }), true);
  assert.equal(quietTurn([directMsg], "done", { userOpened: true }), true);
  assert.equal(quietTurn([directMsg], "failed", { userOpened: true }), true);
  assert.equal(quietTurn([pr("ready")], "done", { userOpened: true }), true);
  assert.equal(quietTurn([pr("closed")], "done", { userOpened: true }), true);
  assert.equal(quietTurn([pr()], "done", { userOpened: true }), true);
  assert.equal(quietTurn([msg], "done", { userOpened: true }), false);
  assert.equal(quietTurn([msg], "failed", { userOpened: true }), false);
  assert.equal(quietTurn([directMsg, msg], "done", { userOpened: true }), false);
});

test("a direct user message to a coordinator-opened worker stays quiet whatever its outcome, unless a milestone or coordinator message also arrived", () => {
  assert.equal(quietTurn([directMsg], "done"), true);
  assert.equal(quietTurn([directMsg], "failed"), true);
  assert.equal(quietTurn([directMsg], "stopped"), true);
  assert.equal(quietTurn([directMsg, pr("comment")], "done"), true);
  assert.equal(quietTurn([directMsg, pr("comment")], "stopped"), true);
  assert.equal(quietTurn([directMsg, pr("ready")], "done"), false);
  assert.equal(quietTurn([directMsg, msg], "done"), false);
  // A follow-up/steered turn whose input fell outside the window stays quiet while the owner is directly driving the worker.
  assert.equal(quietTurn([], "done", { ownerDirect: true }), true);
  assert.equal(quietTurn([], "stopped", { ownerDirect: true }), true);
  assert.equal(quietTurn([pr("comment")], "failed", { ownerDirect: true }), true);
  assert.equal(quietTurn(null, "done", { ownerDirect: true }), false);
});

test("held reports ride along as one block", () => {
  const d = heldDigest(['"Fix login" (id w1) · PR https://x/pull/1: answered two review comments, pushed.', '"Docs" (id w2): rebased on main.']);
  assert.match(d, /^<dorks-event source="crew">/);
  assert.match(d, /2 reports held while you were idle/);
  assert.match(d, /- "Docs" \(id w2\)/);
});

test("the held reports table exists after every migration and heldReports/clearHeldReports drain it in order", async () => {
  const db = new DatabaseSync(":memory:");
  const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  db.prepare("insert into crew_held_reports (cid, nerd_id, text, created_at) values ('rep-1', 'n1', 'first', 1)").run();
  db.prepare("insert into crew_held_reports (cid, nerd_id, text, created_at) values ('rep-2', 'n1', 'second', 2)").run();
  assert.equal((db.prepare("select count(*) as n from crew_held_reports where nerd_id = 'n1'").get() as { n: number }).n, 2);

  // Minimal D1 adapter over node:sqlite to exercise heldReports + clearHeldReports.
  const d1 = {
    prepare(sql: string) {
      let args: unknown[] = [];
      return {
        bind(...v: unknown[]) {
          args = v;
          return this;
        },
        async all() {
          return { results: db.prepare(sql).all(...(args as never[])) };
        },
        runSync() {
          return db.prepare(sql).run(...(args as never[]));
        },
      };
    },
    async batch(stmts: { runSync: () => unknown }[]) {
      return stmts.map((s) => s.runSync());
    },
  };
  const env = { DB: d1 } as never;
  const rows = await heldReports(env, "n1");
  assert.deepEqual(
    rows.map((r) => [r.cid, r.text]),
    [
      ["rep-1", "first"],
      ["rep-2", "second"],
    ],
  );
  await clearHeldReports(
    env,
    rows.map((r) => r.cid),
  );
  assert.equal((db.prepare("select count(*) as n from crew_held_reports where nerd_id = 'n1'").get() as { n: number }).n, 0);
});

test("lastMessageDirectFromOwner distinguishes direct owner prompts from coordinator and system messages", async () => {
  const db = new DatabaseSync(":memory:");
  const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const d1 = {
    prepare(sql: string) {
      let args: unknown[] = [];
      return {
        bind(...v: unknown[]) {
          args = v;
          return this;
        },
        async all() {
          return { results: db.prepare(sql).all(...(args as never[])) };
        },
      };
    },
  };
  const env = { DB: d1 } as never;
  const add = db.prepare("insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values (?, 'w1', 'org1', ?, ?, ?)");

  // Coordinator-opened worker's initial message carries `from` (even though `by` is the owner's user id).
  add.run("c1", JSON.stringify({ t: "user_message", id: "c1", text: "build it", from: { id: "n1", title: "Almond" } }), "u1", 1);
  assert.equal(await lastMessageDirectFromOwner(env, "w1"), false);

  // Owner prompts the worker directly in its own chat.
  add.run("c2", JSON.stringify({ t: "user_message", id: "c2", text: "make her less verbose", by: { id: "u1", name: "Owner" } }), "u1", 2);
  assert.equal(await lastMessageDirectFromOwner(env, "w1"), true);

  // A notify arriving afterwards does not clear that the latest user_message was direct from the owner.
  add.run("c3", JSON.stringify({ t: "notify", id: "c3", text: "PR comment", kinds: ["comment"], prs: [] }), "github", 3);
  assert.equal(await lastMessageDirectFromOwner(env, "w1"), true);

  // Once the coordinator sends a message, the coordinator is back in the loop.
  add.run("c4", JSON.stringify({ t: "user_message", id: "c4", text: "rebase on main", from: { id: "n1", title: "Almond" } }), "crew", 4);
  assert.equal(await lastMessageDirectFromOwner(env, "w1"), false);
});

/**
 * One worker's PR from task to production, as its turns came in this repository's crews: the coordinator's task, the review bots'
 * comments, a CI failure it fixed, a review it answered, a conflict after another merge, then ready, merged and deployed.
 */
const LIFECYCLE = [[msg], [pr("comment"), pr("comment")], [pr("ci_failed")], [pr("review")], [pr("conflict")], [pr("ready")], [pr("closed")], [pr("deployed")]];

test("a PR's lifecycle wakes the coordinator 4 times instead of 8", () => {
  const wakes = LIFECYCLE.filter((inputs) => !quietTurn(inputs, "done")).length;
  assert.equal(LIFECYCLE.length, 8);
  assert.equal(wakes, 4);
});
