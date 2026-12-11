// worker_share (src/runtime/crew.ts): a coordinator attaches one of its workers to its message as a card, through the same crew rpc
// the box's MCP and the Pi brain call. On an in-memory SQLite D1 with every migration.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { crewOp, CrewError } = await import("../../src/runtime/crew.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: Record<string, unknown>;

const session = (id: string, title: string, mode: string, parent: string | null) =>
  db.prepare("insert into runtime_sessions (id, org_id, title, mode, state, created_at, last_activity_at, parent_id) values (?, 'org1', ?, ?, 'idle', 0, 0, ?)").run(id, title, mode, parent);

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
  session("n1", "Dewey", "nerd", null);
  session("w1", "Fix [the] login\nflow", "code", "n1");
  session("w2", "Someone else's worker", "code", "n2");
  db.prepare("update runtime_sessions set location = 'local' where id = 'w2'").run();
});

const share = (from: string, id: string) => crewOp(env as never, { id: from } as never, { tool: "worker_share", args: { id } });

test("a coordinator's worker_share returns the line that attaches its worker as a card", async () => {
  assert.deepEqual(await share("n1", "w1"), { tool: "worker_share", id: "w1", title: "Fix [the] login\nflow", markdown: "[Fix the login flow](dorks-worker:w1)" });
});

test("a worker outside its reach is the same not found as one that does not exist, and a worker cannot share", async () => {
  await assert.rejects(share("n1", "w2"), (e: unknown) => e instanceof CrewError && e.status === 404);
  await assert.rejects(share("n1", "nope"), (e: unknown) => e instanceof CrewError && e.status === 404);
  await assert.rejects(share("w1", "n1"), (e: unknown) => e instanceof CrewError && e.status === 403);
});
