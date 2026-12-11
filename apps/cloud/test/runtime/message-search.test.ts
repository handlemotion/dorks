// Search across a workspace's chats (src/runtime/messageSearch.ts, migration 0067): a query is words matched as prefixes, never FTS
// syntax; matches come newest first with their highlighted spans, only from the org's live chats, and go with their session. On an
// in-memory SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "vite-plus/test";
import { deleteSessionMessages, ftsQuery, indexMessage, searchMessages, unmark, userMessageText } from "../../src/runtime/messageSearch.ts";

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: never;
let D1: D1Database;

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
  D1 = { prepare: (sql: string) => stmt(sql) } as never;
  env = { DB: D1 } as never;
  db.prepare(`insert into "organization" (id, name, slug, "createdAt") values ('org1', 'Org', 'org', 0), ('org2', 'Other', 'other', 0)`).run();
  for (const [id, org] of [
    ["d1", "org1"],
    ["d2", "org1"],
    ["x", "org2"],
  ])
    db.prepare("insert into runtime_sessions (id, org_id, title, state, created_at, last_activity_at) values (?, ?, ?, 'idle', 0, 0)").run(id, org, id);
});

const say = (sessionId: string, text: string, at: number, role: "user" | "agent" = "user", orgId = "org1") =>
  (indexMessage(D1, { orgId, sessionId, role, text, at }) as unknown as { run: () => Promise<unknown> }).run();

test("a query is its words as required prefixes; operators and one letter alone are not searched", () => {
  assert.equal(ftsQuery("Deploy the API"), '"deploy"* "the"* "api"*');
  assert.equal(ftsQuery('title:x OR "y" NEAR(z) -w'), '"title"* "x"* "or"* "y"* "near"* "z"* "w"*');
  assert.equal(ftsQuery("Café 🚀 ünïcode"), '"café"* "ünïcode"*');
  assert.equal(ftsQuery("a"), null);
  assert.equal(ftsQuery("  ** ()  "), null);
  assert.equal(ftsQuery("a b"), '"a"* "b"*');
});

test("matches come newest first, with the matched words marked, and diacritics folded", async () => {
  await say("d1", "Can you deploy the staging server tonight?", 1);
  await say("d2", "Deployed to staging; the smoke test passed.", 2, "agent");
  await say("d1", "Lunch plans", 3);
  const hits = await searchMessages(env, "org1", "stag depl");
  assert.deepEqual(
    hits.map((h) => [h.dorkId, h.role, h.at]),
    [
      ["d2", "agent", 2],
      ["d1", "user", 1],
    ],
  );
  const [first] = hits;
  assert.deepEqual(
    first!.highlights.map(([a, b]) => first!.text.slice(a, b)),
    ["Deployed", "staging"],
  );
  await say("d1", "Résumé review", 4);
  assert.equal((await searchMessages(env, "org1", "resume")).length, 1);
});

test("only the org's live chats: another org, an archived chat and a deleted session never match", async () => {
  await say("d1", "rotate the signing key", 1);
  await say("d2", "rotate logs", 2);
  await say("x", "rotate everything", 3, "user", "org2");
  db.prepare("update runtime_sessions set archived = 1 where id = 'd2'").run();
  assert.deepEqual(
    (await searchMessages(env, "org1", "rotate")).map((h) => h.dorkId),
    ["d1"],
  );
  await (deleteSessionMessages(env, "d1") as unknown as { run: () => Promise<unknown> }).run();
  assert.deepEqual(await searchMessages(env, "org1", "rotate"), []);
  assert.equal((db.prepare("select count(*) n from runtime_messages_fts where runtime_messages_fts match 'rotate'").get() as { n: number }).n, 2); // d2's and the other org's
});

test("the limit holds, and a guarded insert writes only when its guard does", async () => {
  for (let i = 0; i < 30; i++) await say("d1", `note ${i}`, i);
  assert.equal((await searchMessages(env, "org1", "note", 5)).length, 5);
  assert.equal((await searchMessages(env, "org1", "note", 500)).length, 30);
  await (indexMessage(D1, { orgId: "org1", sessionId: "d1", role: "user", text: "guarded words", at: 99 }, { sql: "1 = ?", binds: [0] }) as unknown as { run: () => Promise<unknown> }).run();
  await say("d1", "   ", 100);
  assert.equal((db.prepare("select count(*) n from runtime_messages").get() as { n: number }).n, 30);
});

test("snippets: markers become spans, and only user_message commands carry text to index", () => {
  assert.deepEqual(unmark("a \u0002bc\u0003 d \u0002e\u0003"), {
    text: "a bc d e",
    highlights: [
      [2, 4],
      [7, 8],
    ],
  });
  assert.equal(userMessageText(JSON.stringify({ t: "user_message", id: "c", text: "hi" })), "hi");
  assert.equal(userMessageText(JSON.stringify({ t: "notify", id: "c", text: "hi" })), null);
  assert.equal(userMessageText("not json"), null);
});
