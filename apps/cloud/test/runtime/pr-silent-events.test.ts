// Status-only PR updates (ready to merge, plain approvals with no comment body, merges and closes) stay silent: they do not wake the
// worker, and instead wait in `runtime_held_events` until the next real wake (`user_message` or actionable `notify`), where they ride
// along invisibly on `frame.held` and are marked delivered atomically. Runs against an in-memory SQLite D1 with every migration.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";
import { transcriptEvents } from "@dorks/shared/s2Records";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock(import("../../src/github/app.ts"), async (orig) => ({ ...(await orig()), mintInstallationToken: async () => "token" as never }));
vi.mock(import("../../src/runtime/pullRequest.ts"), async (orig) => ({ ...(await orig()), refreshPr: async () => undefined as never }));

const { prEventOf, notifyPrSubscribers, subscribePr } = await import("../../src/runtime/github.ts");
const { applyPrPatch } = await import("../../src/runtime/prStore.ts");
const { dispatch, messageCommand } = await import("../../src/runtime/lifecycle.ts");
const { heldSessionEvents } = await import("../../src/runtime/heldEvents.ts");

const migrationsDir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const ORG = "org1";
const REPO = "acme/app";
const INSTALL = 42;
let db: DatabaseSync;
let env: never;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(migrationsDir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(migrationsDir + f, "utf8"));
  const reads = (sql: string) => /^\s*select/i.test(sql);
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
    inBatch: async () =>
      reads(sql) ? { results: db.prepare(sql).all(...(binds as never[])), meta: { changes: 0 } } : { meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } },
  });
  env = {
    DB: {
      prepare: (sql: string) => stmt(sql),
      batch: async (ss: ReturnType<typeof stmt>[]) => {
        const out = [];
        for (const s of ss) out.push(await s.inBatch());
        return out;
      },
    },
    RUNTIME_JOBS: { sendBatch: async () => {} },
  } as never;
  db.prepare("insert into github_installations (installation_id, org_id, account_login, account_type, linked_by, created_at) values (?, ?, 'acme', 'Organization', 'u1', 1)").run(INSTALL, ORG);
  db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, created_at, last_activity_at) values ('w1', ?, 'Worker', 'idle', 'box1', 1, 1)").run(ORG);
});

const outbox = () => db.prepare("select cid, body, by from runtime_command_outbox where session_id = 'w1' order by rowid").all() as { cid: string; body: string; by: string }[];
const heldRows = () =>
  db.prepare("select cid, text, delivered_at from runtime_held_events where session_id = 'w1' order by rowid").all() as { cid: string; text: string; delivered_at: number | null }[];

test("prEventOf: closed and body-less commented reviews return null; body-less approvals are silent; actionable reviews wake", () => {
  const repository = { full_name: "Acme/App" };
  assert.equal(prEventOf("pull_request", { action: "closed", repository, pull_request: { number: 7, merged: true } }), null);
  assert.equal(prEventOf("pull_request", { action: "closed", repository, pull_request: { number: 7, merged: false } }), null);

  const plainApprove = prEventOf("pull_request_review", {
    action: "submitted",
    repository,
    pull_request: { number: 7 },
    review: { state: "APPROVED", user: { login: "alice" }, body: "   " },
  });
  assert.equal(plainApprove?.silent, true);
  assert.match(plainApprove?.line ?? "", /@alice approved PR #7/);

  const approveWithNote = prEventOf("pull_request_review", {
    action: "submitted",
    repository,
    pull_request: { number: 7 },
    review: { state: "APPROVED", user: { login: "alice" }, body: "LGTM, small nit: rename x" },
  });
  assert.equal(approveWithNote?.silent, undefined);
  assert.equal(approveWithNote?.body, "LGTM, small nit: rename x");

  assert.equal(
    prEventOf("pull_request_review", {
      action: "submitted",
      repository,
      pull_request: { number: 7 },
      review: { state: "COMMENTED", user: { login: "alice" }, body: "" },
    }),
    null,
  );

  const changesRequested = prEventOf("pull_request_review", {
    action: "submitted",
    repository,
    pull_request: { number: 7 },
    review: { state: "CHANGES_REQUESTED", user: { login: "bob" }, body: "" },
  });
  assert.equal(changesRequested?.silent, undefined);
  assert.equal(changesRequested?.kind, "review");
});

test("ready, plain approval, and merge stay silent and ride along invisibly on the next wake", async () => {
  await subscribePr(env, { id: "w1", org_id: ORG } as never, { repo: REPO, number: 129, source: "auto" });
  const sha = "a".repeat(40);

  // Plain approval webhook: does not wake, holds one update.
  const nApprove = await notifyPrSubscribers(
    env,
    "pull_request_review",
    {
      action: "submitted",
      installation: { id: INSTALL },
      repository: { full_name: REPO },
      pull_request: { number: 129 },
      review: { state: "APPROVED", user: { login: "alice" }, body: "" },
    },
    "del-approve-1",
  );
  assert.equal(nApprove, 0);
  assert.equal(outbox().length, 0);
  assert.equal(heldRows().length, 1);

  // CI goes green -> PR is now ready (approved + passing): still silent, held once across repeated reads.
  await applyPrPatch(env, REPO, 129, { headSha: sha, baseRef: "main", ci: "passing", ciHard: true, mergeable: true }, { orgId: ORG }, 100);
  await applyPrPatch(env, REPO, 129, { headSha: sha, baseRef: "main", ci: "passing", ciHard: true, mergeable: true }, { orgId: ORG }, 200);
  assert.equal(outbox().length, 0);
  assert.equal(heldRows().length, 2);

  // Panel merge followed by GitHub closed webhook: neither wakes the worker, and only one merged update is held.
  await applyPrPatch(env, REPO, 129, { state: "merged", baseRef: "main" }, { orgId: ORG }, 300);
  const nClosed = await notifyPrSubscribers(
    env,
    "pull_request",
    {
      action: "closed",
      installation: { id: INSTALL },
      repository: { full_name: REPO },
      pull_request: { number: 129, state: "closed", merged: true, head: { sha }, base: { ref: "main" } },
    },
    "del-closed-1",
  );
  assert.equal(nClosed, 0);
  assert.equal(outbox().length, 0);
  assert.equal(heldRows().length, 3);
  assert.match(heldRows()[2]!.text, /PR #129 was merged into main/);

  // Next user message wakes the worker with all three updates on `frame.held` (combining with existing held text) and marks them delivered.
  await dispatch(env, "w1", { t: "user_message" }, { queued: true, command: messageCommand("Now clean up the follow-up", { id: "u1", name: "Ada" }, { held: "prior held" }), read: true });
  const cmds = outbox();
  assert.equal(cmds.length, 1);
  const frame = JSON.parse(cmds[0]!.body) as { t: string; text: string; held?: string };
  assert.equal(frame.text, "Now clean up the follow-up");
  assert.ok(frame.held?.startsWith('prior held\n\n<dorks-event source="github">'));
  assert.match(frame.held!, /@alice approved PR #129/);
  assert.match(frame.held!, /CI passed on aaaaaaa and the PR is approved/);
  assert.match(frame.held!, /PR #129 was merged into main/);
  assert.equal((await heldSessionEvents(env, "w1")).length, 0);
  assert.ok(heldRows().every((r) => r.delivered_at !== null));

  // The transcript echo of the user_message never exposes `frame.held`.
  const echoed = transcriptEvents("w1", { kind: "command", seq: 1, cid: cmds[0]!.cid, body: cmds[0]!.body, by: "u1", timestamp: 400 });
  assert.equal(echoed.length, 1);
  assert.equal((echoed[0] as { text?: string }).text, "Now clean up the follow-up");
});

test("standingReady never re-queues an already-delivered ready update, and actionable notifies carry held updates", async () => {
  await subscribePr(env, { id: "w1", org_id: ORG } as never, { repo: REPO, number: 10, source: "auto" });
  const sha = "b".repeat(40);
  await applyPrPatch(env, REPO, 10, { headSha: sha, baseRef: "main", ci: "passing", ciHard: true, review: "approved", mergeable: true }, { orgId: ORG }, 100);
  assert.equal((await heldSessionEvents(env, "w1")).length, 1);

  // An actionable notify (e.g. conflict or deployed) wakes the worker and drains held updates onto `frame.held`.
  await applyPrPatch(env, REPO, 10, { headSha: sha, baseRef: "main", mergeable: false }, { orgId: ORG }, 200);
  const cmds = outbox();
  assert.equal(cmds.length, 1);
  const notifyFrame = JSON.parse(cmds[0]!.body) as { t: string; kinds: string[]; held?: string };
  assert.deepEqual(notifyFrame.kinds, ["conflict"]);
  assert.match(notifyFrame.held ?? "", /CI passed on bbbbbbb and the PR is approved/);
  assert.equal((await heldSessionEvents(env, "w1")).length, 0);

  // Another read seeing the same ready head does not re-queue the delivered update.
  await applyPrPatch(env, REPO, 10, { headSha: sha, baseRef: "main", ci: "passing", ciHard: true, review: "approved", mergeable: true }, { orgId: ORG }, 300);
  assert.equal((await heldSessionEvents(env, "w1")).length, 0);
});

test("a lost optimistic-lock race in dispatch keeps held events undelivered until the retry lands", async () => {
  await subscribePr(env, { id: "w1", org_id: ORG } as never, { repo: REPO, number: 15, source: "auto" });
  await applyPrPatch(env, REPO, 15, { state: "closed", headSha: "c".repeat(40) }, { orgId: ORG }, 100);
  assert.equal((await heldSessionEvents(env, "w1")).length, 1);

  const realBatch = (env as { DB: { batch: (ss: unknown[]) => Promise<unknown[]> } }).DB.batch;
  let raced = false;
  (env as { DB: { batch: (ss: unknown[]) => Promise<unknown[]> } }).DB.batch = async (ss: unknown[]) => {
    if (!raced) {
      raced = true;
      db.prepare("update runtime_sessions set version = version + 1, last_op = 'other' where id = 'w1'").run();
    }
    return realBatch(ss);
  };
  await dispatch(env, "w1", { t: "user_message" }, { queued: true, command: messageCommand("Next step", { id: "u1", name: "Ada" }), read: true });
  const cmds = outbox();
  assert.equal(cmds.length, 1);
  assert.match((JSON.parse(cmds[0]!.body) as { held?: string }).held ?? "", /PR #15 was closed without merging/);
  assert.equal((await heldSessionEvents(env, "w1")).length, 0);
});
