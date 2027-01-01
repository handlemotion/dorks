// Push notifications (docs/mobile.md, "Notifications"): when a dork or worker ends a turn that says something to its owner (its
// final answer, a question, a card such as a build to approve), the owner's phones get one notification for that turn, through
// Expo's push service (https://docs.expo.dev/push-notifications/sending-notifications/), which holds the app's APNs key.
//
// Who gets one: the owner (created_by) of any live dork or worker that talks directly to them — top-level dorks (`mode: "nerd"`),
// standalone workers (`mode: "code"` or `"chat"`), user-opened or orphaned workers, and nerd-spawned workers answering a direct
// message from the owner. Purely nerd-orchestrated sub-workers report back to their live nerd instead of pushing on their own.
// Nothing goes out while the owner has notifications off or the chat muted (push_prefs, push_mutes), or while any of their clients
// shows that chat (push_viewing). One push per turn: push_seq keeps the turn_complete it went out for.
//
// Delivery receipts: Expo's /push/send returns status "ok" once queued, before APNs delivers. Ticket ids are stored in push_tickets
// and polled by the minute cron (checkPushReceipts -> /api/v2/push/getReceipts) so APNs failures (InvalidCredentials,
// DeviceNotRegistered) are logged and dead tokens are removed.
import { waitUntil } from "cloudflare:workers";
import { ATTACHED, CARD_TOOL, parseCard, QUESTION_TOOL, SILENT_REPLY, type ClientEvent } from "@dorks/shared";
import { ttlCache } from "../util";
import { lastMessageDirectFromOwner } from "./crew";
import type { RuntimeEnv } from "./env";
import { listEvents } from "./events";

export const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
export const EXPO_RECEIPTS_URL = "https://exp.host/--/api/v2/push/getReceipts";
/** Timeout for outbound Expo push / receipt HTTP calls. */
const EXPO_TIMEOUT_MS = 10_000;
/** Wait this long after sending before asking Expo for APNs delivery receipts. */
export const RECEIPT_DELAY_MS = 60_000;
/** Drop unresolved receipt tickets after this long (Expo keeps receipts for 24 h; 2 h is plenty). */
export const RECEIPT_TTL_MS = 2 * 3_600_000;
/** A client's "I show this chat" lasts this long; the apps send it every VIEWING_HEARTBEAT_MS while the chat is on screen. */
export const VIEWING_MS = 45_000;
export const VIEWING_HEARTBEAT_MS = 20_000;
/** A notification's body is cut to this many characters (iOS shows about four lines of it). */
export const PUSH_BODY_MAX = 180;
/** The newest events read to find the turn: enough for a long turn's tool calls. */
const TURN_EVENTS = 300;

/** An Expo push token, as expo-notifications' getExpoPushTokenAsync gives it. */
export const EXPO_TOKEN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{8,200}\]$/;
/** The app's own id for its install (a UUID it keeps in the keychain). */
export const DEVICE_ID = /^[A-Za-z0-9-]{8,64}$/;

export type PushMessage = {
  to: string;
  title: string;
  subtitle?: string;
  body: string;
  sound: "default";
  priority?: "default" | "normal" | "high";
  /** iOS groups a dork's notifications by it (APNs thread-id). */
  threadId: string;
  data: { url: string; orgId: string; dorkId: string };
};
type Ticket = { status: "ok"; id: string } | { status: "error"; message?: string; details?: { error?: string } };
type Receipt = { status: "ok" } | { status: "error"; message?: string; details?: { error?: string } };
export type PushDeps = {
  /** The session's newest events, newest first (listEvents). */
  events?: (env: RuntimeEnv, orgId: string, dorkId: string) => Promise<ClientEvent[]>;
  /** Sends the messages to Expo and answers one ticket per message. */
  send?: (env: RuntimeEnv, messages: PushMessage[]) => Promise<Ticket[]>;
  /** Reads Expo delivery receipts for ticket ids. */
  receipts?: (env: RuntimeEnv, ids: string[]) => Promise<Record<string, Receipt>>;
  now?: number;
};
export type PushResult = { sent: number; message?: Omit<PushMessage, "to"> } | { skipped: string };

type DorkRow = {
  id: string;
  org_id: string;
  title: string;
  name_from: string | null;
  mode: string;
  parent_id: string | null;
  started_by_session?: string | null;
  parent_live_id?: string | null;
  parent_archived?: number | null;
  parent_deleting?: number | null;
  archived: number;
  deleting: number;
  created_by: string | null;
};

/** Whether a session is a sub-worker spawned by a live parent nerd (so its autonomous turns report to the nerd instead of pushing). */
export const isSpawnedSubWorker = (s: Pick<DorkRow, "parent_id" | "started_by_session" | "parent_live_id" | "parent_archived" | "parent_deleting">) => {
  if (!s.parent_id || s.started_by_session !== s.parent_id) return false;
  if (s.parent_live_id === null) return false;
  return !s.parent_archived && !s.parent_deleting;
};

/** Who a session's turns are pushed to: its owner unless archived, deleting, or a live nerd's spawned sub-worker. */
export const pushRecipient = (s: Pick<DorkRow, "mode" | "parent_id" | "started_by_session" | "parent_live_id" | "parent_archived" | "parent_deleting" | "archived" | "deleting" | "created_by">) =>
  !s.archived && !s.deleting && !isSpawnedSubWorker(s) ? s.created_by : null;

const clip = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
};

/**
 * A message's text as a notification's: markdown taken out (links keep their words, code fences and emphasis go, a `---` between a
 * dork's bubbles becomes a space), on one line, cut to `max`. A message that is only pictures says so, with the first caption.
 */
export function pushText(raw: string, max = PUSH_BODY_MAX): string {
  const pictures: string[] = [];
  const picture = (_: string, caption: string) => (pictures.push(caption.trim()), " ");
  let t = raw
    .replace(new RegExp(ATTACHED.source, "g"), picture)
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, picture)
    .replace(/```[^\n]*\n?/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(-{3,}|\*{3,}|_{3,})\s*$/gm, " ")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!t && pictures.length) t = pictures.length > 1 ? `Sent ${pictures.length} pictures` : pictures[0] ? `Sent a picture: ${pictures[0]}` : "Sent a picture";
  return clip(t, max);
}

/** A card the dork showed in the turn, as one line: what it asks of its owner. Undefined for anything that asks nothing. */
export function cardLine(e: ClientEvent): string | undefined {
  switch (e.type) {
    case "approval_request":
      return `Asks to approve: ${e.title}`;
    case "input_request":
      return `Asks for ${e.title}`;
    case "vault_request":
      return "Asks to use your vault";
    case "local_request":
      return "Asks to use your computer";
    case "build_draft":
      return `A build to approve: ${e.buildName}`;
    case "routine_suggested":
      return `Suggests a routine: ${e.name}`;
    case "tool_use": {
      if (e.name === QUESTION_TOOL || /(^|__)ask_user$/.test(e.name)) {
        const qs = (e.input as { questions?: { question?: unknown }[] } | undefined)?.questions ?? [];
        const first = typeof qs[0]?.question === "string" ? qs[0].question.trim() : "";
        return first ? `${first}${qs.length > 1 ? ` (+${qs.length - 1} more)` : ""}` : "Has a question for you";
      }
      if (e.name === CARD_TOOL) {
        const card = parseCard(e.input);
        return card ? `${card.title}: ${card.text}` : undefined;
      }
      return undefined;
    }
    default:
      return undefined;
  }
}

/**
 * The newest finished turn in `events` (newest first): its turn_complete seq, its final answer (the condensed one when there is
 * one) and the last card it showed. Null when no turn has finished.
 */
export function lastTurn(events: ClientEvent[]): { seq: number; text: string; card?: string; outcome?: string } | null {
  const end = events.find((e) => e.type === "turn_complete");
  if (!end || end.type !== "turn_complete") return null;
  const prev = events.find((e) => e.type === "turn_complete" && e.seq < end.seq);
  const inTurn = events.filter((e) => e.seq < end.seq && (!prev || e.seq > prev.seq));
  const id = end.finalMessageId;
  const condensed = id ? inTurn.find((e) => e.type === "answer_condensed" && e.messageId === id) : undefined;
  const final = id ? inTurn.find((e) => e.type === "assistant_message" && e.messageId === id) : undefined;
  const raw = condensed?.type === "answer_condensed" ? condensed.text : final?.type === "assistant_message" ? final.text : "";
  const text = SILENT_REPLY.test(raw) ? "" : raw;
  const card = inTurn.map(cardLine).find((line) => !!line); // newest first: the last card shown
  return { seq: end.seq, text, ...(card ? { card } : {}), ...(end.outcome ? { outcome: end.outcome } : {}) };
}

/** The chat's name for the title: its title, unless that is still its first message standing in for a name (name_from). */
const dorkName = (s: DorkRow) => {
  const fallback = s.mode === "nerd" ? "Your dork" : "Your worker";
  return s.name_from ? fallback : s.title.trim() || fallback;
};

async function readEvents(env: RuntimeEnv, orgId: string, dorkId: string) {
  return (await listEvents(env, orgId, dorkId, { limit: TURN_EVENTS })).events;
}

/** POSTs the messages to Expo (EXPO_ACCESS_TOKEN when the project requires one); one ticket per message, in order. */
async function expoSend(env: RuntimeEnv, messages: PushMessage[]): Promise<Ticket[]> {
  const res = await fetch(env.PUSH_URL || EXPO_PUSH_URL, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
    },
    body: JSON.stringify(messages),
    signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => null)) as { data?: Ticket[]; errors?: { code?: string; message?: string }[] } | null;
  if (!res.ok || !Array.isArray(json?.data)) throw new Error(`Expo push answered ${res.status}: ${json?.errors?.map((e) => e.code ?? e.message).join(", ") ?? "no tickets"}`);
  return json.data;
}

/** POSTs ticket ids to Expo's receipt service to learn whether APNs actually delivered or rejected them. */
async function expoReceipts(env: RuntimeEnv, ids: string[]): Promise<Record<string, Receipt>> {
  const res = await fetch(env.PUSH_RECEIPTS_URL || EXPO_RECEIPTS_URL, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...(env.EXPO_ACCESS_TOKEN ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
    },
    body: JSON.stringify({ ids }),
    signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
  });
  const json = (await res.json().catch(() => null)) as { data?: Record<string, Receipt>; errors?: { code?: string; message?: string }[] } | null;
  if (!res.ok || !json?.data || typeof json.data !== "object") throw new Error(`Expo receipts answered ${res.status}: ${json?.errors?.map((e) => e.code ?? e.message).join(", ") ?? "no data"}`);
  return json.data;
}

function formatExpoError(details?: { error?: string }, message?: string) {
  const code = details?.error;
  const msg = message?.trim();
  if (code && msg && msg !== code) return `${code}: ${msg}`;
  return code ?? msg ?? "unknown";
}

/** Handles Expo push tickets: counts queued messages, stores ticket ids for APNs receipt checks, drops dead tokens, logs errors. */
async function handleTickets(env: RuntimeEnv, messages: PushMessage[], tickets: Ticket[], sessionId: string | null, now: number) {
  let sent = 0;
  const stmts = [];
  for (const [i, t] of tickets.entries()) {
    const token = messages[i]?.to;
    if (!token) continue;
    if (t.status === "ok") {
      sent++;
      if (t.id) {
        stmts.push(env.DB.prepare("insert or ignore into push_tickets (id, token, session_id, created_at) values (?, ?, ?, ?)").bind(t.id, token, sessionId, now));
      }
    } else if (t.details?.error === "DeviceNotRegistered") {
      console.warn("push: Expo DeviceNotRegistered in ticket, removing device", sessionId?.slice(0, 8) ?? "-");
      forgetPushToken(token);
      stmts.push(env.DB.prepare("delete from push_devices where token = ?").bind(token));
    } else {
      console.error("push: Expo refused a message", sessionId?.slice(0, 8) ?? "-", formatExpoError(t.details, t.message));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return sent;
}

async function resolveRecipient(env: RuntimeEnv, s: DorkRow): Promise<string | null> {
  const userId = pushRecipient(s);
  if (userId) return userId;
  if (s.archived || s.deleting || !s.created_by || !isSpawnedSubWorker(s)) return null;
  // A nerd-spawned worker whose owner messaged it directly holds its report instead of waking its nerd (crew.ts), so push directly.
  return (await lastMessageDirectFromOwner(env, s.id)) ? s.created_by : null;
}

async function targetDevices(env: RuntimeEnv, userId: string, dorkId: string, now: number): Promise<{ tokens: string[] } | { skipped: string }> {
  const prefs = await env.DB.prepare("select enabled from push_prefs where user_id = ?").bind(userId).first<{ enabled: number }>();
  if (prefs && !prefs.enabled) return { skipped: "off" };
  if (await env.DB.prepare("select 1 from push_mutes where user_id = ? and dork_id = ?").bind(userId, dorkId).first()) return { skipped: "muted" };
  const devices = (await env.DB.prepare("select token from push_devices where user_id = ?").bind(userId).all<{ token: string }>()).results;
  if (!devices.length) return { skipped: "no devices" };
  if (
    await env.DB.prepare("select 1 from push_viewing where user_id = ? and dork_id = ? and at > ?")
      .bind(userId, dorkId, now - VIEWING_MS)
      .first()
  )
    return { skipped: "viewing" };
  return { tokens: devices.map((d) => d.token) };
}

/**
 * A dork or worker's turn ended (turn_idle): push it to its owner's devices, once, unless they turned notifications off, muted the
 * chat, or show its chat somewhere right now. `quiet`: the turn said nothing (`(pass)`), which pushes only when it showed a card.
 */
export async function pushTurn(env: RuntimeEnv, sessionId: string, opts: { quiet?: boolean } = {}, deps: PushDeps = {}): Promise<PushResult> {
  const now = deps.now ?? Date.now();
  const s = await env.DB.prepare(
    `select s.id, s.org_id, s.title, s.name_from, s.mode, s.parent_id, s.started_by_session, s.archived, s.deleting, s.created_by,
            p.id as parent_live_id, p.archived as parent_archived, p.deleting as parent_deleting
       from runtime_sessions s left join runtime_sessions p on p.id = s.parent_id
      where s.id = ?`,
  )
    .bind(sessionId)
    .first<DorkRow>();
  if (!s) return { skipped: "gone" };
  const userId = await resolveRecipient(env, s);
  if (!userId) return { skipped: "not a dork" };
  const targets = await targetDevices(env, userId, s.id, now);
  if ("skipped" in targets) return targets;

  const events = await (deps.events ?? readEvents)(env, s.org_id, s.id);
  const turn = lastTurn(events);
  if (!turn) return { skipped: "no turn" };
  const text = opts.quiet ? "" : pushText(turn.text);
  const card = turn.card && clip(turn.card, PUSH_BODY_MAX);
  if (!text && !card) return { skipped: "nothing said" };
  // One push per turn: the first pass to move push_seq past this turn sends it.
  const claimed = await env.DB.prepare("update runtime_sessions set push_seq = ? where id = ? and (push_seq is null or push_seq < ?)").bind(turn.seq, s.id, turn.seq).run();
  if (!claimed.meta.changes) return { skipped: "already pushed" };

  const message: Omit<PushMessage, "to"> = {
    title: dorkName(s),
    ...(text && card ? { subtitle: card } : {}),
    body: text || card!,
    sound: "default",
    priority: "high",
    threadId: `dork-${s.id}`,
    data: { url: `dorks://chat/${s.id}`, orgId: s.org_id, dorkId: s.id },
  };
  const messages = targets.tokens.map((to) => ({ to, ...message }));
  if (env.DEV === "1") console.log("push: payload", JSON.stringify(messages.map(({ to, ...m }) => ({ to: to.replace(/\[.*\]/, "[…]"), ...m }))));
  const tickets = await (deps.send ?? expoSend)(env, messages);
  const sent = await handleTickets(env, messages, tickets, s.id, now);
  return { sent, message };
}

/**
 * A notice that is not a dork's turn (Boat ended the team's sign-in: boatNotice.ts) to these members' devices, unless they turned
 * notifications off. Answers how many Expo accepted.
 */
export async function pushNotice(env: RuntimeEnv, userIds: string[], notice: Omit<PushMessage, "to" | "sound">, deps: Pick<PushDeps, "send" | "now"> = {}) {
  const now = deps.now ?? Date.now();
  const tokens: string[] = [];
  for (const userId of new Set(userIds)) {
    const prefs = await env.DB.prepare("select enabled from push_prefs where user_id = ?").bind(userId).first<{ enabled: number }>();
    if (prefs && !prefs.enabled) continue;
    tokens.push(...(await env.DB.prepare("select token from push_devices where user_id = ?").bind(userId).all<{ token: string }>()).results.map((d) => d.token));
  }
  if (!tokens.length) return 0;
  const messages: PushMessage[] = tokens.map((to) => ({ to, ...notice, sound: "default", priority: "high" }));
  const tickets = await (deps.send ?? expoSend)(env, messages);
  return handleTickets(env, messages, tickets, null, now);
}

/**
 * Polls Expo push receipts for tickets queued at least RECEIPT_DELAY_MS ago: logs APNs delivery failures (InvalidCredentials,
 * DeviceNotRegistered, MessageTooBig), removes unregistered device tokens, and purges resolved or expired rows.
 */
export async function checkPushReceipts(env: RuntimeEnv, now = Date.now(), deps: Pick<PushDeps, "receipts"> = {}): Promise<{ ok: number; errors: number; expired: number }> {
  const exp = await env.DB.prepare("delete from push_tickets where created_at < ?")
    .bind(now - RECEIPT_TTL_MS)
    .run();
  const expired = exp.meta.changes ?? 0;
  const rows = (
    await env.DB.prepare("select id, token, session_id from push_tickets where created_at <= ? order by created_at limit 100")
      .bind(now - RECEIPT_DELAY_MS)
      .all<{ id: string; token: string; session_id: string | null }>()
  ).results;
  if (!rows.length) return { ok: 0, errors: 0, expired };
  const receipts = await (deps.receipts ?? expoReceipts)(
    env,
    rows.map((r) => r.id),
  );
  let ok = 0;
  let errors = 0;
  const stmts = [];
  for (const row of rows) {
    const r = receipts[row.id];
    if (!r) continue; // not ready from Expo yet; retry on the next tick until RECEIPT_TTL_MS
    stmts.push(env.DB.prepare("delete from push_tickets where id = ?").bind(row.id));
    if (r.status === "ok") {
      ok++;
    } else {
      errors++;
      const err = formatExpoError(r.details, r.message);
      console.error("push: Expo receipt error", row.session_id?.slice(0, 8) ?? "-", err);
      if (r.details?.error === "DeviceNotRegistered") {
        forgetPushToken(row.token);
        stmts.push(env.DB.prepare("delete from push_devices where token = ?").bind(row.token));
      }
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  if (ok || errors) console.log(`push: receipts ok=${ok} errors=${errors}`);
  return { ok, errors, expired };
}

/** pushTurn after the response, kept alive with waitUntil; a push that fails is logged, never the turn's failure. */
export function pushTurnLater(env: RuntimeEnv, sessionId: string, quiet?: boolean) {
  const shortId = sessionId.slice(0, 8);
  const run = pushTurn(env, sessionId, { quiet })
    .then((r) => console.log(`push: ${shortId} ${"skipped" in r ? `skipped=${r.skipped}` : `sent=${r.sent}`}`))
    .catch((e) => console.error("push: failed", shortId, e instanceof Error ? e.message : e));
  try {
    waitUntil(run);
  } catch {
    // outside a Worker invocation (tests): the promise still runs
  }
}

// --- What the apps call (src/pushRoutes.ts and the session API's /dorks/:id/viewing).

/** How long an isolate skips redundant D1 writes when the same install registers the same push token again. */
const PUSH_DEVICE_CACHE_MS = 10 * 60_000;
const deviceCache = ttlCache<string>(PUSH_DEVICE_CACHE_MS);
const tokenDevice = new Map<string, string>();
const registerInFlight = new Map<string, Promise<void>>();
let deviceCacheGen = 0;

function forgetPushToken(token: string) {
  deviceCacheGen++;
  const deviceId = tokenDevice.get(token);
  if (deviceId) {
    deviceCache.delete(deviceId);
    tokenDevice.delete(token);
  }
}

/** Drops cached push device registrations in this isolate (for tests). */
export function forgetPushDeviceCache() {
  deviceCacheGen++;
  deviceCache.clear();
  tokenDevice.clear();
  registerInFlight.clear();
}

/** Registers (or moves) a device's token for this member. A token another device or account held is theirs no longer. */
export async function registerDevice(env: RuntimeEnv, userId: string, deviceId: string, token: string, platform = "ios", now = Date.now()) {
  await env.DB.batch([
    env.DB.prepare("delete from push_devices where token = ? and device_id != ?").bind(token, deviceId),
    env.DB.prepare(
      "insert into push_devices (device_id, user_id, token, platform, created_at, updated_at) values (?, ?, ?, ?, ?, ?) " +
        "on conflict (device_id) do update set user_id = excluded.user_id, token = excluded.token, platform = excluded.platform, updated_at = excluded.updated_at",
    ).bind(deviceId, userId, token, platform, now, now),
  ]);
}

/**
 * Registers a device's token, skipping D1 when this isolate already wrote the same `(userId, deviceId, token, platform)` recently
 * and coalescing concurrent writes for the same tuple. Protects D1 from noisy or looping clients.
 */
export async function registerDeviceCached(env: RuntimeEnv, userId: string, deviceId: string, token: string, platform = "ios", now = Date.now()) {
  const fingerprint = `${userId}\0${platform}\0${token}`;
  if (deviceCache.get(deviceId) === fingerprint) return;
  const flightKey = `${deviceId}\0${fingerprint}`;
  const pending = registerInFlight.get(flightKey);
  if (pending) return pending;
  const gen = deviceCacheGen;
  const run = registerDevice(env, userId, deviceId, token, platform, now).then(() => {
    if (deviceCacheGen !== gen) return;
    const prevDevice = tokenDevice.get(token);
    if (prevDevice && prevDevice !== deviceId) deviceCache.delete(prevDevice);
    if (tokenDevice.size >= 10_000) tokenDevice.clear();
    tokenDevice.set(token, deviceId);
    deviceCache.set(deviceId, fingerprint);
  });
  registerInFlight.set(flightKey, run);
  try {
    await run;
  } finally {
    if (registerInFlight.get(flightKey) === run) registerInFlight.delete(flightKey);
  }
}

export async function unregisterDevice(env: RuntimeEnv, userId: string, deviceId: string) {
  deviceCacheGen++;
  deviceCache.delete(deviceId);
  await env.DB.batch([
    env.DB.prepare("delete from push_devices where device_id = ? and user_id = ?").bind(deviceId, userId),
    env.DB.prepare("delete from push_viewing where client_id = ? and user_id = ?").bind(deviceId, userId),
  ]);
}

export async function pushSettings(env: RuntimeEnv, userId: string) {
  const prefs = await env.DB.prepare("select enabled from push_prefs where user_id = ?").bind(userId).first<{ enabled: number }>();
  const muted = (await env.DB.prepare("select dork_id from push_mutes where user_id = ? order by created_at").bind(userId).all<{ dork_id: string }>()).results;
  return { enabled: prefs ? !!prefs.enabled : true, muted: muted.map((m) => m.dork_id) };
}

/** `enabled`: the member's switch for every device; `muted`: dork id -> muted. */
export async function setPushSettings(env: RuntimeEnv, userId: string, set: { enabled?: boolean; muted?: Record<string, boolean> }, now = Date.now()) {
  const stmts = [];
  if (set.enabled !== undefined)
    stmts.push(
      env.DB.prepare("insert into push_prefs (user_id, enabled, updated_at) values (?, ?, ?) on conflict (user_id) do update set enabled = excluded.enabled, updated_at = excluded.updated_at").bind(
        userId,
        set.enabled ? 1 : 0,
        now,
      ),
    );
  for (const [dorkId, muted] of Object.entries(set.muted ?? {}))
    stmts.push(
      muted
        ? env.DB.prepare("insert or ignore into push_mutes (user_id, dork_id, created_at) values (?, ?, ?)").bind(userId, dorkId, now)
        : env.DB.prepare("delete from push_mutes where user_id = ? and dork_id = ?").bind(userId, dorkId),
    );
  if (stmts.length) await env.DB.batch(stmts);
}

/** A client shows (`dorkId`) or left (null) a dork's chat. Rows older than a minute are cleared as they pass. */
export async function setViewing(env: RuntimeEnv, userId: string, clientId: string, dorkId: string | null, now = Date.now()) {
  await env.DB.batch([
    dorkId
      ? env.DB.prepare(
          "insert into push_viewing (user_id, client_id, dork_id, at) values (?, ?, ?, ?) on conflict (user_id, client_id) do update set dork_id = excluded.dork_id, at = excluded.at",
        ).bind(userId, clientId, dorkId, now)
      : env.DB.prepare("delete from push_viewing where user_id = ? and client_id = ?").bind(userId, clientId),
    env.DB.prepare("delete from push_viewing where user_id = ? and at < ?").bind(userId, now - 60_000),
  ]);
}
