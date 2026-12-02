// Preview comments for cloud sessions (docs/org-runtime.md, phase 10): apps/server's services/comments.ts on D1. A member
// comments on a session's running preview; each person's comment waits (notified = 0) for the `comments_notify` timer, which folds
// everything waiting into one notify command (the bridge writes it to the agent as a turn, as PR notifications). The agent reads
// and answers through the bridge's `comment` op (the comment_* MCP tools). Threads are the session's, shared by the org: every
// member may comment, reply and resolve; a comment is edited by its writer alone and deleted by them or an owner/admin.
//
// Comments on images are not here yet: an anchor on an image is refused and an area's screenshot is dropped.
import { anchorLine, commentAnchor, commentThreads, MAX_COMMENT_CHARS, MAX_COMMENTS, type CommentAnchor, type CommentAuthor, type CommentView } from "@dorks/shared";
import { NOTIFY_TAG } from "@dorks/shared";
import { realtimeFromEnv } from "../realtime/index.ts";
import type { RuntimeEnv } from "./env";
import { dispatch, getSession, type SessionRow } from "./lifecycle";

export const COMMENTS_NOTIFY_MS = 5_000;
export const COMMENTS_TIMER = "comments_notify";

type By = { id: string; name: string };
type Row = {
  id: string;
  session_id: string;
  parent_id: string | null;
  author: CommentAuthor;
  body: string;
  anchor: string | null;
  port: number | null;
  resolved_at: number | null;
  resolved_by: CommentAuthor | null;
  created_at: number;
  edited_at: number | null;
  written_by: string | null;
  notified: number;
};

/** A refusal with apps/server's code and its HTTP status (http/route.ts). */
export class CommentError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 429,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
const STATUS = { invalid: 400, forbidden: 403, not_found: 404, archived: 409, limit: 429 } as const;
const fail = (code: keyof typeof STATUS, message: string): never => {
  throw new CommentError(STATUS[code], code, message);
};

const writer = (r: Row): By | null => (r.written_by ? (JSON.parse(r.written_by) as By) : null);

function view(r: Row): CommentView {
  let anchor: CommentAnchor | null = null;
  if (r.anchor) {
    const parsed = commentAnchor.safeParse(JSON.parse(r.anchor));
    if (parsed.success) anchor = parsed.data;
  }
  const by = writer(r);
  return {
    id: r.id,
    parentId: r.parent_id,
    author: r.author,
    body: r.body,
    anchor,
    port: r.port,
    resolvedAt: r.resolved_at,
    resolvedBy: r.resolved_by,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    ...(by ? { by: { id: by.id, name: by.name } } : {}),
  };
}

const rows = async (env: RuntimeEnv, sessionId: string) => (await env.DB.prepare("select * from runtime_comments where session_id = ? order by created_at, rowid").bind(sessionId).all<Row>()).results;

export async function listComments(env: RuntimeEnv, sessionId: string): Promise<CommentView[]> {
  return (await rows(env, sessionId)).map(view);
}

async function row(env: RuntimeEnv, sessionId: string, id: unknown): Promise<Row> {
  if (typeof id !== "string" || !id) return fail("invalid", "id is required");
  const r = await env.DB.prepare("select * from runtime_comments where session_id = ? and id = ?").bind(sessionId, id).first<Row>();
  return r ?? fail("not_found", "no such comment");
}

function text(body: unknown): string {
  if (typeof body !== "string" || !body.trim()) return fail("invalid", "the comment is empty");
  const t = body.trim();
  if (t.length > MAX_COMMENT_CHARS) fail("invalid", `a comment is at most ${MAX_COMMENT_CHARS} characters`);
  return t;
}

async function room(env: RuntimeEnv, sessionId: string) {
  const n = (await env.DB.prepare("select count(*) as n from runtime_comments where session_id = ?").bind(sessionId).first<{ n: number }>())?.n ?? 0;
  if (n >= MAX_COMMENTS) fail("limit", `at most ${MAX_COMMENTS} comments per session`);
}

/** Members' clients refetch the session's comments (the org feed, as /api/live's `comments`). Best effort. */
async function touch(env: RuntimeEnv, s: SessionRow) {
  try {
    await realtimeFromEnv(env)?.publishFeed(s.org_id, { t: "comments", dorkId: s.id });
  } catch (e) {
    console.error("comments: feed publish failed", e instanceof Error ? e.message : e);
  }
}

/**
 * A person's comment waits for the agent: the timer's window starts at the first one and does not slide (insert or ignore). The
 * row is what the minute cron fires; the Queue message fires it on time (a timer under a minute, docs/org-runtime.md "Timers").
 */
async function queue(env: RuntimeEnv, sessionId: string) {
  const due = Date.now() + COMMENTS_NOTIFY_MS;
  const { meta } = await env.DB.prepare("insert or ignore into runtime_timers (session_id, name, due_at) values (?, ?, ?)").bind(sessionId, COMMENTS_TIMER, due).run();
  if (meta.changes !== 1) return;
  try {
    await env.RUNTIME_JOBS.send({ timer: { sessionId, name: COMMENTS_TIMER, dueAt: due } }, { delaySeconds: Math.ceil(COMMENTS_NOTIFY_MS / 1000) });
  } catch (e) {
    console.error("comments: queue send failed; the minute cron fires the timer", e instanceof Error ? e.message : e);
  }
}

const insert = (
  env: RuntimeEnv,
  s: SessionRow,
  c: { id: string; parentId: string | null; author: CommentAuthor; body: string; anchor?: string | null; port?: number | null; notified: boolean; by: By | null },
) =>
  env.DB.prepare("insert into runtime_comments (id, session_id, org_id, parent_id, author, body, anchor, port, created_at, written_by, notified) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(c.id, s.id, s.org_id, c.parentId, c.author, c.body, c.anchor ?? null, c.port ?? null, Date.now(), c.by ? JSON.stringify({ id: c.by.id, name: c.by.name }) : null, c.notified ? 1 : 0)
    .run();

const newId = () => crypto.randomUUID();

// ---------------------------------------------------------------- people (UI API)

export async function addComment(env: RuntimeEnv, s: SessionRow, input: { body: unknown; anchor: unknown; port: unknown }, by: By): Promise<{ id: string }> {
  if (s.archived) fail("archived", "this session is archived");
  const parsed = commentAnchor.safeParse(input.anchor);
  if (!parsed.success) return fail("invalid", "the comment needs an anchor on the page");
  let anchor = parsed.data;
  if (anchor.kind === "image") return fail("not_found", "no such image in this session");
  // An area's screenshot is an uploaded image; cloud sessions have none yet, so the area stands without it.
  if (anchor.kind === "area" && anchor.image) anchor = (({ image: _, ...rest }) => rest)(anchor);
  const port = input.port;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return fail("invalid", "port must be the preview's port");
  const body = text(input.body);
  await room(env, s.id);
  const id = newId();
  await insert(env, s, { id, parentId: null, author: "owner", body, anchor: JSON.stringify(anchor), port, notified: false, by });
  await queue(env, s.id);
  await touch(env, s);
  return { id };
}

export async function replyComment(env: RuntimeEnv, s: SessionRow, parentId: string, body: unknown, author: CommentAuthor, by: By | null): Promise<{ id: string }> {
  // As a new comment: a person's reply would reopen the thread and wait for an agent that is never told (archived sessions are not).
  if (author === "owner" && s.archived) fail("archived", "this session is archived");
  const parent = await row(env, s.id, parentId);
  if (parent.parent_id) fail("invalid", "reply to the thread's first comment");
  const t = text(body);
  await room(env, s.id);
  const id = newId();
  await insert(env, s, { id, parentId: parent.id, author, body: t, notified: author !== "owner", by: author === "owner" ? by : null });
  if (author === "owner") {
    // Writing in a resolved thread opens it again.
    if (parent.resolved_at) await env.DB.prepare("update runtime_comments set resolved_at = null, resolved_by = null where id = ?").bind(parent.id).run();
    await queue(env, s.id);
  }
  await touch(env, s);
  return { id };
}

export async function changeComment(env: RuntimeEnv, s: SessionRow, id: string, change: { body?: unknown; resolved?: unknown }, author: CommentAuthor, who: By | null) {
  const r = await row(env, s.id, id);
  const stmts: D1PreparedStatement[] = [];
  if (change.body !== undefined) {
    // A person's comment is theirs alone (docs/cloud.md): the same author kind and the same person.
    if (r.author !== author || (author === "owner" && writer(r)?.id !== who?.id)) fail("forbidden", "only its author can edit a comment");
    stmts.push(env.DB.prepare("update runtime_comments set body = ?, edited_at = ? where id = ?").bind(text(change.body), Date.now(), id));
  }
  if (change.resolved !== undefined) {
    if (r.parent_id) fail("invalid", "resolve the thread's first comment");
    stmts.push(
      change.resolved === true
        ? env.DB.prepare("update runtime_comments set resolved_at = ?, resolved_by = ? where id = ?").bind(Date.now(), author, id)
        : env.DB.prepare("update runtime_comments set resolved_at = null, resolved_by = null where id = ?").bind(id),
    );
  }
  if (stmts.length) await env.DB.batch(stmts);
  await touch(env, s);
}

/** `moderator`: an owner or admin of the org, who may delete anyone's comment; only its writer may edit it. */
export async function deleteComment(env: RuntimeEnv, s: SessionRow, id: string, who: By, moderator: boolean) {
  const r = await row(env, s.id, id);
  if (r.author !== "owner" || (!moderator && writer(r)?.id !== who.id)) fail("forbidden", "only your own comments can be deleted");
  // A thread's replies go with it (apps/server: ON DELETE CASCADE).
  await env.DB.batch([env.DB.prepare("delete from runtime_comments where session_id = ? and parent_id = ?").bind(s.id, id), env.DB.prepare("delete from runtime_comments where id = ?").bind(id)]);
  await touch(env, s);
}

export const deleteSessionComments = (env: RuntimeEnv, sessionId: string) => env.DB.prepare("delete from runtime_comments where session_id = ?").bind(sessionId);

// ---------------------------------------------------------------- the agent (bridge op `comment`)

const quote = (s: string) => s.replace(new RegExp(`<(/?)${NOTIFY_TAG}`, "gi"), "&lt;$1" + NOTIFY_TAG).replace(/\n/g, "\n  > ");

function threadText(c: CommentView, replies: CommentView[]): string {
  const head = `## ${c.id}${c.resolvedAt ? " (resolved)" : ""}: ${c.anchor ? anchorLine(c.anchor) : "on the preview"}${c.port ? `, port ${c.port}` : ""}`;
  const lines = [c, ...replies].map((m) => `- ${m.author === "owner" ? "user" : "you"}: ${quote(m.body)}`);
  return [head, ...lines].join("\n");
}

/** {action: list | reply | resolve, id?, body?, all?}: what the comment_* MCP tools send, answered as apps/server's commentOp. */
export async function commentOp(env: RuntimeEnv, s: SessionRow, args: Record<string, unknown>): Promise<unknown> {
  switch (args.action) {
    case "list": {
      const threads = commentThreads(await listComments(env, s.id), args.all === true ? undefined : false);
      return { text: threads.length ? threads.map((t) => threadText(t.root, t.replies)).join("\n\n") : args.all === true ? "No comments on the preview." : "No open comments on the preview." };
    }
    case "reply":
      return replyComment(env, s, String(args.id ?? ""), args.body, "agent", null);
    case "resolve": {
      const id = String(args.id ?? "");
      await row(env, s.id, id);
      if (args.body !== undefined && args.body !== "") await replyComment(env, s, id, args.body, "agent", null);
      await changeComment(env, s, id, { resolved: true }, "agent", null);
      return {};
    }
    default:
      return fail("invalid", "unknown comment action");
  }
}

// ---------------------------------------------------------------- the `comments_notify` timer

/**
 * Everything people wrote since the last fold becomes one notify command (the bridge hands it to the agent at a turn boundary) and
 * a notify input, which wakes a sleeping session. Marking them notified first means a retry never sends one twice.
 */
export async function foldComments(env: RuntimeEnv, sessionId: string) {
  const s = await getSession(env, sessionId);
  if (!s || s.deleting) return;
  const all = await rows(env, sessionId);
  const waiting = all.filter((r) => !r.notified);
  if (!waiting.length) return;
  // Claimed (notified = 2) by this fold, so a concurrent one (a new comment's timer) skips them; notified (1) only once the notify
  // turn is in the session's outbox. If that fails, the claim is released and the timer armed again: retried, never lost.
  const claimed = await env.DB.batch(waiting.map((r) => env.DB.prepare("update runtime_comments set notified = 2 where id = ? and notified = 0").bind(r.id)));
  const mine = waiting.filter((_, i) => claimed[i].meta.changes === 1);
  if (!mine.length) return;
  const settle = (to: 0 | 1) => env.DB.batch(mine.map((r) => env.DB.prepare("update runtime_comments set notified = ? where id = ? and notified = 2").bind(to, r.id)));
  // An archived session tells its agent nothing (as apps/server): what was written while archived counts as told.
  if (s.archived) return void (await settle(1));
  const byId = new Map(all.map((r) => [r.id, view(r)]));
  const blocks = mine.map((r) => {
    const c = view(r);
    const root = c.parentId ? byId.get(c.parentId) : c;
    const where = root?.anchor ? anchorLine(root.anchor) : "on the preview";
    if (c.parentId) return `## Reply in thread ${c.parentId} (${where})\n  > ${quote(c.body)}`;
    return `## New comment ${c.id} ${where}${c.port ? `, port ${c.port}` : ""}\n  > ${quote(c.body)}`;
  });
  const body = [
    `<${NOTIFY_TAG} source="preview">`,
    "The user commented on the running preview.",
    "",
    blocks.join("\n\n"),
    "",
    "Address each comment: make the change, check it in the preview, then answer in its thread with comment_reply, or comment_resolve with a " +
      "short note of what you changed once it is done. Ask in the thread when something is unclear. comment_list shows every open thread.",
    `</${NOTIFY_TAG}>`,
  ].join("\n");
  const cid = `cmt-${crypto.randomUUID().replaceAll("-", "")}`;
  // The command is published only if the machine takes the notify (lifecycle.ts outbox), in the same batch.
  try {
    await dispatch(env, sessionId, { t: "notify" }, { queued: true, command: { cid, body: JSON.stringify({ t: "notify", id: cid, text: body, kinds: [], prs: [] }), by: "comments" } });
  } catch (e) {
    await settle(0);
    await queue(env, sessionId);
    throw e;
  }
  await settle(1);
}
