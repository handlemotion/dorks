// A member's primary dork (src/runtime/primaryDork.ts, migration 0063): the first dork is the primary, an archived primary passes to
// the oldest live dork, Make primary sticks, and a member has at most MAX_DORKS. On an in-memory SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MAX_DORKS } from "@dorks/shared";
import { beforeEach, test } from "vite-plus/test";
import { primaryDorkId, roomForDork, setPrimaryDork } from "../../src/runtime/primaryDork.ts";

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: never;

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
  env = { DB: { prepare: (sql: string) => stmt(sql) } } as never;
  db.prepare(`insert into "organization" (id, name, slug, "createdAt") values ('org1', 'Org', 'org', 0)`).run();
});

const add = (id: string, at: number, o: { mode?: string; parent?: string; by?: string } = {}) =>
  db
    .prepare("insert into runtime_sessions (id, org_id, title, state, mode, parent_id, created_by, created_at, last_activity_at) values (?, 'org1', ?, 'idle', ?, ?, ?, ?, ?)")
    .run(id, id, o.mode ?? "nerd", o.parent ?? null, o.by ?? "u1", at, at);

test("a member with no dork has no primary; their first dork becomes it and is stored", async () => {
  assert.equal(await primaryDorkId(env, "org1", "u1"), null);
  add("w", 1, { mode: "code" });
  add("d1", 2);
  add("d2", 3);
  assert.equal(await primaryDorkId(env, "org1", "u1"), "d1");
  assert.equal((db.prepare("select dork_id from member_primary_dorks where user_id = 'u1'").get() as { dork_id: string }).dork_id, "d1");
});

test("Make primary sticks, and an archived primary passes to the oldest live dork", async () => {
  add("d1", 1);
  add("d2", 2);
  await setPrimaryDork(env, "org1", "u1", "d2");
  assert.equal(await primaryDorkId(env, "org1", "u1"), "d2");
  db.prepare("update runtime_sessions set archived = 1 where id = 'd2'").run();
  assert.equal(await primaryDorkId(env, "org1", "u1"), "d1");
});

test("primaries are per member: a teammate's dork and a dork's worker are never yours", async () => {
  add("theirs", 1, { by: "u2" });
  add("mine", 2);
  add("child", 0, { parent: "mine" });
  assert.equal(await primaryDorkId(env, "org1", "u1"), "mine");
  assert.equal(await primaryDorkId(env, "org1", "u2"), "theirs");
});

test("migration 0063 backfills each member's oldest live dork", async () => {
  add("old", 1);
  add("new", 2);
  add("gone", 0);
  db.prepare("update runtime_sessions set archived = 1 where id = 'gone'").run();
  add("theirs", 5, { by: "u2" });
  add("w", 0, { mode: "code" });
  db.exec("delete from member_primary_dorks");
  const sql = readFileSync(dir + "0063_primary_dork.sql", "utf8");
  db.exec(sql.slice(sql.indexOf("insert or ignore")));
  const rows = db.prepare("select user_id, dork_id from member_primary_dorks order by user_id").all();
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { user_id: "u1", dork_id: "old" },
      { user_id: "u2", dork_id: "theirs" },
    ],
  );
});

test("a member has a primary and at most MAX_SPECIALIST_DORKS more", async () => {
  for (let i = 0; i < MAX_DORKS - 1; i++) add(`d${i}`, i);
  add("w", 99, { mode: "code" });
  assert.equal(await roomForDork(env, "org1", "u1"), true);
  add("last", 100);
  assert.equal(await roomForDork(env, "org1", "u1"), false);
  assert.equal(await roomForDork(env, "org1", "u2"), true);
});
