import { z } from "zod";

/** What a sleeping worker can wait on durably on the Worker (apps/cloud/src/runtime/waits.ts, docs/autonomy.md). */
export const dorkWaitKind = z.enum(["timer", "github_run", "simulator_build", "dork"]);
export type DorkWaitKind = z.infer<typeof dorkWaitKind>;

/** One active durable wait on a worker (`Dork.waits`): shown in the chat while the worker sleeps so it does not read as dead. */
export const dorkWait = z.object({
  id: z.string(),
  kind: dorkWaitKind,
  label: z.string(),
  note: z.string().optional(),
  dueAt: z.number().optional(),
  createdAt: z.number(),
});
export type DorkWait = z.infer<typeof dorkWait>;

/** Short status line for a worker asleep or idle on one or more durable waits. */
export function waitStatusLine(waits: readonly Pick<DorkWait, "kind" | "label" | "dueAt">[], now = Date.now()): string {
  if (waits.length === 0) return "";
  if (waits.length > 1) return `Waiting on ${waits.length} items`;
  const w = waits[0]!;
  if (w.kind === "timer" && typeof w.dueAt === "number") {
    const remMs = w.dueAt - now;
    if (remMs <= 60_000) return w.label ? `Waiting for ${w.label}` : "Waking soon";
    const mins = Math.ceil(remMs / 60_000);
    const when = mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ""}`;
    return w.label ? `Waiting for ${w.label} (${when})` : `Waking in ${when}`;
  }
  return `Waiting for ${w.label}`;
}
