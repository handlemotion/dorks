// When a member's dorks mark quiet workers done (src/runtime/autoResolve.ts, migration 0072): one setting per member, backfilled from
// the values their dorks held, and read by the sweep for the member who started the dork. On an in-memory SQLite D1.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "vite-plus/test";
import { autoResolveSweep, DEFAULT_AUTO_RESOLVE_HOURS, memberAutoResolveHours, setMemberAutoResolveHours } from "../../src/runtime/autoResolve.ts";

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
const MIGRATION = "0072_member_auto_resolve.sql";
const files = readdirSync(dir)
  .filter((n) => n.endsWith(".sql"))
  .sort();
let db: DatabaseSync;
let env: never;

const open = (upTo: (f: string) => boolean) => {
  db = new DatabaseSync(":memory:");
  for (const f of files.filter(upTo)) db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async <T>() => (db.prepare(sql).get(...(binds as never[])) as T | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql) } } as never;
  db.prepare(`insert into "organization" (id, name, slug, "createdAt") values ('org1', 'Org', 'org', 0)`).run();
};

const add = (id: string, at: number, o: { mode?: string; parent?: string; by?: string; hours?: number | null; state?: string } = {}) =>
  db
    .prepare("insert into runtime_sessions (id, org_id, title, state, mode, parent_id, created_by, created_at, last_activity_at, auto_resolve_hours) values (?, 'org1', ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, id, o.state ?? "idle", o.mode ?? "nerd", o.parent ?? null, o.by ?? "u1", at, at, o.hours ?? null);

beforeEach(() => open(() => true));

test("the migration keeps the value a member's dorks held most often, the newest dork's on a tie, and leaves default members alone", () => {
  open((f) => f < MIGRATION);
  add("a1", 1, { hours: 48 });
  add("a2", 2, { hours: 48 });
  add("a3", 3, { hours: 0 });
  add("b1", 1, { by: "u2", hours: 6 });
  add("b2", 2, { by: "u2", hours: 0 });
  add("c1", 1, { by: "u3" });
  add("w1", 4, { by: "u4", mode: "code", hours: 12 });
  db.exec(readFileSync(dir + MIGRATION, "utf8"));
  const rows = Object.fromEntries(
    (db.prepare("select user_id, auto_resolve_hours from member_settings order by user_id").all() as { user_id: string; auto_resolve_hours: number }[]).map((r) => [r.user_id, r.auto_resolve_hours]),
  );
  assert.deepEqual(rows, { u1: 48, u2: 0 });
});

test("a member's threshold is the default until they set it, and null puts it back", async () => {
  assert.equal(await memberAutoResolveHours(env, "u1"), DEFAULT_AUTO_RESOLVE_HOURS);
  await setMemberAutoResolveHours(env, "u1", 168);
  assert.equal(await memberAutoResolveHours(env, "u1"), 168);
  assert.equal(await memberAutoResolveHours(env, "u2"), DEFAULT_AUTO_RESOLVE_HOURS);
  await setMemberAutoResolveHours(env, "u1", null);
  assert.equal(await memberAutoResolveHours(env, "u1"), DEFAULT_AUTO_RESOLVE_HOURS);
});

test("the sweep reads the member's setting, not the dork's: Never leaves every one of their dorks' workers alone", async () => {
  add("d1", 1, { hours: 6 });
  add("w1", 1, { mode: "code", parent: "d1" });
  await setMemberAutoResolveHours(env, "u1", 0);
  assert.deepEqual(await autoResolveSweep(env as never, 10 * 86_400_000), []);
  assert.equal((db.prepare("select auto_resolved_at from runtime_sessions where id = 'w1'").get() as { auto_resolved_at: number | null }).auto_resolved_at, null);
});
