// Provider subscription usage storage & burn-rate estimation (src/runtime/providerUsage.ts, appRoutes.ts):
// verifies D1 snapshot merging, expired window pruning, session-equivalent burn estimation, and that
// orgUsage never sends spoofed requests to api.anthropic.com.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { SESSION_WINDOW_MINUTES, WEEKLY_WINDOW_MINUTES } from "@dorks/shared";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock("cloudflare:sockets", () => ({
  connect: () => {
    throw new Error("no sockets in tests");
  },
}));

const { readProviderUsage, recordProviderUsage } = await import("../../src/runtime/providerUsage.ts");
const { orgUsage } = await import("../../src/runtime/appRoutes.ts");
const { setSecret } = await import("../../src/runtime/secrets.ts");

const migration = readFileSync(decodeURIComponent(new URL("../../migrations/0087_provider_usage.sql", import.meta.url).pathname), "utf8");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2027, 0, 2, 14, 35, 0);

let db: DatabaseSync;
let env: any;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = {
    DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) },
    ORG_SECRETS_KEK: randomBytes(32).toString("base64"),
  };
  db.exec("create table org_secrets (org_id text not null, name text not null, value_enc text not null, updated_by text, updated_at integer not null, primary key (org_id, name))");
  db.exec(migration);
});

test("merges partial Claude stream snapshots, drops expired windows, and estimates session burn rate", async () => {
  const weeklyReset = NOW + 4 * DAY + 7 * HOUR;
  const s1Reset = NOW - 10 * HOUR;
  const s2Reset = NOW - 4 * HOUR;
  const s3Reset = NOW + 3 * HOUR;

  await recordProviderUsage(
    env,
    "org-personal",
    "claude",
    {
      session: { used: 0.0, resetsAt: s1Reset, windowMinutes: SESSION_WINDOW_MINUTES },
      weekly: { used: 0.1, resetsAt: weeklyReset, windowMinutes: WEEKLY_WINDOW_MINUTES },
      source: "claude-stream",
    },
    s1Reset - 4 * HOUR,
  );
  await recordProviderUsage(
    env,
    "org-personal",
    "claude",
    {
      session: { used: 0.5, resetsAt: s1Reset, windowMinutes: SESSION_WINDOW_MINUTES },
      weekly: { used: 0.18, resetsAt: weeklyReset, windowMinutes: WEEKLY_WINDOW_MINUTES },
      source: "claude-stream",
    },
    s1Reset - 1 * HOUR,
  );
  await recordProviderUsage(
    env,
    "org-personal",
    "claude",
    {
      session: { used: 0.1, resetsAt: s2Reset, windowMinutes: SESSION_WINDOW_MINUTES },
      weekly: { used: 0.2, resetsAt: weeklyReset, windowMinutes: WEEKLY_WINDOW_MINUTES },
      source: "claude-stream",
    },
    s2Reset - 4 * HOUR,
  );
  await recordProviderUsage(
    env,
    "org-personal",
    "claude",
    {
      session: { used: 0.6, resetsAt: s2Reset, windowMinutes: SESSION_WINDOW_MINUTES },
      weekly: { used: 0.27, resetsAt: weeklyReset, windowMinutes: WEEKLY_WINDOW_MINUTES },
      source: "claude-stream",
    },
    s2Reset - 1 * HOUR,
  );
  // Partial 5-hour update keeps the stored unexpired weekly window.
  await recordProviderUsage(
    env,
    "org-personal",
    "claude",
    {
      session: { used: 0.04, resetsAt: s3Reset, windowMinutes: SESSION_WINDOW_MINUTES },
      source: "claude-stream",
    },
    NOW,
  );

  const read = await readProviderUsage(env, "org-personal", "claude", NOW);
  assert.ok(read);
  assert.equal(read.session?.used, 0.04);
  assert.equal(read.weekly?.used, 0.27);
  assert.equal(read.sessionBurnWeeklyPct, 15);
  assert.equal(read.sessionBurnSamples, 2);

  // Once the 5-hour window expires, it is pruned while the weekly window remains.
  const later = await readProviderUsage(env, "org-personal", "claude", s3Reset + 1000);
  assert.ok(later);
  assert.equal(later.session, undefined);
  assert.equal(later.weekly?.used, 0.27);
});

test("orgUsage reads stored Claude snapshots without ever calling api.anthropic.com", async () => {
  const now = Date.now();
  await setSecret(env, "org-personal", "CLAUDE_CODE_OAUTH_TOKEN", "sk-ant-oat01-test", "alice");
  await recordProviderUsage(
    env,
    "org-personal",
    "claude",
    {
      session: { used: 0.12, resetsAt: now + 2 * HOUR, windowMinutes: SESSION_WINDOW_MINUTES },
      weekly: { used: 0.31, resetsAt: now + 3 * DAY, windowMinutes: WEEKLY_WINDOW_MINUTES },
      source: "claude-stream",
    },
    now,
  );

  const calledUrls: string[] = [];
  const fakeFetch: typeof fetch = async (url) => {
    calledUrls.push(url instanceof Request ? url.url : url instanceof URL ? url.href : url);
    return new Response("{}", { status: 200 });
  };

  const result = await orgUsage(env, "org-personal", fakeFetch, "org-personal", "org-personal");
  assert.deepEqual(calledUrls, []);
  assert.equal(result.connected?.claude, true);
  assert.equal(result.claude?.session?.used, 0.12);
  assert.equal(result.claude?.weekly?.used, 0.31);
});
