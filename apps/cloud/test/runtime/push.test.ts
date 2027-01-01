// Push notifications (src/runtime/push.ts): who gets one (a dork's owner, never for a worker), when not (notifications off, the dork
// muted, its chat open on any device), once per turn, and what it says. On an in-memory SQLite D1 with every migration applied; the
// transcript and Expo are fakes.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, test, vi } from "vite-plus/test";
import type { ClientEvent } from "@dorks/shared";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const {
  checkPushReceipts,
  forgetPushDeviceCache,
  pushTurn,
  pushText,
  RECEIPT_DELAY_MS,
  RECEIPT_TTL_MS,
  registerDevice,
  registerDeviceCached,
  setPushSettings,
  setViewing,
  unregisterDevice,
  VIEWING_MS,
} = await import("../../src/runtime/push.ts");
type Deps = NonNullable<Parameters<typeof pushTurn>[3]>;
type Sent = Parameters<NonNullable<Deps["send"]>>[1];

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: Record<string, unknown>;
let sent: Sent[];
let events: ClientEvent[];
const T0 = 1_700_000_000_000;

const TOKEN = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const OTHER_TOKEN = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";

beforeEach(() => {
  forgetPushDeviceCache();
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
  env = {
    DB: {
      prepare: (sql: string) => stmt(sql),
      batch: async (ss: ReturnType<typeof stmt>[]) => {
        for (const s of ss) await s.run();
      },
    },
  };
  for (const u of ["ada", "bo"]) db.prepare(`insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 1, 0, 0)`).run(u, u, `${u}@example.com`);
  const session = db.prepare(
    "insert into runtime_sessions (id, org_id, title, state, created_at, last_activity_at, mode, parent_id, started_by_session, archived, created_by) values (?, 'org1', ?, 'idle', 0, 0, ?, ?, ?, ?, 'ada')",
  );
  session.run("dork1", "Dove", "nerd", null, null, 0); // Ada's live nerd
  session.run("dorkArchived", "Juno", "nerd", null, null, 1); // Ada's archived nerd
  session.run("standalone1", "Refactor iOS sidebar", "code", null, null, 0); // Ada's standalone code worker
  session.run("chat1", "A no-project worker", "chat", null, null, 0); // Ada's standalone no-project worker
  session.run("worker1", "Fix the login page", "code", "dork1", "dork1", 0); // nerd-spawned sub-worker under live nerd
  session.run("userOpened1", "Investigate crash", "code", "dork1", null, 0); // user-opened or adopted worker under live nerd
  session.run("orphan1", "Old task", "code", "dorkArchived", "dorkArchived", 0); // sub-worker whose parent nerd is archived
  sent = [];
  events = turn(10, "Fixed the login page. **CI is green** and [the PR](https://github.com/a/b/pull/7) is up.");
});

/** One finished turn: a user message, some tool activity, the final answer and its turn_complete at `seq`. */
function turn(seq: number, text: string, extra: ClientEvent[] = []): ClientEvent[] {
  const base = { dorkId: "dork1", ts: T0 };
  const all = [
    { ...base, seq: seq - 5, type: "turn_complete", durationMs: 1 },
    { ...base, seq: seq - 4, type: "user_message", text: "Fix the login page" },
    { ...base, seq: seq - 3, type: "tool_use", toolId: "t1", name: "Bash", summary: "pnpm test" },
    ...extra.map((e, i) => ({ ...e, seq: seq - 2 - (extra.length - i) / (extra.length + 1) })),
    { ...base, seq: seq - 1, type: "assistant_message", messageId: "m1", text },
    { ...base, seq, type: "turn_complete", durationMs: 9, finalMessageId: "m1", outcome: "done" },
  ] as ClientEvent[];
  return all.reverse(); // listEvents gives the newest first
}

const deps = (over: Partial<Deps> = {}): Deps => ({
  now: T0,
  events: async () => events,
  send: async (_env, messages) => {
    sent.push(messages);
    return messages.map(() => ({ status: "ok", id: "ticket" }));
  },
  ...over,
});

describe("who gets a push", () => {
  test("a dork's turn goes to its owner's devices, titled with the dork's name and grouped per dork", async () => {
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    const r = await pushTurn(env as never, "dork1", {}, deps());
    assert.equal("sent" in r && r.sent, 1);
    assert.deepEqual(sent[0], [
      {
        to: TOKEN,
        title: "Dove",
        body: "Fixed the login page. CI is green and the PR is up.",
        sound: "default",
        priority: "high",
        threadId: "dork-dork1",
        data: { url: "dorks://chat/dork1", orgId: "org1", dorkId: "dork1" },
      },
    ]);
  });

  test("a standalone worker's finished turn pushes to its owner", async () => {
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    const r = await pushTurn(env as never, "standalone1", {}, deps());
    assert.equal("sent" in r && r.sent, 1);
    assert.deepEqual(sent[0], [
      {
        to: TOKEN,
        title: "Refactor iOS sidebar",
        body: "Fixed the login page. CI is green and the PR is up.",
        sound: "default",
        priority: "high",
        threadId: "dork-standalone1",
        data: { url: "dorks://chat/standalone1", orgId: "org1", dorkId: "standalone1" },
      },
    ]);
  });

  test("no-project workers, user-opened/adopted workers, and workers under archived nerds push to their owner", async () => {
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    for (const id of ["chat1", "userOpened1", "orphan1"]) {
      const r = await pushTurn(env as never, id, {}, deps());
      assert.equal("sent" in r && r.sent, 1, `expected push for ${id}`);
    }
    assert.equal(sent.length, 3);
  });

  test("a nerd-spawned sub-worker skips autonomous turns, but pushes when answering a direct message from its owner", async () => {
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    assert.deepEqual(await pushTurn(env as never, "worker1", {}, deps()), { skipped: "not a dork" });
    assert.equal(sent.length, 0);

    // Owner messages the spawned worker directly (crew.ts holds its report quietly instead of waking the nerd).
    db.prepare("insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) values ('c1', 'worker1', 'org1', ?, 'ada', ?)").run(
      JSON.stringify({ t: "user_message", id: "c1", text: "Can you check this too?", by: { id: "ada", name: "Ada" } }),
      T0 - 1000,
    );
    const r = await pushTurn(env as never, "worker1", {}, deps());
    assert.equal("sent" in r && r.sent, 1);
    assert.equal(sent.length, 1);
  });

  test("only the owner: another member's devices get nothing", async () => {
    await registerDevice(env as never, "bo", "device-bo-1", OTHER_TOKEN);
    assert.deepEqual(await pushTurn(env as never, "dork1", {}, deps()), { skipped: "no devices" });
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    await pushTurn(env as never, "dork1", {}, deps());
    assert.deepEqual(
      sent[0]!.map((m) => m.to),
      [TOKEN],
    );
  });

  test("an archived dork does not push", async () => {
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    db.prepare("update runtime_sessions set archived = 1 where id = 'dork1'").run();
    assert.deepEqual(await pushTurn(env as never, "dork1", {}, deps()), { skipped: "not a dork" });
  });
});

describe("when not", () => {
  beforeEach(() => registerDevice(env as never, "ada", "device-ada-1", TOKEN));

  test("not while the owner shows that dork's chat on any device; again once the heartbeat lapses", async () => {
    await setViewing(env as never, "ada", "desktop-tab-1", "dork1", T0 - 10_000);
    assert.deepEqual(await pushTurn(env as never, "dork1", {}, deps()), { skipped: "viewing" });
    assert.equal(sent.length, 0);
    const r = await pushTurn(env as never, "dork1", {}, deps({ now: T0 - 10_000 + VIEWING_MS + 1 }));
    assert.equal("sent" in r && r.sent, 1);
  });

  test("a client that left the chat, another dork's chat, or a teammate looking at it does not hold the push", async () => {
    await setViewing(env as never, "ada", "phone-1", "dork1", T0);
    await setViewing(env as never, "ada", "phone-1", null, T0);
    await setViewing(env as never, "ada", "desktop-tab-1", "dork2", T0);
    await setViewing(env as never, "bo", "bo-phone", "dork1", T0);
    assert.equal(((await pushTurn(env as never, "dork1", {}, deps())) as { sent: number }).sent, 1);
  });

  test("not with notifications off or the dork muted", async () => {
    await setPushSettings(env as never, "ada", { enabled: false });
    assert.deepEqual(await pushTurn(env as never, "dork1", {}, deps()), { skipped: "off" });
    await setPushSettings(env as never, "ada", { enabled: true, muted: { dork1: true } });
    assert.deepEqual(await pushTurn(env as never, "dork1", {}, deps()), { skipped: "muted" });
    await setPushSettings(env as never, "ada", { muted: { dork1: false } });
    assert.equal(((await pushTurn(env as never, "dork1", {}, deps())) as { sent: number }).sent, 1);
  });

  test("one push per turn: a retried turn_idle sends nothing; the next turn does", async () => {
    await pushTurn(env as never, "dork1", {}, deps());
    assert.deepEqual(await pushTurn(env as never, "dork1", {}, deps()), { skipped: "already pushed" });
    events = turn(20, "Merged.");
    await pushTurn(env as never, "dork1", {}, deps());
    assert.deepEqual(
      sent.map((m) => m[0]!.body),
      ["Fixed the login page. CI is green and the PR is up.", "Merged."],
    );
  });

  test("a quiet turn ((pass)) pushes nothing", async () => {
    events = turn(10, "(pass)");
    assert.deepEqual(await pushTurn(env as never, "dork1", { quiet: true }, deps()), { skipped: "nothing said" });
  });

  test("a token Expo no longer knows is forgotten", async () => {
    await pushTurn(env as never, "dork1", {}, deps({ send: async (_e, m) => m.map(() => ({ status: "error", details: { error: "DeviceNotRegistered" } })) }));
    assert.equal(db.prepare("select count(*) as n from push_devices").get()!.n, 0);
  });
});

describe("what it says", () => {
  beforeEach(() => registerDevice(env as never, "ada", "device-ada-1", TOKEN));
  const base = { dorkId: "dork1", ts: T0, seq: 0 };

  test("a card it showed is the body when it said nothing else, the subtitle when it did", async () => {
    const card = { ...base, type: "build_draft", buildName: "web" } as ClientEvent;
    events = turn(10, "(pass)", [card]);
    await pushTurn(env as never, "dork1", { quiet: true }, deps());
    assert.equal(sent[0]![0]!.body, "A build to approve: web");
    events = turn(20, "The build is ready.", [card]);
    await pushTurn(env as never, "dork1", {}, deps());
    assert.deepEqual([sent[1]![0]!.subtitle, sent[1]![0]!.body], ["A build to approve: web", "The build is ready."]);
  });

  test("a question card leads with its first question", async () => {
    const ask = { ...base, type: "tool_use", toolId: "q", name: "DorksQuestion", summary: "", input: { questions: [{ question: "Which plan?", options: [] }, { question: "When?" }] } } as ClientEvent;
    events = turn(10, "", [ask]);
    await pushTurn(env as never, "dork1", {}, deps());
    assert.equal(sent[0]![0]!.body, "Which plan? (+1 more)");
  });

  test("a picture is a short line of text", () => {
    assert.equal(pushText("![Checkout page](dorks-image:0123456789abcdef0123456789abcdef)"), "Sent a picture: Checkout page");
    assert.equal(pushText("Done.\n---\n![a](dorks-image:0123456789abcdef0123456789abcdef)"), "Done.");
    assert.equal(pushText("![](dorks-image:0123456789abcdef0123456789abcdef) ![](dorks-image:0123456789abcdef0123456789abcde0)"), "Sent 2 pictures");
  });

  test("markdown comes out and a long message is cut at a word", () => {
    assert.equal(pushText("# Done\n- one\n- `two`\n\n```ts\nx()\n```"), "Done one two x()");
    const long = pushText("word ".repeat(100));
    assert.ok(long.length <= 180 && long.endsWith("word…"), long);
  });

  test("a dork still named by its first message is called Your dork", async () => {
    db.prepare("update runtime_sessions set name_from = 'first' where id = 'dork1'").run();
    await pushTurn(env as never, "dork1", {}, deps());
    assert.equal(sent[0]![0]!.title, "Your dork");
  });
});

test("a token moves with its phone to the account signed in on it", async () => {
  const rows = () =>
    db
      .prepare("select device_id, user_id, token from push_devices")
      .all()
      .map((r) => ({ ...r }));
  await registerDevice(env as never, "ada", "device-1", TOKEN);
  await registerDevice(env as never, "bo", "device-1", TOKEN);
  assert.deepEqual(rows(), [{ device_id: "device-1", user_id: "bo", token: TOKEN }]);
  // A reinstall: a new install id with the same token.
  await registerDevice(env as never, "bo", "device-2", TOKEN);
  assert.deepEqual(rows(), [{ device_id: "device-2", user_id: "bo", token: TOKEN }]);
});

test("registerDeviceCached skips duplicate writes, coalesces bursts, and invalidates on unregister or DeviceNotRegistered", async () => {
  let batches = 0;
  const baseBatch = (env.DB as { batch: (ss: unknown[]) => Promise<void> }).batch;
  (env.DB as { batch: (ss: unknown[]) => Promise<void> }).batch = async (ss) => {
    batches++;
    await baseBatch(ss);
  };

  // Concurrent burst for the same tuple coalesces into a single D1 write batch.
  await Promise.all(Array.from({ length: 10 }, () => registerDeviceCached(env as never, "ada", "device-ada-1", TOKEN)));
  assert.equal(batches, 1);

  // Subsequent identical registrations skip D1 completely.
  await registerDeviceCached(env as never, "ada", "device-ada-1", TOKEN);
  assert.equal(batches, 1);

  // A new token or account writes through.
  await registerDeviceCached(env as never, "ada", "device-ada-1", OTHER_TOKEN);
  assert.equal(batches, 2);
  await registerDeviceCached(env as never, "bo", "device-ada-1", OTHER_TOKEN);
  assert.equal(batches, 3);

  // Unregistering invalidates the cache so signing back in writes again.
  await unregisterDevice(env as never, "bo", "device-ada-1");
  assert.equal(batches, 4);
  await registerDeviceCached(env as never, "bo", "device-ada-1", OTHER_TOKEN);
  assert.equal(batches, 5);

  // DeviceNotRegistered invalidates the cached token so the next registration writes again.
  await registerDeviceCached(env as never, "ada", "device-ada-1", TOKEN);
  assert.equal(batches, 6);
  await pushTurn(env as never, "dork1", {}, deps({ send: async (_e, m) => m.map(() => ({ status: "error", details: { error: "DeviceNotRegistered" } })) }));
  const afterDrop = batches;
  await registerDeviceCached(env as never, "ada", "device-ada-1", TOKEN);
  assert.equal(batches, afterDrop + 1);
});

describe("push receipts", () => {
  test("stores queued Expo ticket ids and handles ok, error, DeviceNotRegistered, pending and expired receipts", async () => {
    await registerDevice(env as never, "ada", "device-ada-1", TOKEN);
    await registerDevice(env as never, "ada", "device-ada-2", OTHER_TOKEN);
    let seq = 0;
    await pushTurn(
      env as never,
      "standalone1",
      {},
      deps({
        now: T0,
        send: async (_e, m) => m.map(() => ({ status: "ok", id: `tkt-${++seq}` })),
      }),
    );
    const stored = db.prepare("select id, token, session_id from push_tickets order by id").all();
    assert.equal(stored.length, 2);

    // Too soon (< RECEIPT_DELAY_MS): does not poll Expo yet.
    let polled = 0;
    assert.deepEqual(
      await checkPushReceipts(env as never, T0 + RECEIPT_DELAY_MS - 1, {
        receipts: async () => {
          polled++;
          return {};
        },
      }),
      { ok: 0, errors: 0, expired: 0 },
    );
    assert.equal(polled, 0);

    // One ok, one DeviceNotRegistered: ok ticket cleared, dead device removed.
    const r1 = await checkPushReceipts(env as never, T0 + RECEIPT_DELAY_MS, {
      receipts: async (_e, ids) => {
        polled++;
        assert.deepEqual(ids, ["tkt-1", "tkt-2"]);
        return {
          "tkt-1": { status: "ok" },
          "tkt-2": { status: "error", message: "The device is not registered", details: { error: "DeviceNotRegistered" } },
        };
      },
    });
    assert.deepEqual(r1, { ok: 1, errors: 1, expired: 0 });
    assert.equal(db.prepare("select count(*) as n from push_tickets").get()!.n, 0);
    assert.deepEqual(
      db
        .prepare("select token from push_devices")
        .all()
        .map((r) => r.token),
      [TOKEN],
    );

    // Pending receipt stays queued until resolved or past RECEIPT_TTL_MS.
    db.prepare("insert into push_tickets (id, token, session_id, created_at) values ('tkt-pending', ?, 'standalone1', ?)").run(TOKEN, T0);
    assert.deepEqual(await checkPushReceipts(env as never, T0 + RECEIPT_DELAY_MS, { receipts: async () => ({}) }), { ok: 0, errors: 0, expired: 0 });
    assert.equal(db.prepare("select count(*) as n from push_tickets").get()!.n, 1);
    assert.deepEqual(await checkPushReceipts(env as never, T0 + RECEIPT_TTL_MS + 1, { receipts: async () => ({}) }), { ok: 0, errors: 0, expired: 1 });
    assert.equal(db.prepare("select count(*) as n from push_tickets").get()!.n, 0);
  });
});
