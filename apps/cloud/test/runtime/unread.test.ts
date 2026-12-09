// Unread chats (src/runtime/lifecycle.ts dispatch): a finished turn marks the chat unread, except one that said nothing (its reply was
// only `(pass)` or `NOTHING NEW`; the bridge's turn_idle says `quiet`). On an in-memory SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { dispatch } = await import("../../src/runtime/lifecycle.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: Record<string, unknown>;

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
  db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, created_at, last_activity_at) values ('d1', 'org1', 'Dork', 'working', 'box1', 0, 0)").run();
});

const unread = () => {
  const r = db.prepare("select replied_at, read_at from runtime_sessions where id = 'd1'").get() as { replied_at: number | null; read_at: number | null };
  return r.replied_at != null && r.replied_at > (r.read_at ?? 0);
};

test("a finished turn marks the chat unread", async () => {
  const r = await dispatch(env as never, "d1", { t: "turn_idle" }, { preview: "Done: CI is green again." });
  assert.equal(r?.state, "idle");
  assert.equal(unread(), true);
});

test("a turn that said nothing leaves the chat read; the next one that says something marks it", async () => {
  const r = await dispatch(env as never, "d1", { t: "turn_idle" }, { preview: "(pass)", quiet: true });
  assert.equal(r?.state, "idle");
  assert.equal(unread(), false);
  await dispatch(env as never, "d1", { t: "turn_started" });
  await dispatch(env as never, "d1", { t: "turn_idle" }, { preview: "The deploy failed." });
  assert.equal(unread(), true);
});
