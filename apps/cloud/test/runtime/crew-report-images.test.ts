// Crew reports (src/runtime/crew.ts reportImages, #854): a worker's screenshots in its report become its nerd's, so the nerd's turn loads
// them (chatImages.ts getImage reads only a session's own images) and keeps ids it can forward. On an in-memory SQLite D1 with every migration.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { attachedImages } from "@dorks/shared";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { reportImages } = await import("../../src/runtime/crew.ts");
const { getImage } = await import("../../src/runtime/chatImages.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: Record<string, unknown>;
const SHOT = "a".repeat(32);
const OTHER = "b".repeat(32);
const worker = { id: "w1", org_id: "org1" };
const nerd = { id: "n1" };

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
  db.prepare("insert into org_images (org_id, id, dork_id, import_id, mime, bytes, data, created_at, shared, caption) values ('org1', ?, 'w1', null, 'image/png', 4, ?, 0, 1, 'After')").run(
    SHOT,
    new Uint8Array([1, 2, 3, 4]),
  );
});

const report = (answer: string) => reportImages(env as never, worker, nerd, "rep-1", answer);

test("a worker's screenshot in its report, even in a code block, loads in the nerd's turn and keeps an id to forward", async () => {
  const r = await report("Done.\n\n```\n![After: iPhone, light](dorks-image:" + SHOT + ")\n```");
  assert.equal(r.ids.length, 1);
  const copy = r.ids[0]!.id;
  assert.notEqual(copy, SHOT);
  assert.equal(r.ids[0]!.caption, "After: iPhone, light");
  assert.ok(r.text.includes("dorks-image:" + copy));
  // The nerd's turn, as its bridge builds it: the image loads instead of "could not be loaded".
  const turn = await attachedImages(r.text, (id) => getImage(env as never, "org1", nerd.id, id));
  assert.equal(turn?.images.length, 1);
  assert.equal(turn?.images[0]!.data, "AQIDBA==");
  assert.ok(!turn?.text.includes("could not be loaded"));
  // Not shared: it does not show in the nerd's Artifacts.
  assert.deepEqual({ ...(db.prepare("select dork_id, shared, caption from org_images where id = ?").get(copy) as object) }, { dork_id: "n1", shared: 0, caption: "After" });
});

test("the same report again copies nothing twice", async () => {
  const a = await report("![x](dorks-image:" + SHOT + ")");
  const b = await report("![x](dorks-image:" + SHOT + ")");
  assert.equal(a.ids[0]!.id, b.ids[0]!.id);
  assert.equal((db.prepare("select count(*) n from org_images where dork_id = 'n1'").get() as { n: number }).n, 1);
});

test("an image the worker does not hold keeps its id, listed so the nerd can still forward it", async () => {
  const r = await report("![elsewhere](dorks-image:" + OTHER + ")");
  assert.deepEqual(r.ids, [{ id: OTHER, caption: "elsewhere" }]);
  assert.equal(r.text, "![elsewhere](dorks-image:" + OTHER + ")");
});

test("a report without images is left alone", async () => {
  assert.deepEqual(await report("Fixed it."), { text: "Fixed it.", ids: [] });
});
