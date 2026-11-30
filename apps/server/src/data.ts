import type { AgentCommand, AgentModelChoice, ClientEvent, DorkLocation, DorkMode, DorkState, SessionPr } from "@dorks/shared";
import { dorkModeOf } from "@dorks/shared";
import type { Db, Row } from "./db";
import { bool, json } from "./db";

// Typed readers over the schema (migrations.ts). Columns are snake_case in SQL and camelCase here; NULL becomes undefined.

export type Provider = "claude" | "codex" | "opencode" | "antigravity";
export type TitleSource = "message" | "auto" | "user";

export interface Pause {
  gen: number;
  phase: "flushing" | "pausing" | "cancelled";
  since?: number;
  flushCid?: string;
}

export interface DorkRow {
  id: string;
  title: string;
  titleSource: TitleSource;
  repo: string;
  branch: string;
  provider: Provider;
  state: DorkState;
  archived: boolean;
  boxId?: string;
  claudeSessionId?: string;
  codexThreadId?: string;
  codexModel?: { model: string; effort: string };
  codexModelChoices?: { model: string; efforts: string[] }[];
  /** Claude: chosen in the UI (undefined: the CLI's default). */
  model?: string;
  effort?: string;
  /** Claude: fast mode on (only for a model that offers it). */
  fast: boolean;
  /** Claude: started with Code Mode on (the setting when the dork was created); fixed for its life, since resume needs the same value. */
  codeMode: boolean;
  /** What the agent confirmed: the model from its init event, the effort the bridge started it with. */
  agentModel?: string;
  agentEffort?: string;
  /** The models the agent offers this account, as it last reported them. */
  modelChoices?: AgentModelChoice[];
  /** The slash commands and skills the agent last offered (Claude's `initialize` answer). */
  agentCommands?: AgentCommand[];
  preview?: string;
  /** Dev servers the agent showed (preview_show), oldest first. */
  previews?: Preview[];
  /** Screenshots the agent shared (screenshot_share), oldest first. */
  images?: SharedImage[];
  prUrl?: string;
  /** The build the dork's machine starts from (docs/builds.md); undefined: the base snapshot. */
  buildId?: string;
  /** code or nerd (docs/modes.md); a nerd plans and delegates to worker dorks (docs/crew.md). */
  mode: DorkMode;
  /** Where it runs (docs/local-dorks.md): a cloud sandbox, or this computer. Fixed for its life. */
  location: DorkLocation;
  /** The coordinator that started this worker. */
  parentId?: string;
  /** An emoji the owner picked for a coordinator. */
  icon?: string;
  /** What the agent says it is doing, or what it needs (`status_set`, docs/crew.md). */
  statusNote?: string;
  /** The agent said it waits on the owner (`status_set`); cleared by the next message it gets. */
  statusNeedsYou: boolean;
  deleting: boolean;
  /** When the agent last finished a turn; the chat is unread while this is newer than `readAt`. */
  repliedAt?: number;
  /** When the owner last read the chat (opened it or wrote in it). */
  readAt?: number;
  /** The teammate who started it (services/team.ts); undefined: the local owner, or an automation. */
  createdBy?: { id: string; name: string };
  lastActivityAt: number;
  createdAt: number;
}

export type Preview = { port: number; url: string; title?: string };
export type SharedImage = { id: string; caption?: string; width?: number; height?: number; createdAt: number };

export interface Runtime {
  dorkId: string;
  bridgeSeq: number;
  streamMsgId: string;
  sleepMinutes: number;
  bridgeSeenAt: number;
  bridgeLost: boolean;
  opGen: number;
  pause?: Pause;
  pauseRetries: number;
  finalMsgId: string;
  interruptRequested: boolean;
  /** The owner stopped a turn while messages were queued: they wait until a turn ends again (cleared at the next turn_idle). */
  queueHold: boolean;
}

export type CommandKind = "user_message" | "notify" | "configure" | "interrupt" | "flush";

export interface CommandRow {
  id: number;
  dorkId: string;
  kind: CommandKind;
  cid: string;
  text?: string;
  meta?: { kinds: string[]; prs: { repo: string; number: number }[] };
  released: boolean;
  acked: boolean;
}

const u = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

export const dorkOf = (r: Row): DorkRow => ({
  id: r.id as string,
  title: r.title as string,
  titleSource: r.title_source as TitleSource,
  repo: r.repo as string,
  branch: r.branch as string,
  provider: r.provider as Provider,
  state: r.state as DorkState,
  archived: bool(r.archived),
  boxId: u(r.box_id as string | null),
  claudeSessionId: u(r.claude_session_id as string | null),
  codexThreadId: u(r.codex_thread_id as string | null),
  codexModel: json(r.codex_model),
  codexModelChoices: json(r.codex_model_choices),
  model: u(r.model as string | null),
  effort: u(r.effort as string | null),
  fast: bool(r.fast),
  codeMode: bool(r.code_mode),
  agentModel: u(r.agent_model as string | null),
  agentEffort: u(r.agent_effort as string | null),
  modelChoices: json(r.model_choices),
  agentCommands: json(r.agent_commands),
  preview: u(r.preview as string | null),
  previews: json(r.previews),
  images: json(r.images),
  prUrl: u(r.pr_url as string | null),
  buildId: u(r.build_id as string | null),
  mode: dorkModeOf(r.mode),
  location: r.location === "local" ? "local" : "cloud",
  parentId: u(r.parent_id as string | null),
  icon: u(r.icon as string | null),
  statusNote: u(r.status_note as string | null),
  statusNeedsYou: bool(r.status_needs_you),
  deleting: bool(r.deleting),
  repliedAt: u(r.replied_at as number | null),
  readAt: u(r.read_at as number | null),
  createdBy: json<{ id: string; name: string }>(r.created_by),
  lastActivityAt: r.last_activity_at as number,
  createdAt: r.created_at as number,
});

export const getDork = (db: Db, id: string): DorkRow | undefined => {
  const r = db.get("SELECT * FROM dorks WHERE id = ?", id);
  return r ? dorkOf(r) : undefined;
};

export const runtimeOf = (db: Db, dorkId: string): Runtime => {
  const r = db.get("SELECT * FROM dork_runtime WHERE dork_id = ?", dorkId);
  if (!r) throw new Error("dork runtime missing");
  return {
    dorkId,
    bridgeSeq: r.bridge_seq as number,
    streamMsgId: r.stream_msg_id as string,
    sleepMinutes: r.sleep_minutes as number,
    bridgeSeenAt: r.bridge_seen_at as number,
    bridgeLost: bool(r.bridge_lost),
    opGen: r.op_gen as number,
    pause: json(r.pause),
    pauseRetries: r.pause_retries as number,
    finalMsgId: (r.final_msg_id as string | null) ?? "",
    interruptRequested: bool(r.interrupt_requested),
    queueHold: bool(r.queue_hold),
  };
};

export const commandOf = (r: Row): CommandRow => ({
  id: r.id as number,
  dorkId: r.dork_id as string,
  kind: r.kind as CommandKind,
  cid: r.cid as string,
  text: u(r.text as string | null),
  meta: json(r.meta),
  released: bool(r.released),
  acked: bool(r.acked),
});

export const openCommands = (db: Db, dorkId: string): CommandRow[] => db.all("SELECT * FROM commands WHERE dork_id = ? AND acked = 0 ORDER BY id", dorkId).map(commandOf);

/** The state of the session's own pull request, as its subscription last saw it (absent until the poller has looked). */
export const prStateOf = (db: Db, d: DorkRow): "open" | "merged" | "closed" | undefined =>
  d.prUrl
    ? (db.get<{ state: string }>("SELECT state FROM pr_subscriptions WHERE dork_id = ? AND url = ? ORDER BY id DESC LIMIT 1", d.id, d.prUrl)?.state as "open" | "merged" | "closed" | undefined)
    : undefined;

/** Why a dork waits on the owner (`Dork.attention`): what the owner has to do, in the words of the request. */
export type Attention = { kind: "input" | "computer" | "merge" | "build" | "agent"; text: string };

/**
 * Why the dork is waiting on the owner, or undefined: a pending secure-input, computer-access or merge request, a submitted build draft
 * awaiting approval, or the agent itself saying it needs them (`status_set`, docs/crew.md). A failed ship is not one: the agent is woken
 * with `ship_failed` and handles it (docs/shipping.md).
 */
export function attentionOf(db: Db, dorkId: string): Attention | undefined {
  const input = db.get<{ title: string }>("SELECT title FROM input_requests WHERE dork_id = ? AND status = 'pending' ORDER BY created_at LIMIT 1", dorkId);
  if (input) return { kind: "input", text: input.title };
  const local = db.get<{ reason: string }>("SELECT reason FROM local_requests WHERE dork_id = ? AND status = 'pending' LIMIT 1", dorkId);
  if (local) return { kind: "computer", text: local.reason };
  const merge = db.get<{ title: string; number: number }>("SELECT title, number FROM merge_requests WHERE dork_id = ? AND status = 'pending' ORDER BY created_at LIMIT 1", dorkId);
  if (merge) return { kind: "merge", text: `Merge #${merge.number}: ${merge.title}` };
  if (db.get<{ one: number }>("SELECT 1 AS one FROM build_drafts WHERE dork_id = ? AND status = 'submitted' LIMIT 1", dorkId)) return { kind: "build", text: "Approve a machine change" };
  const own = db.get<{ status_note: string | null; status_needs_you: number }>("SELECT status_note, status_needs_you FROM dorks WHERE id = ?", dorkId);
  if (own?.status_needs_you) return { kind: "agent", text: own.status_note ?? "Needs you" };
  return undefined;
}

export const needsAttentionOf = (db: Db, dorkId: string): boolean => attentionOf(db, dorkId) !== undefined;

/** The agent finished a turn the owner has not read yet. */
export const isUnread = (d: Pick<DorkRow, "repliedAt" | "readAt">): boolean => d.repliedAt !== undefined && d.repliedAt > (d.readAt ?? 0);

/** The wire shape of a dork for the UI: no box id, session ids or other internals. */
/** A message the owner queued for when the agent's current turn ends, oldest first. */
export type QueuedMessage = { id: string; text: string; createdAt: number; by?: { id: string; name: string } };

export const queuedMessagesOf = (db: Db, dorkId: string): QueuedMessage[] =>
  db.all("SELECT id, text, created_at, sent_by FROM queued_messages WHERE dork_id = ? ORDER BY position, created_at, rowid", dorkId).map((r) => {
    const by = json<{ id: string; name: string }>(r.sent_by);
    return { id: r.id as string, text: r.text as string, createdAt: r.created_at as number, ...(by ? { by: { id: by.id, name: by.name } } : {}) };
  });

export const dorkView = (d: DorkRow, prState?: "open" | "merged" | "closed", attention?: Attention | boolean, queue?: QueuedMessage[], prs?: SessionPr[]) => ({
  id: d.id,
  title: d.title,
  repo: d.repo,
  branch: d.branch,
  provider: d.provider,
  state: d.state,
  archived: d.archived,
  preview: d.preview,
  previews: d.previews ?? [],
  images: d.images ?? [],
  prUrl: d.prUrl,
  prState,
  ...(prs?.length ? { prs } : {}),
  ...(attention ? { needsAttention: true } : {}),
  ...(typeof attention === "object" ? { attention } : {}),
  // What the agent says it is doing (`status_set`, docs/crew.md); shown while it works or waits on the owner.
  ...(d.statusNote ? { statusNote: d.statusNote } : {}),
  ...(isUnread(d) ? { unread: true } : {}),
  // A single dork's read also carries what its composer offers: queued messages and the agent's commands.
  ...(queue ? { queue, commands: d.agentCommands ?? [] } : {}),
  codexModel: d.codexModel,
  codexModelChoices: d.codexModelChoices,
  model: d.model,
  effort: d.effort,
  fast: d.fast,
  agentModel: d.agentModel,
  agentEffort: d.agentEffort,
  modelChoices: d.modelChoices,
  buildId: d.buildId ?? null,
  mode: d.mode,
  location: d.location,
  parentId: d.parentId ?? null,
  icon: d.icon,
  ...(d.createdBy ? { createdBy: { id: d.createdBy.id, name: d.createdBy.name } } : {}),
  lastActivityAt: d.lastActivityAt,
  createdAt: d.createdAt,
});
export type DorkView = ReturnType<typeof dorkView>;

export const eventOf = (r: Row): ClientEvent => ({ ...(JSON.parse(r.body as string) as object), seq: r.seq as number, dorkId: r.dork_id as string, ts: r.ts as number }) as ClientEvent;
