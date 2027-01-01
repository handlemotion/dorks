// The session lifecycle on D1 (docs/org-runtime.md, "The Worker"): core/machine.ts unchanged, driven by a compare-and-set.
// D1 has batches, not interactive transactions, so a transition reads the row, reduces, and writes the new state, its timers and
// its box jobs in one atomic batch whose first statement only matches the version it read. Every other statement checks that
// the row now carries this attempt's own `last_op`: D1 does not roll a batch back because one statement matched nothing, and a
// version check alone would also pass for a loser once the winner had bumped the version. A lost race reads again.
import type { SessionRuntime } from "@dorks/shared/modelProviders";
import { reduce, type Input, type MachineEffect, type Result } from "./core";
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import { claimImages } from "./chatImages";
import { DEFAULT_CLAUDE_MODEL } from "@dorks/shared/claudeModels";
import { freshDorkName } from "@dorks/shared/dorkVoice";
import { TITLE_MAX, titleFromMessage, type MessageContext } from "@dorks/shared";
import { waitUntil } from "cloudflare:workers";
import type { Laps } from "./serverTiming";
import { brainOf } from "./brainRef";
import { attachHeldToCommand, heldEventsDigest, heldSessionEvents } from "./heldEvents";
import { indexMessage, userMessageText } from "./messageSearch";

export type SessionRow = {
  id: string;
  org_id: string;
  title: string;
  provider: string;
  github_user_id?: number | null;
  state: string;
  archived: number;
  deleting: number;
  queued: number;
  box_id: string | null;
  /** When the current box's bridge first connected (migration 0026); null until it does. */
  bridge_connected_at?: number | null;
  /** The bridge's last authenticated call (migration 0027): its 30 s heartbeat keeps it fresh while the box is up. */
  bridge_seen_at?: number | null;
  boat_renewed_at?: number | null;
  op_gen: number;
  preview: string | null;
  last_error: string | null;
  version: number;
  /** Migration 0027: a Stop holds the queue; replied/read times for `unread`. */
  queue_hold?: number;
  replied_at?: number | null;
  read_at?: number | null;
  /** Migration 0062 (routines): when the owner last wrote, and what started the current turn ('owner' or 'job'). */
  owner_said_at?: number | null;
  turn_by?: string | null;
  created_at: number;
  last_activity_at: number;
  /** Migration 0049: the member whose own subscriptions the agent may use (src/runtime/agentAccounts.ts); null: the workspace's. */
  account_user_id?: string | null;
  /** Migration 0076 (src/runtime/resize.ts): the size the box is on, and a resize under way (JSON). */
  machine_size?: string | null;
  resizing?: string | null;
};

export type JobKind = "create" | "resume" | "pause" | "replace" | "destroy" | "resize";
export type BoxJob = { jobId: string };

export const DEFAULT_SLEEP_MS = 5 * 60_000;
/** A box that does not come up (or back) within this long fails the session (watchdog), as in apps/server. */
export const WATCHDOG_MS = 10 * 60_000;
const ATTEMPTS = 6;

/** Which machine effects are Boat calls, and the job each becomes. */
const BOX_EFFECTS: Partial<Record<MachineEffect, JobKind>> = { create_box: "create", replace_box: "replace", resume_box: "resume", pause_box: "pause" };

export const sleepMs = (env: RuntimeEnv) => {
  const ms = Number(env.RUNTIME_SLEEP_MS);
  return Number.isFinite(ms) && ms > 0 ? ms : DEFAULT_SLEEP_MS;
};

export const getSession = (env: RuntimeEnv, id: string) => env.DB.prepare("select * from runtime_sessions where id = ?").bind(id).first<SessionRow>();

/** What a transition may change besides the state: the facts the input brings (a queued message, a turn's preview, an error). */
export type Patch = {
  queued?: boolean;
  preview?: string;
  error?: string | null;
  /** A command for the bridge, published only if this transition is accepted (runtime_command_outbox). */
  command?: { cid: string; body: string; by: string };
  /** A member wrote in the chat: it is read (apps/server's persistUserMessage). */
  read?: boolean;
  /** The turn ending here said nothing (its reply was only `(pass)` or `NOTHING NEW`): it does not make the chat unread. */
  quiet?: boolean;
  /**
   * Send now's Stop (api.ts sendFirst): applies only while this queued message is still first, since a turn end that released it
   * meanwhile already sent it; and it holds nothing, so the stopped turn's end sends it.
   */
  sendFirst?: string;
  /**
   * The caller answers once the transition has landed (the message is in the outbox, the box job in its table): the command's
   * append to s2, the job's Queue backup and the org feed's invalidation go out after the response (waitUntil). What an invocation
   * cut short leaves unsent, the cron sends (timers.ts).
   */
  defer?: boolean;
  /**
   * The session's row and its first queued message as the caller just read them, for the first attempt: one round trip to D1 less.
   * A stale one fails the version check like any other, and both are read again.
   */
  seen?: { row: SessionRow; next: Queued | null };
  /** The request's Server-Timing laps (serverTiming.ts): each awaited step of the transition ends one. */
  laps?: Laps;
};

export type Queued = { id: string; text: string; by_id: string | null; by_name: string | null };

/** The first message queued for the end of the current turn (runtime_queued_messages, in the queue's order), or null. */
export const nextQueued = (env: RuntimeEnv, sessionId: string) =>
  env.DB.prepare("select id, text, by_id, by_name from runtime_queued_messages where session_id = ? order by position, created_at, rowid limit 1").bind(sessionId).first<Queued>();

/** Keeps work going after the response (waitUntil); outside a Worker invocation (tests) the promise simply runs. */
function later(work: Promise<unknown>) {
  try {
    waitUntil(work);
  } catch {
    // no invocation to extend
  }
}

/**
 * The user_message command a queued (or typed) message becomes: a CommandFrame whose id is its cid (packages/shared commandFrame).
 * `cid`: the sending client's id for it, when it gave one. `context`: what the sender's device said about when and where they are
 * (messageContext.ts), already parsed; the agent reads it as a line after the text, the transcript never shows it. `held`: held
 * worker reports (crew.ts heldDigest) riding along with a message to a coordinator; never shown in the transcript.
 */
export function messageCommand(
  text: string,
  by: { id: string; name: string } | null,
  { cid = crypto.randomUUID().replaceAll("-", ""), context, held }: { cid?: string; context?: MessageContext; held?: string } = {},
) {
  const frame = { t: "user_message", id: cid, text, ...(by ? { by: { id: by.id, name: by.name } } : {}), ...(context ? { context } : {}), ...(held ? { held } : {}) };
  return { cid, body: JSON.stringify(frame), by: by?.id ?? "automation" };
}

/**
 * Applies one input to a session. Returns the machine's result, or null when the session is gone or being deleted. A refused input
 * (`rejected`, a message to an archived session) writes nothing. Box jobs are sent to the Queue once the batch has landed.
 */
export async function dispatch(env: RuntimeEnv, id: string, input: Input, patch: Patch = {}, expectedGeneration?: number): Promise<Result | null> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    // The queue (apps/server lifecycle/dispatch.ts): a waiting message the machine releases at a turn boundary, unless a Stop holds it.
    // Queueing or taking a message bumps the version, so the one read here is still there if this transition lands. Both reads go
    // together: the write below checks the version either way.
    const [row, next] = attempt === 0 && patch.seen ? [patch.seen.row, patch.seen.next] : await Promise.all([getSession(env, id), nextQueued(env, id)]);
    patch.laps?.lap("read");
    if (!row || row.deleting || (expectedGeneration !== undefined && row.op_gen !== expectedGeneration)) return null;
    let queued = patch.queued ?? !!row.queued;
    if (patch.sendFirst !== undefined && next?.id !== patch.sendFirst) return { state: row.state as never, archived: !!row.archived, effects: [] };
    const r = reduce({ state: row.state as never, archived: !!row.archived, hasBox: !!row.box_id, queued, waiting: !!next && !row.queue_hold }, input);
    if (r.rejected) return r;
    const released = r.effects.includes("release_queue") && next ? next : null;
    const commands = patch.command ? [{ ...patch.command }] : [];
    if (released) {
      commands.push(messageCommand(released.text, released.by_id ? { id: released.by_id, name: released.by_name ?? "" } : null));
      queued = true; // the released message is in flight until the bridge acks it
    }
    // Status-only PR updates held while idle ride along on the next turn-starting command (`frame.held`, invisible in the transcript),
    // marked delivered atomically if this transition lands.
    let heldDelivered: { cid: string }[] = [];
    if (commands.length) {
      const target = commands.findIndex((c) => attachHeldToCommand(c.body, "") !== null);
      if (target >= 0) {
        const held = await heldSessionEvents(env, id);
        if (held.length) {
          const body = attachHeldToCommand(commands[target]!.body, heldEventsDigest(held.map((h) => h.text)));
          if (body) {
            commands[target] = { ...commands[target]!, body };
            heldDelivered = held;
          }
        }
      }
    }
    // A Stop with messages queued holds them for the turn it stopped; that turn's end lets them go again. Send now's Stop holds
    // nothing: the message it put first goes out as soon as the turn ends.
    const hold = r.effects.includes("interrupt_agent") ? (next && patch.sendFirst === undefined ? 1 : 0) : input.t === "turn_idle" && row.state === "working" ? 0 : (row.queue_hold ?? 0);
    // A finished turn is unread until a member opens the chat (POST /read) or writes in it; one that said nothing is not.
    const replied = input.t === "turn_idle" && row.state === "working" && r.state === "idle" && !patch.quiet;
    const read = !!patch.read || !!released;
    // Routines (automations/standing.ts): the owner's own word (a message, or an answer on a card) restarts the silence clock; what
    // started a turn decides whether its reply is unprompted. A routine's wake ('job') that ends in a reply counts toward
    // MAX_UNPROMPTED_PER_DAY. Approximate on purpose: a wake queued during the owner's turn marks that turn too, which only errs quiet.
    const ownerSaid = !!patch.read;
    const turnBy = ownerSaid || released ? "owner" : patch.command?.by === "job" ? "job" : null;
    const unprompted = replied && row.turn_by === "job";

    const op = crypto.randomUUID();
    const now = Date.now();
    const jobs = r.effects.flatMap((e) => (BOX_EFFECTS[e] ? [BOX_EFFECTS[e]!] : []));
    // cancel_pause (someone needs the box awake): a new generation supersedes a pause still queued or running (runtime/jobs.ts).
    // Not under a resize (src/runtime/resize.ts): its claim already cancelled any pause, and a new generation here would supersede
    // the resize job with the box stopped. A message sent meanwhile waits in the outbox until the bridge is ready again.
    const cancelPause = r.effects.includes("cancel_pause") && !row.resizing;
    const gen = row.op_gen + (jobs.length || cancelPause ? 1 : 0);
    const replacing = jobs.includes("replace");
    const mine = "(select last_op from runtime_sessions where id = ?) = ?";
    const db = env.DB;
    const stmts = [
      db
        .prepare(
          `update runtime_sessions set state = ?, archived = ?, queued = ?, op_gen = ?, box_id = ${replacing ? "null" : "box_id"},
             preview = coalesce(?, preview), last_error = case when ? then ? else last_error end, queue_hold = ?,
             replied_at = case when ? then ? else replied_at end, read_at = case when ? then ? else read_at end,
             owner_said_at = case when ? then ? else owner_said_at end, turn_by = coalesce(?, turn_by),
             version = version + 1, last_op = ?, last_activity_at = ? where id = ? and version = ?`,
        )
        .bind(
          r.state,
          r.archived ? 1 : 0,
          queued ? 1 : 0,
          gen,
          patch.preview ?? null,
          patch.error !== undefined ? 1 : 0,
          patch.error ?? null,
          hold,
          replied ? 1 : 0,
          now,
          read ? 1 : 0,
          now,
          ownerSaid ? 1 : 0,
          now,
          turnBy,
          op,
          now,
          id,
          row.version,
        ),
    ];
    const arm = (name: string, ms: number) =>
      db.prepare(`insert into runtime_timers (session_id, name, due_at) select ?, ?, ? where ${mine} on conflict do update set due_at = excluded.due_at`).bind(id, name, now + ms, id, op);
    const cancel = (name: string) => db.prepare(`delete from runtime_timers where session_id = ? and name = ? and ${mine}`).bind(id, name, id, op);
    if (r.effects.includes("arm_sleep")) stmts.push(arm("sleep", sleepMs(env)));
    if (r.effects.includes("cancel_sleep")) stmts.push(cancel("sleep"));
    if (r.effects.includes("arm_watchdog")) stmts.push(arm("watchdog", WATCHDOG_MS));
    if (r.effects.includes("cancel_watchdog")) stmts.push(cancel("watchdog"));
    if (cancelPause) stmts.push(db.prepare(`update runtime_jobs set done_at = ?, error = 'cancelled' where session_id = ? and kind = 'pause' and done_at is null and ${mine}`).bind(now, id, id, op));
    for (const cmd of commands)
      stmts.push(
        db
          .prepare(`insert into runtime_command_outbox (cid, session_id, org_id, body, by, created_at) select ?, ?, ?, ?, ?, ? where ${mine}`)
          .bind(cmd.cid, id, row.org_id, cmd.body, cmd.by, now, id, op),
      );
    if (released) stmts.push(db.prepare(`delete from runtime_queued_messages where id = ? and ${mine}`).bind(released.id, id, op));
    for (const h of heldDelivered) stmts.push(db.prepare(`update runtime_held_events set delivered_at = ? where cid = ? and ${mine}`).bind(now, h.cid, id, op));
    // Search (messageSearch.ts): what was sent, and the reply a turn ended on, indexed only if this transition lands.
    const landed = { sql: mine, binds: [id, op] };
    for (const cmd of commands) {
      const text = userMessageText(cmd.body);
      if (text) stmts.push(indexMessage(db, { orgId: row.org_id, sessionId: id, role: "user", text, at: now }, landed));
    }
    const reply = replied ? (patch.preview ?? row.preview) : null;
    if (reply) stmts.push(indexMessage(db, { orgId: row.org_id, sessionId: id, role: "agent", text: reply, at: now }, landed));
    if (unprompted) {
      stmts.push(db.prepare(`insert into dork_unprompted (id, org_id, dork_id, created_at) select ?, ?, ?, ? where ${mine}`).bind(op, row.org_id, id, now, id, op));
      stmts.push(db.prepare("delete from dork_unprompted where dork_id = ? and created_at <= ?").bind(id, now - 86_400_000));
    }
    const jobIds = jobs.map(() => crypto.randomUUID());
    jobs.forEach((kind, i) =>
      stmts.push(db.prepare(`insert into runtime_jobs (id, session_id, kind, gen, box_id, created_at) select ?, ?, ?, ?, ?, ? where ${mine}`).bind(jobIds[i], id, kind, gen, row.box_id, now, id, op)),
    );

    // Last, in the same batch: the session's commands still to append, this transition's included, in the order they were accepted
    // (sendUnsent). Reading them here costs no round trip of its own.
    if (commands.length)
      stmts.push(
        db
          .prepare(
            `select cid, session_id, org_id, body, by, ? as provider, 0 as deleting from runtime_command_outbox
               where session_id = ? and sent_at is null and ${mine} order by created_at, rowid limit 500`,
          )
          .bind(row.provider ?? null, id, id, op),
      );

    const results = await db.batch(stmts);
    patch.laps?.lap("write");
    if (results[0]!.meta.changes !== 1) continue; // another transition landed first: read again
    const unsent = commands.length ? ((results.at(-1)!.results ?? []) as Unsent[]) : [];
    // The transition is durable from here: the box job, the commands and the org feed's invalidation go out together (none waits
    // on another).
    const sent = Promise.all([jobIds.length ? sendJobs(env, jobIds) : null, unsent.length ? sendUnsent(env, id, unsent) : null, publishChange(env, row.org_id, id)]);
    if (patch.defer) later(sent.catch((e) => console.error("runtime: deferred send failed; the cron retries", e instanceof Error ? e.message.slice(0, 200) : e)));
    else await sent;
    if (!patch.defer) patch.laps?.lap("send");
    console.log(`runtime ${id.slice(0, 8)}: ${row.state} --${input.t}--> ${r.state}${r.effects.length ? ` [${r.effects.join(", ")}]` : ""}`);
    // A turn that did not finish is never silent: a worker that fails with work in hand tells its coordinator why (src/runtime/crew.ts).
    if (r.state === "error" && row.state !== "error" && (row.state === "working" || !!row.queued)) reportDeathLater(env, id, patch.error ?? row.last_error ?? "");
    // Wake peer workers sleeping on this worker's turn completion (src/runtime/waits.ts).
    if (!queued && (r.state === "idle" || r.state === "sleeping" || r.state === "error") && (row.state === "working" || row.state === "creating" || row.state === "waking")) {
      notifyDorkWaitsLater(env, id);
    }
    return r;
  }
  throw new Error(`runtime: session ${id} kept changing under ${input.t}`);
}

/** waits.ts notifyDorkWaits after the transition, kept alive with waitUntil. */
function notifyDorkWaitsLater(env: RuntimeEnv, id: string) {
  const run = import("./waits").then(({ notifyDorkWaits }) => notifyDorkWaits(env, id)).catch((e) => console.error("waits: notifyDorkWaits failed", e instanceof Error ? e.message : e));
  try {
    waitUntil(run);
  } catch {
    // outside a Worker invocation (tests): the promise still runs
  }
}

/** crew.ts reportDeath after the transition, kept alive with waitUntil. Imported when needed: crew.ts imports this file. */
function reportDeathLater(env: RuntimeEnv, id: string, reason: string) {
  const run = import("./crew").then(({ reportDeath }) => reportDeath(env, id, reason)).catch((e) => console.error("crew: death report failed", e instanceof Error ? e.message : e));
  try {
    waitUntil(run);
  } catch {
    // outside a Worker invocation (tests): the promise still runs
  }
}

/**
 * Tells the org's live clients that a session changed (the org feed, src/realtime): `{t: "dork", dorkId}`, the same invalidation
 * apps/server's /api/live sends; they refetch. Best effort: D1 is the truth, and a client that missed one catches up on reconnect.
 */
export async function publishChange(env: RuntimeEnv, orgId: string, dorkId: string) {
  const rt = realtimeFromEnv(env);
  if (!rt) return;
  try {
    await rt.publishFeed(orgId, { t: "dork", dorkId });
  } catch (e) {
    console.error("runtime: feed publish failed", e instanceof Error ? e.message.slice(0, 200) : e);
  }
}

/** DEV=1 only (scripts/runtime-e2e.mjs): how many command appends to fail on purpose, to show the cron's resend. */
export const devFaults = { commandAppend: 0 };

type Unsent = { cid: string; session_id: string; org_id: string; body: string; by: string; provider: string | null; deleting: number | null };

/**
 * Appends outbox commands to their sessions' s2 command streams and marks them sent. Each session's unsent commands go together, in
 * the order they were accepted, as one append: a command whose own append is still in flight (it was accepted a moment ago, and its
 * request answered before appending) is appended again ahead of the newer one rather than overtaken by it. Appending twice is
 * harmless: the bridge consumes a cid once. A session whose append fails keeps its commands unsent for the cron (runtime/timers.ts).
 */
export async function sendCommands(env: RuntimeEnv, cids: string[]) {
  const rt = realtimeFromEnv(env);
  if (!rt || !cids.length) return;
  const marks = cids.map(() => "?").join(", ");
  const { results } = await env.DB.prepare(
    `select o.cid, o.session_id, o.org_id, o.body, o.by, s.provider, s.deleting from runtime_command_outbox o left join runtime_sessions s on s.id = o.session_id
       where o.sent_at is null and o.session_id in (select session_id from runtime_command_outbox where cid in (${marks}) and sent_at is null)
       order by o.created_at, o.rowid limit 500`,
  )
    .bind(...cids)
    .all<Unsent>();
  const bySession = new Map<string, Unsent[]>();
  for (const c of results) bySession.set(c.session_id, [...(bySession.get(c.session_id) ?? []), c]);
  await Promise.all([...bySession].map(([sessionId, cmds]) => sendUnsent(env, sessionId, cmds)));
}

/** One session's unsent commands, in the order they were accepted: one append, then its pi brain is told and they are marked sent. */
async function sendUnsent(env: RuntimeEnv, sessionId: string, cmds: Unsent[]) {
  const rt = realtimeFromEnv(env);
  if (!rt || !cmds.length) return;
  try {
    if (env.DEV === "1" && devFaults.commandAppend > 0) {
      devFaults.commandAppend--;
      throw new Error("DEV fault: command append");
    }
    await rt.sendCommands(
      cmds[0]!.org_id,
      sessionId,
      cmds.map((c) => ({ cid: c.cid, body: c.body, by: c.by })),
    );
  } catch (e) {
    return console.error("runtime: command append failed; the cron retries", e instanceof Error ? e.message.slice(0, 200) : e);
  }
  // A pi dork has no bridge tailing its commands: its brain (brain.ts) reads them when told.
  const poke =
    cmds[0]!.provider === "pi" && !cmds[0]!.deleting
      ? brainOf(env, sessionId)
          .poke(sessionId)
          .catch((e: unknown) => console.error("runtime: could not poke the brain", e instanceof Error ? e.message.slice(0, 200) : e))
      : null;
  const mark = env.DB.prepare(`update runtime_command_outbox set sent_at = ? where cid in (${cmds.map(() => "?").join(", ")})`)
    .bind(Date.now(), ...cmds.map((c) => c.cid))
    .run()
    .catch((e: unknown) => console.error("runtime: could not mark commands sent; the cron sends them again", e instanceof Error ? e.message.slice(0, 200) : e));
  await Promise.all([poke, mark]);
}

/**
 * How long the Queue holds a job's backup message. Every job is first run right here (runInline): Queue delivery has been seen to
 * lag by 5-7 minutes in bursts, which kept boxes from starting or waking for that long while Boat itself needed ~10 s. The backup
 * runs only what the inline attempt did not finish (runJob skips a done job; every Boat call in the driver is idempotent).
 */
const QUEUE_BACKUP_DELAY_S = 45;

/**
 * Starts jobs now and sends each to the Queue as a delayed backup, recording the send. A job whose send fails stays unsent; the
 * cron sends it (runtime/timers.ts).
 */
export async function sendJobs(env: RuntimeEnv, jobIds: string[]) {
  for (const jobId of jobIds) runInline(env, jobId);
  try {
    await env.RUNTIME_JOBS.sendBatch(jobIds.map((jobId) => ({ body: { jobId } satisfies BoxJob, delaySeconds: QUEUE_BACKUP_DELAY_S })));
    const now = Date.now();
    await env.DB.batch(jobIds.map((jobId) => env.DB.prepare("update runtime_jobs set sent_at = ? where id = ?").bind(now, jobId)));
  } catch (e) {
    console.error("runtime: queue send failed; the cron retries", e instanceof Error ? e.message : e);
  }
}

/**
 * One job run in this invocation, kept alive with waitUntil (30 s past a response; a box create or resume takes ~10 s). A failure
 * is left to the Queue's backup (never the last attempt here, so a transient error does not fail the session).
 */
function runInline(env: RuntimeEnv, jobId: string) {
  const run = import("./jobs")
    .then(({ runJob }) => runJob(env, { jobId }, false))
    .catch((e) => console.error(`runtime job ${jobId.slice(0, 8)}: inline attempt failed, the Queue retries:`, e instanceof Error ? e.message.slice(0, 200) : e));
  try {
    waitUntil(run);
  } catch {
    // outside a Worker invocation (tests): the promise still runs
  }
}

export type StartInput = {
  /**
   * `code` works in `repo` (required); `chat` in an empty work directory; `nerd` too, listed with the app's nerds (handlemotion/dorks
   * docs/modes.md). Default: code with a repo, else chat.
   */
  mode?: "code" | "chat" | "nerd";
  /** `owner/name`. */
  repo?: string | null;
  /** The branch the agent works on; default `agent/<8 hex of the id>`. */
  branch?: string | null;
  /** The first message: what the agent is asked to do. */
  instructions: string;
  title?: string;
  /** The session’s agent. Claude is the default. */
  provider?: SessionRuntime;
  /**
   * A Claude model alias or id and an effort, an Antigravity slug (`agy models`), or a Codex model and effort. engine.ts fills them from
   * the member's model roster (src/runtime/roster.ts) when neither the provider nor the model is named; absent after that: the agent's
   * defaults (Claude's is Opus, DEFAULT_CLAUDE_MODEL, the safe fallback when the member has no roster pick).
   */
  model?: string | null;
  effort?: string | null;
  /** The kind of task the roster picked the model for (packages/shared roster.ts), shown on the worker's row; absent: not a roster pick. */
  rosterRole?: string | null;
  /** The runtime the guide prefers for that task when it is not connected (the worker's card offers to connect it); absent: met. */
  rosterPrefers?: string | null;
  /** A build (docs/builds.md): the session's box starts from its image (src/runtime/jobs.ts). Resolved by engine.ts. */
  buildId?: string | null;
  /** Who started it; absent for an automation. A bare id is accepted too. */
  by?: { id: string; name: string; email?: string } | string | null;
  /** A local session runs on its starter's Mac (src/runtime/macBox.ts); default: the org's Boat. */
  local?: { macId: string } | null;
  /** "mac": a Mac worker, on a Namespace macOS VM (src/runtime/macRuntime.ts). */
  location?: "mac" | null;
  /** The member whose own subscriptions the agent may sign in with (src/runtime/agentAccounts.ts); absent: the workspace's. */
  accountUser?: string | null;
  /** The nerd that started it (dork_create, src/runtime/crew.ts): the app lists it inside that nerd, not in the sidebar. */
  parentId?: string | null;
  /** The seed its face is drawn from (New dork's preview); absent: the face is drawn from the session's id. */
  faceSeed?: string | null;
  /** Who wrote the first message when an agent did (a nerd starting its worker): the worker's chat shows it as theirs. */
  from?: { id: string; title: string };
  /** The owner's own words a nerd forwarded as the first message (crew.ts dork_create `forward`): `instructions` wraps them for the agent, the chat shows them as the owner's. */
  forwarded?: { by: { id: string; title: string }; text: string; note?: string };
};

export class RuntimeNotConfigured extends Error {}

/** Whether the org's new Claude sessions start in Code Mode (migration 0032): off until an owner or admin turns it on. */
export async function claudeCodeMode(env: RuntimeEnv, orgId: string): Promise<boolean> {
  const row = await env.DB.prepare("select claude_code_mode from org_runtime_settings where org_id = ?").bind(orgId).first<{ claude_code_mode: number }>();
  return !!row?.claude_code_mode;
}

/**
 * Starts a session for an org: its row (`creating`), its s2 streams with the instructions as the first command, then `start`
 * (a create job). For the session API (phase 5) and automations (src/runtime/engine.ts). The caller has checked the user's role;
 * what the org itself lacks is a SessionRefused from engine.ts.
 */
/** The names of a member's dorks in an org, for a new one's name. */
async function dorkTitles(env: RuntimeEnv, orgId: string, userId: string | null | undefined): Promise<string[]> {
  if (!userId) return [];
  const { results } = await env.DB.prepare("select title from runtime_sessions where org_id = ? and mode = 'nerd' and coalesce(account_user_id, created_by) = ? and deleting = 0")
    .bind(orgId, userId)
    .all<{ title: string }>();
  return results.map((r) => r.title);
}

export async function startSession(env: RuntimeEnv, orgId: string, input: StartInput): Promise<{ id: string }> {
  const instructions = input.instructions.trim();
  if (!instructions) throw new RangeError("instructions are empty");
  if (input.repo != null && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(input.repo)) throw new RangeError("repo must be owner/name");
  const mode = input.mode ?? (input.repo ? "code" : "chat");
  if (mode === "code" && !input.repo) throw new RangeError("a code worker needs a repo");
  if (mode === "nerd" && input.repo) throw new RangeError("a nerd works in no repository");
  if (input.branch != null && !/^[A-Za-z0-9._/-]{1,200}$/.test(input.branch)) throw new RangeError("not a branch name");
  const rt = realtimeFromEnv(env);
  if (!rt && env.DEV !== "1") throw new RuntimeNotConfigured("Realtime (s2) is not configured");
  const by = typeof input.by === "string" ? { id: input.by, name: "" } : (input.by ?? null);
  const id = crypto.randomUUID();
  const now = Date.now();
  const typed = input.title?.trim();
  // A dork is named, never titled by its first message: one started without a name gets a short one its owner's dorks do not wear.
  const dorkName = !typed && mode === "nerd" ? freshDorkName(await dorkTitles(env, orgId, input.accountUser ?? by?.id)) : null;
  // A forwarded first message is named after the owner's words, not the envelope the agent reads them in.
  const shown = input.forwarded ? `${input.forwarded.text}\n\n${input.forwarded.note ?? ""}`.trim() : instructions;
  const title = (typed || dorkName)?.slice(0, TITLE_MAX) ?? titleFromMessage(shown);
  // No typed title on a worker: the bridge names the session after its first message (configure's nameFrom, the `title` frame).
  const nameFrom = typed || dorkName ? null : shown.slice(0, 4000);
  const branch = input.repo ? (input.branch ?? `agent/${id.slice(0, 8)}`) : null;
  // The attachments the first message names are the session's before its command exists, so the bridge finds them (get_image).
  await claimImages(env, orgId, id, instructions);
  if (rt) {
    await rt.openSession(orgId, id);
    // The first message waits in the command stream; the bridge takes it once the agent is up (`queued` until it acks).
    const cid = id.replaceAll("-", "");
    // A CommandFrame (@dorks/shared): a message's id is its cid, the bridge's dedupe and ack key.
    await rt.sendCommand(orgId, id, {
      cid,
      body: JSON.stringify({
        t: "user_message",
        id: cid,
        text: instructions,
        ...(input.forwarded ? { forwarded: input.forwarded } : input.from ? { from: input.from } : by ? { by: { id: by.id, name: by.name ?? "" } } : {}),
      }),
      by: by?.id ?? "automation",
    });
  }
  const provider = input.provider ?? "claude";
  // Code Mode is the org's setting when the session starts (Settings › Sessions); the session keeps it.
  const codeMode = provider === "claude" && (await claudeCodeMode(env, orgId)) ? 1 : 0;
  await env.DB.prepare(
    `insert into runtime_sessions (id, org_id, title, provider, mode, repo, branch, model, effort, build_id, created_by, created_by_name, state, queued, created_at, last_activity_at, code_mode, name_from, location, mac_id, account_user_id, parent_id, face_seed, roster_role, roster_prefers)
     values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'creating', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      orgId,
      title,
      provider,
      mode,
      input.repo ?? null,
      branch,
      // A Claude session with no model named (and no roster pick, engine.ts) starts on Opus: the safe fallback, stored so every client
      // shows it and its workers inherit it.
      input.model || (provider === "claude" ? DEFAULT_CLAUDE_MODEL : null),
      input.effort ?? null,
      input.buildId ?? null,
      by?.id ?? null,
      by?.name || null,
      now,
      now,
      codeMode,
      nameFrom,
      input.local ? "local" : input.location === "mac" ? "mac" : "cloud",
      input.local?.macId ?? null,
      input.accountUser ?? null,
      input.parentId ?? null,
      input.faceSeed ?? null,
      input.rosterRole ?? null,
      input.rosterPrefers ?? null,
    )
    .run();
  await dispatch(env, id, { t: "start" });
  return { id };
}

/** Marks a session as being deleted (nothing else may move it) and queues its destruction: box, streams and tokens, then rows. */
export async function deleteSession(env: RuntimeEnv, id: string) {
  const jobId = crypto.randomUUID();
  const row = await getSession(env, id);
  if (!row) return false;
  const [res] = await env.DB.batch([
    // Only the first delete queues the destruction: the job is inserted only if this call's own marker landed.
    env.DB.prepare("update runtime_sessions set deleting = 1, version = version + 1, op_gen = op_gen + 1, last_op = ? where id = ? and deleting = 0").bind(jobId, id),
    env.DB.prepare("delete from runtime_timers where session_id = ?").bind(id),
    // A deleted dork's workers stay: they move to its owner's primary (else their oldest live dork), never to no dork at all
    // (src/runtime/baseDork.ts adopts any left without one).
    env.DB.prepare(
      `update runtime_sessions set parent_id = coalesce(
         (select p.dork_id from member_primary_dorks p join runtime_sessions g on g.id = ?1 join runtime_sessions d on d.id = p.dork_id
          where p.org_id = g.org_id and p.user_id = g.created_by and d.id != g.id and d.archived = 0 and d.deleting = 0),
         (select o.id from runtime_sessions o join runtime_sessions g on g.id = ?1
          where o.org_id = g.org_id and o.created_by = g.created_by and o.mode = 'nerd' and o.parent_id is null and o.archived = 0 and o.deleting = 0 and o.id != g.id
          order by o.created_at, o.id limit 1)),
       version = version + 1 where parent_id = ?1`,
    ).bind(id),
    env.DB.prepare("insert into runtime_jobs (id, session_id, kind, gen, box_id, created_at) select ?, ?, 'destroy', op_gen, box_id, ? from runtime_sessions where id = ? and last_op = ?").bind(
      jobId,
      id,
      Date.now(),
      id,
      jobId,
    ),
  ]);
  if (res.meta.changes === 1) await sendJobs(env, [jobId]);
  else {
    // Already being deleted: a destroy that ran out of retries (Boat or s2 down) is sent again now rather than at the cron's next resend.
    const { results } = await env.DB.prepare("select id from runtime_jobs where session_id = ? and kind = 'destroy' and done_at is null").bind(id).all<{ id: string }>();
    if (results.length)
      await sendJobs(
        env,
        results.map((r) => r.id),
      );
  }
  return true;
}
