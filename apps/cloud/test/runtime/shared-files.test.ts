// Files a dork shares (src/runtime/sharedFiles.ts): stored for the org, downloaded as an attachment, and kept by the dork whose worker
// made them. On an in-memory SQLite D1 with every migration and a Map for the bucket.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { MAX_SHARED_FILE_BYTES } from "@dorks/shared";
import { beforeEach, test } from "vite-plus/test";
import { MAX_SHARED_FILES, releaseSessionSharedFiles, serveFile, shareFile } from "../../src/runtime/sharedFiles.ts";

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let store: Map<string, Uint8Array>;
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
  store = new Map();
  env = {
    DB: { prepare: (sql: string) => stmt(sql) },
    NERD_STATE: {
      put: async (k: string, v: Uint8Array) => void store.set(k, v),
      get: async (k: string) => (store.has(k) ? { body: store.get(k), size: store.get(k)!.length } : null),
      delete: async (ks: string[]) => ks.forEach((k) => store.delete(k)),
    },
  } as never;
});

const bytes = new Uint8Array([0x50, 0x4b, 0, 255]);

test("a shared file downloads byte for byte, as an attachment, only for its org", async () => {
  const f = await shareFile(env, "org1", "w1", "../Q4 (final) é.xlsx", bytes);
  assert.equal(f.name, "Q4 (final) é.xlsx");
  const res = (await serveFile(env, "org1", f.id))!;
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), bytes);
  assert.equal(res.headers.get("content-disposition"), "attachment; filename*=UTF-8''Q4%20%28final%29%20%C3%A9.xlsx");
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await serveFile(env, "org2", f.id), null);
  assert.equal(await serveFile(env, "org1", "../x"), null);
});

test("a call that runs again shares the same file", async () => {
  const a = await shareFile(env, "org1", "d1", "a.md", bytes, "call-1");
  const b = await shareFile(env, "org1", "d1", "a.md", bytes, "call-1");
  assert.equal(a.id, b.id);
  assert.equal(store.size, 1);
});

test("empty and oversized files are refused", async () => {
  await assert.rejects(shareFile(env, "org1", "w1", "a.md", new Uint8Array()), /empty/);
  await assert.rejects(shareFile(env, "org1", "w1", "a.zip", new Uint8Array(MAX_SHARED_FILE_BYTES + 1)), /25 MB/);
  assert.equal(store.size, 0);
});

test("a session keeps its newest files", async () => {
  const add = db.prepare("insert into org_files (org_id, id, dork_id, name, bytes, created_at) values ('org1', ?, 'w1', 'a.md', 1, ?)");
  for (let i = 0; i < MAX_SHARED_FILES; i++) add.run(String(i), i);
  await shareFile(env, "org1", "w1", "new.md", bytes);
  assert.equal((db.prepare("select count(*) n from org_files").get() as { n: number }).n, MAX_SHARED_FILES);
  assert.equal(db.prepare("select 1 from org_files where id = '0'").get(), undefined);
});

test("a deleted worker's files stay with its dork; a deleted dork's go", async () => {
  db.exec("pragma foreign_keys = off");
  const cols = (db.prepare("pragma table_info(runtime_sessions)").all() as { name: string; notnull: number; dflt_value: unknown; type: string }[]).filter((c) => c.notnull && c.dflt_value === null);
  const session = (id: string, parent: string | null) => {
    const row: Record<string, unknown> = Object.fromEntries(cols.map((c) => [c.name, /int/i.test(c.type) ? 0 : "x"]));
    Object.assign(row, { id, org_id: "org1", parent_id: parent });
    const keys = Object.keys(row);
    db.prepare(`insert into runtime_sessions (${keys.join(", ")}) values (${keys.map(() => "?").join(", ")})`).run(...(Object.values(row) as never[]));
  };
  session("d1", null);
  session("w1", "d1");
  const f = await shareFile(env, "org1", "w1", "a.md", bytes);
  await releaseSessionSharedFiles(env, "org1", "w1");
  assert.ok(await serveFile(env, "org1", f.id));
  await releaseSessionSharedFiles(env, "org1", "d1");
  assert.equal(await serveFile(env, "org1", f.id), null);
  assert.equal(store.size, 0);
});
