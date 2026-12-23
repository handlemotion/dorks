// Previews whose servers ended (src/runtime/previews.ts hidePreviews), on an in-memory SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { hidePreviews, previewsOf } = await import("../../src/runtime/previews.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);

test("hide_previews removes the named ports of this session only, and refuses anything but ports", async () => {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  const env = { DB: { prepare: (sql: string) => stmt(sql) } } as never;
  for (const id of ["d1", "d2"]) {
    db.prepare("insert into runtime_sessions (id, org_id, title, state, box_id, created_at, last_activity_at) values (?, 'org1', 'Dork', 'working', ?, 0, 0)").run(id, `box-${id}`);
    for (const port of [40169, 41031, 43393])
      db.prepare("insert into runtime_previews (session_id, port, url, title, box_id, created_at) values (?, ?, 'https://p.test/', 'dev', ?, 0)").run(id, port, `box-${id}`);
  }
  const s = { id: "d1", org_id: "org1" } as never;
  assert.deepEqual(await hidePreviews(env, s, { ports: [40169, 41031, 9999] }), { hidden: 2 });
  const left = await previewsOf(env, ["d1", "d2"]);
  assert.deepEqual(
    left.get("d1")?.map((p) => p.port),
    [43393],
  );
  assert.equal(left.get("d2")?.length, 3);
  await assert.rejects(hidePreviews(env, s, { ports: ["1 or 1"] }), /ports must be integers/);
});
