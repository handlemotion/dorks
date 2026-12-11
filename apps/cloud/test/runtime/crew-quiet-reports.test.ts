// Quiet crew reports (src/runtime/crew.ts quietTurn): a worker turn that only handled PR events its worker deals with alone does not wake
// the coordinator; its report waits for the next wake (heldDigest). Milestones, messages, notes and failed turns still wake it.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { heldDigest, quietTurn } = await import("../../src/runtime/crew.ts");

const pr = (...kinds: string[]) => ({ type: "notify" as const, kinds });
const msg = { type: "user_message" as const };

test("a turn that only answered comments, reviews, CI or conflicts is quiet", () => {
  assert.equal(quietTurn([pr("comment"), pr("comment")], "done"), true);
  assert.equal(quietTurn([pr("ci_failed")], "done"), true);
  assert.equal(quietTurn([pr("review", "comment")], "done"), true);
  assert.equal(quietTurn([pr("conflict")], undefined), true);
});

test("milestones, messages, notes, failed turns and unknown starts still wake the coordinator", () => {
  for (const k of ["ready", "closed", "deployed", "ship_failed"]) assert.equal(quietTurn([pr(k)], "done"), false, k);
  assert.equal(quietTurn([pr("comment"), pr("closed")], "done"), false);
  assert.equal(quietTurn([msg], "done"), false);
  assert.equal(quietTurn([msg, pr("comment")], "done"), false);
  assert.equal(quietTurn([pr()], "done"), false); // a note or a preview comment: no PR kinds
  assert.equal(quietTurn([pr("comment")], "failed"), false);
  assert.equal(quietTurn([pr("comment")], "stopped"), false);
  assert.equal(quietTurn(null, "done"), false); // the turn before it was not in the page read
  assert.equal(quietTurn([], "done"), false);
});

test("held reports ride along as one block", () => {
  const d = heldDigest(['"Fix login" (id w1) · PR https://x/pull/1: answered two review comments, pushed.', '"Docs" (id w2): rebased on main.']);
  assert.match(d, /^<dorks-event source="crew">/);
  assert.match(d, /2 reports held while you were idle/);
  assert.match(d, /- "Docs" \(id w2\)/);
});

test("the held reports table exists after every migration", () => {
  const db = new DatabaseSync(":memory:");
  const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  db.prepare("insert into crew_held_reports (cid, nerd_id, text, created_at) values ('rep-1', 'n1', 'x', 1)").run();
  assert.equal((db.prepare("select count(*) as n from crew_held_reports where nerd_id = 'n1'").get() as { n: number }).n, 1);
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
