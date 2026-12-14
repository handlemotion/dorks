// Every member has a dork (src/runtime/baseDork.ts, migration 0078): a member with none gets exactly one bird-named base dork, their
// workers with no dork move under it (or under their primary), and the last dork can be neither archived nor deleted. On an in-memory
// SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { BASE_DORK_NAMES } from "@dorks/shared/dorkVoice";
import { beforeEach, test } from "vite-plus/test";
import { ensureBaseDork, isLastDork } from "../../src/runtime/baseDork.ts";
import { primaryDorkId, promotePrimaryAfterRemoval, setPrimaryDork } from "../../src/runtime/primaryDork.ts";

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const files = readdirSync(dir)
  .filter((n) => n.endsWith(".sql"))
  .sort();
let db: DatabaseSync;
let env: never;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of files) db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql) } } as never;
  db.prepare(`insert into "organization" (id, name, slug, "createdAt") values ('org1', 'Org', 'org', 0)`).run();
});

const add = (id: string, at: number, o: { mode?: string; parent?: string; by?: string; title?: string } = {}) =>
  db
    .prepare("insert into runtime_sessions (id, org_id, title, state, mode, parent_id, created_by, created_at, last_activity_at) values (?, 'org1', ?, 'idle', ?, ?, ?, ?, ?)")
    .run(id, o.title ?? id, o.mode ?? "nerd", o.parent ?? null, o.by ?? "u1", at, at);
const dorksOf = (user: string) =>
  db.prepare("select id, title, state, face_seed from runtime_sessions where created_by = ? and mode = 'nerd' and parent_id is null").all(user) as {
    id: string;
    title: string;
    state: string;
    face_seed: string | null;
  }[];
const parentOf = (id: string) => (db.prepare("select parent_id from runtime_sessions where id = ?").get(id) as { parent_id: string | null }).parent_id;

test("a new member gets exactly one bird-named base dork with a face, and it is their primary", async () => {
  const [a, b] = await Promise.all([ensureBaseDork(env, "org1", { id: "u1" }), ensureBaseDork(env, "org1", { id: "u1" })]);
  await ensureBaseDork(env, "org1", { id: "u1" });
  const dorks = dorksOf("u1");
  assert.equal(dorks.length, 1);
  assert.ok((BASE_DORK_NAMES as readonly string[]).includes(dorks[0]!.title));
  assert.notEqual(dorks[0]!.title, "Dove");
  assert.match(dorks[0]!.face_seed ?? "", /^[A-Za-z0-9_-]{1,64}$/);
  // Asleep with no box: the first message boots it.
  assert.equal(dorks[0]!.state, "sleeping");
  assert.equal(a.id, dorks[0]!.id);
  assert.equal(b.id, dorks[0]!.id);
  assert.equal([a, b].filter((r) => r.created).length, 1);
  assert.equal(await primaryDorkId(env, "org1", "u1"), dorks[0]!.id);
});

test("a base dork skips the bird names the org's dorks already wear", async () => {
  for (const [i, n] of BASE_DORK_NAMES.slice(1).entries()) add(`t${i}`, i, { by: "u2", title: n });
  await ensureBaseDork(env, "org1", { id: "u1" });
  assert.equal(dorksOf("u1")[0]!.title, BASE_DORK_NAMES[0]);
});

test("a member who has a dork gets no base dork", async () => {
  add("mine", 1);
  const r = await ensureBaseDork(env, "org1", { id: "u1" });
  assert.deepEqual(r, { id: "mine", created: false });
  assert.equal(dorksOf("u1").length, 1);
});

test("personal workers move under the new base dork; a teammate's and a dork's workers stay where they are", async () => {
  add("w1", 1, { mode: "code" });
  add("w2", 2, { mode: "chat" });
  add("theirs", 3, { mode: "code", by: "u2" });
  add("d2", 4, { by: "u2" });
  add("kept", 5, { mode: "code", by: "u2", parent: "d2" });
  const { id } = await ensureBaseDork(env, "org1", { id: "u1" });
  assert.equal(parentOf("w1"), id);
  assert.equal(parentOf("w2"), id);
  assert.equal(parentOf("theirs"), null);
  assert.equal(parentOf("kept"), "d2");
});

test("migration 0078 moves personal workers under each member's primary, and running it again changes nothing", async () => {
  add("old", 1);
  add("primary", 2);
  add("w1", 3, { mode: "code" });
  add("w2", 4, { mode: "code", by: "u2" });
  add("child", 5, { mode: "code", parent: "old" });
  await setPrimaryDork(env, "org1", "u1", "primary");
  const sql = readFileSync(dir + "0078_no_personal_profile.sql", "utf8");
  db.exec(sql);
  assert.equal(parentOf("w1"), "primary");
  assert.equal(parentOf("child"), "old");
  // u2 has no dork yet: their worker waits for their base dork (ensureBaseDork).
  assert.equal(parentOf("w2"), null);
  db.exec(sql);
  assert.equal(parentOf("w1"), "primary");
  const { id } = await ensureBaseDork(env, "org1", { id: "u2" });
  assert.equal(parentOf("w2"), id);
});

test("the last dork can be neither archived nor deleted; one of two can", async () => {
  add("d1", 1);
  const row = () => db.prepare("select * from runtime_sessions where id = 'd1'").get() as never;
  assert.equal(await isLastDork(env, row()), true);
  add("d2", 2);
  assert.equal(await isLastDork(env, row()), false);
  add("w", 3, { mode: "code", parent: "d1" });
  assert.equal(await isLastDork(env, db.prepare("select * from runtime_sessions where id = 'w'").get() as never), false);
});

const rowOf = (id: string) => db.prepare("select * from runtime_sessions where id = ?").get(id) as never;

test("with 3 dorks, any one can go; with 1 it stays", async () => {
  add("d1", 1);
  add("d2", 2);
  add("d3", 3);
  // A teammate's dork and a worker count for nobody else's last dork.
  add("theirs", 4, { by: "u2" });
  add("w", 5, { mode: "code", parent: "d1" });
  for (const id of ["d1", "d2", "d3"]) assert.equal(await isLastDork(env, rowOf(id)), false);
  db.prepare("update runtime_sessions set archived = 1 where id = 'd2'").run();
  db.prepare("update runtime_sessions set deleting = 1 where id = 'd3'").run();
  assert.equal(await isLastDork(env, rowOf("d1")), true);
  // A dork already done or being deleted is not the last one.
  assert.equal(await isLastDork(env, rowOf("d2")), false);
  assert.equal(await isLastDork(env, rowOf("d3")), false);
});

test("a dork with no owner is never last", async () => {
  db.prepare("insert into runtime_sessions (id, org_id, title, state, mode, created_at, last_activity_at) values ('orphan', 'org1', 'o', 'idle', 'nerd', 1, 1)").run();
  assert.equal(await isLastDork(env, rowOf("orphan")), false);
});

test("removing the primary promotes the oldest other live dork; removing another leaves it", async () => {
  add("d1", 1);
  add("d2", 2);
  add("d3", 3);
  await setPrimaryDork(env, "org1", "u1", "d2");
  assert.equal(await promotePrimaryAfterRemoval(env, rowOf("d3")), null);
  assert.equal(await primaryDorkId(env, "org1", "u1"), "d2");
  // Promoted at once, even before the archive lands on the row.
  assert.equal(await promotePrimaryAfterRemoval(env, rowOf("d2")), "d1");
  const stored = db.prepare("select dork_id from member_primary_dorks where org_id = 'org1' and user_id = 'u1'").get() as { dork_id: string };
  assert.equal(stored.dork_id, "d1");
});
