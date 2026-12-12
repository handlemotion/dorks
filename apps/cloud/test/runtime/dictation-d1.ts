// What the dictation tests share: a D1 over node:sqlite, and the tables dictation reads besides its own.
import type { DatabaseSync } from "node:sqlite";

/** What the plan and the limits read, as migrations 0004 and 0002 made them. */
export const OTHER_TABLES = `
  create table "subscription" ("id" text not null primary key, "plan" text not null, "referenceId" text not null, "stripeCustomerId" text, "stripeSubscriptionId" text, "status" text not null, "periodStart" date, "periodEnd" date, "trialStart" date, "trialEnd" date);
  create table rate_limits (key text primary key, window_start integer not null, count integer not null);`;

/** A D1 over the SQLite database, as far as the Worker's dictation uses one. */
export function d1(db: DatabaseSync) {
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async <T>() => (db.prepare(sql).get(...(binds as never[])) as T | undefined) ?? null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(binds as never[])) as T[] }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql) };
}
