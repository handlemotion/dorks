import { createHash, randomBytes } from "node:crypto";
import { bridgeSecret } from "@dorks/core/bridgeAuth";
import { fail, type App } from "../app";
import { getDork, runtimeOf, type DorkRow } from "../data";
import { boatKey } from "./settings";
import { boxSecretValues } from "./bridge";
import { diag, diagTail } from "./diagnostics";
import type { By } from "./team";

// Debugging (docs/debugging.md). A dork's agent reads, read-only, what this server and the box provider know about a dork: its
// state and runtime, its timers, the private diagnostics log (services/diagnostics.ts), the sandbox from outside (Boat's state,
// processes and recorded command output) and its transcript. Its own dork always; another one only with a debug ID the owner copied
// from that chat's menu and pasted to it. The ID is the permission: a chat id alone grants nothing, and the ID expires.
//
// The server reads Boat with its own credential; the agent never holds it. Everything returned is scrubbed of the secret values
// the target box was given, the target's bridge secret, the Boat key and well-known token shapes.

export const DEBUG_ID_TTL_MS = 24 * 60 * 60_000;
const DEBUG_ID = /^dbg_[0-9a-f]{32}$/;
const MAX_TRANSCRIPT = 50;
const EVENT_CHARS = 3_000;
const LOG_CHARS = 64 * 1024;
const MIN_SECRET = 8;

const hashOf = (id: string) => createHash("sha256").update(id).digest("hex");

/** A new debug ID for `dorkId`. Only its hash is stored; expired ones are dropped on the way. */
export function mintDebugId(app: App, dorkId: string, by?: By): { debugId: string; expiresAt: number } {
  const dork = getDork(app.db, dorkId);
  if (!dork || dork.deleting) fail("not_found", "dork not found");
  const now = app.now();
  const debugId = "dbg_" + randomBytes(16).toString("hex");
  app.db.tx(() => {
    app.db.run("DELETE FROM debug_ids WHERE expires_at <= ?", now);
    app.db.run("INSERT INTO debug_ids (hash, dork_id, created_by, expires_at, created_at) VALUES (?, ?, ?, ?, ?)", hashOf(debugId), dorkId, by?.id ?? null, now + DEBUG_ID_TTL_MS, now);
  });
  return { debugId, expiresAt: now + DEBUG_ID_TTL_MS };
}

/** The dork an op is about: the caller's own, or the one a live debug ID names. */
function target(app: App, callerId: string, debugId: unknown): DorkRow {
  let id = callerId;
  if (debugId !== undefined && debugId !== null && debugId !== "") {
    const raw = typeof debugId === "string" ? debugId.trim() : "";
    const row = DEBUG_ID.test(raw) ? app.db.get<{ dork_id: string }>("SELECT dork_id FROM debug_ids WHERE hash = ? AND expires_at > ?", hashOf(raw), app.now()) : undefined;
    if (!row) fail("forbidden", "That debug ID is unknown or expired. Ask the owner to open that chat's ••• menu, choose Copy, then Debug ID, and paste it to you.");
    id = row.dork_id;
  }
  const dork = getDork(app.db, id);
  if (!dork || dork.deleting) fail("not_found", "That chat no longer exists.");
  return dork;
}

// ---------------------------------------------------------------- scrubbing

/** Well-known token shapes, for secrets this server never saw (one the agent was handed, or printed). `$1` keeps a prefix. */
const TOKEN_SHAPES: [RegExp, string][] = [
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, "[redacted]"],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g, "[redacted]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[redacted]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[redacted]"],
  [/(\b[Bb]earer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[redacted]"],
  [/([?&](?:_token|token|access_token|key|sig|signature)=)[^&\s"']+/g, "$1[redacted]"],
];

/** Scrubs `dork`'s secrets (none without one), the Boat key and well-known token shapes. Also feedback's (services/feedback.ts). */
export async function scrubberFor(app: App, dork?: DorkRow): Promise<(text: string) => string> {
  const values = new Set<string>();
  const add = (v: string | undefined | null) => v && v.length >= MIN_SECRET && values.add(v);
  if (dork) {
    for (const v of await boxSecretValues(app, dork).catch(() => [])) add(v);
    add(await bridgeSecret(app.cfg.bridgeSecretKey, dork.id).catch(() => undefined));
  }
  add(await boatKey(app).catch(() => undefined));
  const sorted = [...values].sort((a, b) => b.length - a.length);
  return (text) => {
    let out = text;
    for (const s of sorted) if (out.includes(s)) out = out.split(s).join("[redacted]");
    for (const [re, to] of TOKEN_SHAPES) out = out.replace(re, to);
    return out;
  };
}

/** Scrubs every string in a JSON value. */
const scrubDeep = (v: unknown, scrub: (s: string) => string): unknown =>
  typeof v === "string"
    ? scrub(v)
    : Array.isArray(v)
      ? v.map((x) => scrubDeep(x, scrub))
      : v && typeof v === "object"
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrubDeep(x, scrub)]))
        : v;

const iso = (ms: number | undefined | null) => (ms ? new Date(ms).toISOString() : null);

// ---------------------------------------------------------------- the agent's side (bridge op `debug`)

export async function debugOp(app: App, callerId: string, args: Record<string, unknown>): Promise<unknown> {
  const action = args.action;
  if (action !== "inspect" && action !== "logs" && action !== "transcript") fail("invalid", "action must be inspect, logs or transcript.");
  const dork = target(app, callerId, args.debugId);
  if (dork.id !== callerId) diag(app, dork.id, "debug_read", { by: callerId, action });
  const scrub = await scrubberFor(app, dork);
  const result = action === "inspect" ? await inspect(app, dork) : action === "logs" ? await logs(app, dork, args) : transcript(app, dork, args);
  return scrubDeep(result, scrub);
}

async function inspect(app: App, dork: DorkRow) {
  const rt = runtimeOf(app.db, dork.id);
  const timers = app.db.all<{ name: string; due_at: number }>("SELECT name, due_at FROM timers WHERE owner = ? ORDER BY due_at", dork.id);
  const commands = app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM commands WHERE dork_id = ? AND acked = 0", dork.id)?.n ?? 0;
  const events = app.db.get<{ n: number; last: number | null }>("SELECT COUNT(*) AS n, MAX(seq) AS last FROM events WHERE dork_id = ?", dork.id);
  return {
    chat: {
      id: dork.id,
      title: dork.title,
      state: dork.state,
      archived: dork.archived,
      location: dork.location,
      provider: dork.provider,
      mode: dork.mode,
      model: dork.agentModel ?? dork.model ?? null,
      repo: dork.repo || null,
      branch: dork.branch || null,
      prUrl: dork.prUrl ?? null,
      boxId: dork.boxId ?? null,
      buildId: dork.buildId ?? null,
      createdAt: iso(dork.createdAt),
      lastActivityAt: iso(dork.lastActivityAt),
    },
    runtime: {
      bridgeSeenAt: iso(rt.bridgeSeenAt),
      bridgeLost: rt.bridgeLost,
      opGen: rt.opGen,
      pause: rt.pause ?? null,
      pauseRetries: rt.pauseRetries,
      sleepMinutes: rt.sleepMinutes,
      queueHold: rt.queueHold,
      unackedCommands: commands,
    },
    timers: timers.map((t) => ({ name: t.name, dueAt: iso(t.due_at) })),
    transcript: { events: events?.n ?? 0, lastSeq: events?.last ?? 0 },
    diagnostics: diagTail(app, dork.id, 100).map((d) => ({ at: iso(d.ts), kind: d.kind, ...d.detail, ...(d.count > 1 ? { times: d.count } : {}) })),
    box: await boxView(app, dork),
  };
}

async function boxView(app: App, dork: DorkRow) {
  if (!dork.boxId) return { note: "This chat has no sandbox now (never started, or its box was replaced or deleted)." };
  if (dork.location === "local") return { note: "This chat runs on the owner's computer, not in a sandbox." };
  const box = await app.getBox(dork.location);
  if (!box.inspect) return { note: `The box provider (${app.cfg.boxProvider}) has nothing to report from outside the box.` };
  try {
    return await box.inspect(dork.boxId);
  } catch (e) {
    return { error: e instanceof Error ? e.message.slice(0, 300) : "could not read the sandbox" };
  }
}

async function logs(app: App, dork: DorkRow, args: Record<string, unknown>) {
  const commandId = typeof args.commandId === "string" ? args.commandId.trim() : "";
  if (!commandId) fail("invalid", "commandId is required: take one from debug_inspect's box.history (cmd_…).");
  const stream = args.stream === "stderr" ? "stderr" : "stdout";
  const offset = typeof args.offset === "number" && Number.isInteger(args.offset) && args.offset > 0 ? args.offset : 0;
  if (!dork.boxId || dork.location === "local") fail("not_found", "This chat has no sandbox to read logs from.");
  const box = await app.getBox(dork.location);
  if (!box.commandLog) fail("not_configured", "The box provider keeps no command output.");
  const page = await box.commandLog(dork.boxId, commandId, { stream, offset }).catch((e: unknown) => fail("failed", e instanceof Error ? e.message.slice(0, 300) : "could not read the log"));
  // Long output: the start of this page, and where to continue.
  const data = page.data.length > LOG_CHARS ? page.data.slice(0, LOG_CHARS) : page.data;
  const nextOffset = page.data.length > LOG_CHARS ? offset + Buffer.byteLength(data) : page.nextOffset;
  return { commandId, stream, offset, nextOffset, size: page.size, done: page.done && nextOffset >= page.size, data };
}

function transcript(app: App, dork: DorkRow, args: Record<string, unknown>) {
  const limit = typeof args.limit === "number" && Number.isInteger(args.limit) ? Math.min(Math.max(args.limit, 1), MAX_TRANSCRIPT) : 20;
  const before = typeof args.beforeSeq === "number" && Number.isInteger(args.beforeSeq) ? args.beforeSeq : Number.MAX_SAFE_INTEGER;
  const rows = app.db.all<{ seq: number; ts: number; body: string }>(
    "SELECT seq, ts, body FROM events WHERE dork_id = ? AND seq < ? AND json_extract(body, '$.type') != 'assistant_delta' ORDER BY seq DESC LIMIT ?",
    dork.id,
    before,
    limit,
  );
  const events = rows.reverse().map((r) => ({ seq: r.seq, at: iso(r.ts), event: r.body.length > EVENT_CHARS ? r.body.slice(0, EVENT_CHARS) + "…" : r.body }));
  return { chatId: dork.id, title: dork.title, events, ...(rows.length === limit && events[0] ? { olderBeforeSeq: events[0].seq } : {}) };
}
