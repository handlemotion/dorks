import type { LivePr } from "../mergeCard.ts";
import { INTERRUPTED_CALL, type DorkState, type ClientEvent, type ForwardedFrom, type LocalKind, type TurnOutcome, type TurnUsage } from "../events.ts";
import type { NotifyKind, PrRef } from "../autonomy.ts";
import type { InputField, InputLink } from "../inputs.ts";
import type { VaultAction, VaultRequestItem } from "../vault.ts";
import { parseQuestionReply, QUESTION_TOOL, questionTranscript, type Question, type QuestionResponse } from "../questions.ts";
import type { ShipView } from "../ship.ts";
import type { ChatRun, VerificationRun } from "../builds.ts";
import type { DraftChanges } from "../buildDiff.ts";
import type { ApprovalKind, ApprovalStatus } from "../approvals.ts";

/**
 * What an autonomy notice came from (docs/autonomy.md), kept so clients can label it by what happened and give it its own icon: a PR
 * event digest handed to the agent, the agent's PR opened or merged, or a PR subscription that changed.
 */
export type NoticeHook =
  | { type: "notify"; kinds: NotifyKind[]; prs: PrRef[]; text: string; /** "preview": preview comments; "merge" / "approval": card decision wake-ups. */ source?: "preview" | "merge" | "approval" }
  | { type: "pr_opened" | "pr_merged"; url: string; number: number }
  | { type: "subscription"; repo: string; number: number; status: "active" | "stalled" | "ended"; reason?: string };

/** A task a tool call started (the `task` event): `lastTool` and `summary` are its latest progress, or what it found once it ended. */
export type ToolTask = { id: string; status: "running" | "done" | "failed" | "stopped"; background?: boolean; lastTool?: string; summary?: string };

export type Block =
  /** `at`: when it was sent (ms since epoch). */
  | {
      kind: "user";
      id: string;
      text: string;
      at?: number;
      /** Sent by a coordinator dork (docs/crew.md). */ from?: { id: string; title: string };
      /** Sent by a teammate (docs/cloud.md). */ by?: { id: string; name: string };
      /**
       * A message this client sent that the transcript does not carry yet (`EventsFeed.send`): "sending" until the server accepts it,
       * "sent" once it has, "failed" when it refused it or never got it. The transcript's own row has none: the agent has read it (a
       * cloud session's row is the echo the bridge writes once the message is in the agent's turn).
       */
      send?: "sending" | "sent" | "failed";
      /** What the UI keys its row by when it differs from `id`: the optimistic row's id, kept once the transcript's own replaces it. */ key?: string;
      /** The owner's own words, forwarded to this worker by its dork (dork_forward), with the dork's note when it added one. */
      forwarded?: ForwardedFrom;
      /** In a dork's own chat: the workers it forwarded this message to (message_forwarded), and its reaction to it (message_reaction). */
      forwardedTo?: { id: string; title: string }[];
      reaction?: string;
    }
  /**
   * `final`: the server named this message the turn's final answer (`turn_complete.finalMessageId`). `at`: when it completed.
   * `condensed`: a long final answer rewritten short for reading (`answer_condensed`); `text` stays the agent's own.
   */
  | { kind: "assistant"; id: string; text: string; streaming: boolean; final?: boolean; condensed?: string; at?: number }
  | {
      kind: "tool";
      id: string;
      name: string;
      summary: string;
      status: "running" | "ok" | "error";
      preview?: string;
      input?: Record<string, unknown>;
      /** When the call started (ms since epoch). */ at?: number;
      /** The subagent call this call ran inside, when a subagent made it. */ parentId?: string;
      /** The task this call started (a subagent, a background command), as the agent's task updates left it: it can outlive the call. */
      task?: ToolTask;
    }
  /** `hook`: the autonomy event it came from, when it did. `at`: when it happened. */
  | { kind: "notice"; id: string; level: "info" | "error"; text: string; hook?: NoticeHook; at?: number }
  /** A crew report or note (docs/crew.md): a worker's final answer reaching its dork, or a note between them. */
  | { kind: "crew"; id: string; direction: "in" | "out"; peer: { id: string; title: string }; note: boolean; text: string; at: number }
  /** The agent submitted a draft of its machine for approval (docs/builds.md). `approved` is null until the owner decides. */
  | {
      kind: "build";
      id: string;
      draftId: string;
      buildId: string | null;
      buildName: string;
      note?: string;
      /** What the draft changes, as submitted; absent on drafts submitted before the server kept it. */
      changes?: DraftChanges;
      approved: boolean | null;
      /** The agent edited the draft after submitting it: this card is no longer up for a decision. */
      withdrawn?: boolean;
      reason?: string;
      at?: number;
      /** The image build approving it started: the card turns into its steps. */
      run?: ChatRun;
    }
  /**
   * A routine the dork suggested (docs/automations.md): Add or Dismiss while `status` is `pending`, then how it ended. `when`: its
   * triggers in words.
   */
  | { kind: "routine"; id: string; routineId: string; name: string; when: string; instructions: string; status: "pending" | "added" | "dismissed" | "withdrawn"; at: number }
  /** A build run of this session (docs/builds.md): kept at the place of its first event and updated in place, like a ship. */
  | { kind: "buildRun"; id: string; run: ChatRun; at: number }
  /** A candidate verification (docs/services.md): kept at the place of its first event and updated in place. */
  | { kind: "verificationRun"; id: string; run: VerificationRun; at: number }
  /** The agent asked the owner to merge one of its PRs (docs/autonomy.md, "Asking to merge"). `status` is `pending` until answered. */
  | {
      kind: "merge";
      id: string;
      requestId: string;
      repo: string;
      number: number;
      url: string;
      title: string;
      sha: string;
      note?: string;
      status: "pending" | "merged" | "queued" | "declined" | "failed" | "replaced";
      method?: "squash" | "merge" | "rebase";
      reason?: string;
      /** A newer card in the thread asks about the same pull request: this one asks nothing any more. */
      superseded?: true;
      /** When it was answered, or when the transcript saw the pull request merge. */
      decidedAt?: number;
      /** The pull request's live record, laid over the transcript by the client (withLivePrs); the fold never sets it. */
      pr?: LivePr;
      at: number;
    }
  /** A dork asked to change its own setup (docs/self-config.md): Allow once / Always allow / Deny while `pending`. */
  | {
      kind: "approval";
      id: string;
      requestId: string;
      request: ApprovalKind;
      title: string;
      detail?: string;
      reason?: string;
      status: ApprovalStatus;
      error?: string;
      at: number;
    }
  /**
   * The agent asked to use the owner's computer (docs/local-access.md). `status` moves from `pending` to `denied` or `expired`, or to
   * `allowed` and then `done` / `failed` once the command ran or the file was read.
   */
  | {
      kind: "local";
      id: string;
      requestId: string;
      request: LocalKind;
      command?: string;
      cwd?: string;
      path?: string;
      reason: string;
      status: "pending" | "allowed" | "denied" | "expired" | "done" | "failed";
      via?: "session" | "always" | "standing" | "once" | "grant";
      exitCode?: number | null;
      preview?: string;
      truncated?: boolean;
      at: number;
    }
  /** The agent asked the owner for values it uses without reading them (docs/secure-inputs.md). Never holds a value. */
  | {
      kind: "input";
      id: string;
      requestId: string;
      title: string;
      description?: string;
      fields: InputField[];
      /** A sign-in that answers it instead of the fields. */
      link?: InputLink;
      /** Dorks keeps the values (platform custody): no vault save, and the agent never gets them. */
      platform?: boolean;
      /** A pi dork's request: the only hosts the values may be sent to, each with its subdomains. */
      hosts?: string[];
      status: "pending" | "provided" | "dismissed" | "expired";
      /** The fields the owner filled in. */
      names?: string[];
      at: number;
    }
  /** The agent asked to use, save or delete vault items (docs/vault.md): Allow / Deny, every time. Never holds a value. */
  | {
      kind: "vault";
      id: string;
      requestId: string;
      action: VaultAction;
      items: VaultRequestItem[];
      reason?: string;
      /** A pi dork's use: the only hosts the values may be sent to, each with its subdomains. */
      hosts?: string[];
      status: "pending" | "allowed" | "denied" | "expired" | "failed";
      /** The references an allowed use gave the session. */
      refs?: string[];
      /** Why an allowed request could not be done. */
      failure?: string;
      at: number;
    }
  | { kind: "question"; id: string; questions: Question[]; status: "pending" | "answered" | "skipped" | "replied"; response?: string; at: number }
  /** What a merged pull request set off (docs/shipping.md): one card per ship, kept at the place of its first event and updated in place. */
  | { kind: "ship"; id: string; ship: ShipView; at: number }
  /**
   * The end of an agent turn: everything since the previous turn (or user message) belongs to it. `outcome` is null for turns stored
   * before the server stamped outcomes and final answers; render those as they always were.
   */
  | { kind: "turn"; id: string; outcome: TurnOutcome | null; finalId?: string; durationMs: number; /** When it ended (ms since epoch). */ at: number; usage?: TurnUsage };

export interface DorkView {
  lastSeq: number;
  state: DorkState | null;
  blocks: Block[];
  prUrl: string | null;
  rateLimitedUntil: number | null;
  /** How the latest turn ended, or null before the first one (or for turns stored before outcomes existed). */
  lastOutcome: TurnOutcome | null;
  /** What the turn that is running has spent so far (`turn_usage`), until its end says what it spent. Absent when its agent reports none mid-turn. */
  liveUsage?: TurnUsage;
}

export const emptyView = (): DorkView => ({ lastSeq: 0, state: null, blocks: [], prUrl: null, rateLimitedUntil: null, lastOutcome: null });

type EventOf<T extends ClientEvent["type"]> = Extract<ClientEvent, { type: T }>;
/** Applies one event to `v`, a fresh copy of the view (its `blocks` array is already copied, so handlers may push and assign). */
type Handlers = { [T in ClientEvent["type"]]?: (v: DorkView, e: EventOf<T>) => void };

const notice = (v: DorkView, e: ClientEvent, level: "info" | "error", text: string, hook?: NoticeHook) =>
  v.blocks.push({ kind: "notice", id: `n${e.seq}`, level, text, ...(hook ? { hook, at: e.ts } : {}) });
/** The latest card of this draft still waiting for the owner (not decided, not withdrawn), or -1. */
function waitingDraft(v: DorkView, draftId: string): number {
  for (let k = v.blocks.length - 1; k >= 0; k--) {
    const b = v.blocks[k];
    if (b.kind === "build" && b.draftId === draftId && b.approved === null && !b.withdrawn) return k;
  }
  return -1;
}

// Lookups run from the newest block back: what an event updates (a streaming message, a tool's result, a task) is almost always near
// the end, so a long transcript costs the same per event as a short one. Ids are unique per session, so the direction does not change
// which block is found.
function findLast(blocks: readonly Block[], match: (b: Block) => boolean): number {
  for (let k = blocks.length - 1; k >= 0; k--) if (match(blocks[k])) return k;
  return -1;
}
const findLocal = (v: DorkView, requestId: string) => findLast(v.blocks, (b) => b.kind === "local" && b.requestId === requestId);
const findAssistant = (v: DorkView, id: string) => findLast(v.blocks, (b) => b.kind === "assistant" && b.id === id);

function respondToQuestion(v: DorkView, { id, status, body }: QuestionResponse, at: number) {
  const i = findLast(v.blocks, (b) => b.kind === "question" && b.id === id);
  const card = v.blocks[i];
  if (card?.kind === "question") v.blocks[i] = { ...card, status, response: body };
  else v.blocks.push({ kind: "question", id, questions: [], status, response: body, at });
}

const HANDLERS: Handlers = {
  question_responded(v, e) {
    respondToQuestion(v, e, e.ts);
  },
  user_message(v, e) {
    const reply = parseQuestionReply(e.text);
    if (!e.from) {
      if (reply) {
        respondToQuestion(v, reply, e.ts);
        return;
      }
      // A chat message is not an answer to a multiple-choice card: it stays open until answered or skipped on the card.
      // Only an open-ended card from older transcripts, which can be answered nowhere else, is settled by a chat reply.
      const i = findLast(v.blocks, (b) => b.kind === "question" && b.status === "pending");
      const card = v.blocks[i];
      if (card?.kind === "question" && card.questions.some((q) => !q.options)) v.blocks[i] = { ...card, status: "replied" };
    }
    v.blocks.push({
      kind: "user",
      id: `u${e.seq}`,
      text: e.text,
      at: e.ts,
      ...(e.from ? { from: e.from } : {}),
      ...(e.by ? { by: e.by } : {}),
      ...(e.forwarded ? { forwarded: e.forwarded } : {}),
    });
    // The dork's note beside the owner's forwarded words reads as the dork's own message, after them.
    if (e.forwarded?.note) v.blocks.push({ kind: "user", id: `u${e.seq}n`, text: e.forwarded.note, at: e.ts, from: e.forwarded.by });
    v.lastOutcome = null;
  },
  message_forwarded(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "user" && b.id === `u${e.messageSeq}`);
    const b = v.blocks[i];
    if (b?.kind !== "user" || b.forwardedTo?.some((w) => w.id === e.to.id)) return;
    v.blocks[i] = { ...b, forwardedTo: [...(b.forwardedTo ?? []), e.to] };
  },
  message_reaction(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "user" && b.id === `u${e.messageSeq}`);
    const b = v.blocks[i];
    if (b?.kind === "user") v.blocks[i] = { ...b, reaction: e.emoji };
  },
  assistant_delta(v, e) {
    const i = findAssistant(v, e.messageId);
    if (i < 0) v.blocks.push({ kind: "assistant", id: e.messageId, text: e.text, streaming: true, at: e.ts });
    else {
      const b = v.blocks[i] as Extract<Block, { kind: "assistant" }>;
      v.blocks[i] = { ...b, text: b.text + e.text };
    }
  },
  assistant_message(v, e) {
    const i = findAssistant(v, e.messageId);
    const done: Block = { kind: "assistant", id: e.messageId, text: e.text, streaming: false, at: e.ts };
    if (i < 0) v.blocks.push(done);
    else v.blocks[i] = done; // the complete message replaces streamed partials
  },
  tool_use(v, e) {
    if (e.name === QUESTION_TOOL) {
      const request = questionTranscript.safeParse(e.input);
      if (request.success) {
        v.blocks.push({ kind: "question", id: e.toolId, questions: request.data.questions, status: "pending", at: e.ts });
        return;
      }
    }
    v.blocks.push({
      kind: "tool",
      id: e.toolId,
      name: e.name,
      summary: e.summary,
      status: "running",
      at: e.ts,
      ...(e.input ? { input: e.input } : {}),
      ...(e.parentId ? { parentId: e.parentId } : {}),
    });
  },
  tool_result(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "tool" && b.id === e.toolId);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "tool" }>), status: e.ok ? "ok" : "error", preview: e.preview };
  },
  task(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "tool" && (b.id === e.toolId || b.task?.id === e.taskId));
    if (i < 0) return;
    const b = v.blocks[i] as Extract<Block, { kind: "tool" }>;
    const status = e.status ?? b.task?.status ?? "running";
    const task: ToolTask = {
      ...b.task,
      id: e.taskId,
      status,
      ...(e.background !== undefined ? { background: e.background } : {}),
      ...(e.lastTool ? { lastTool: e.lastTool } : {}),
      ...(e.summary ? { summary: e.summary } : {}),
    };
    v.blocks[i] = { ...b, task };
  },
  status(v, e) {
    v.state = e.state;
    // A box that sleeps, restarts or fails takes its agent's tasks with it: none of them reports ending.
    if (e.state !== "working" && e.state !== "idle") endTasks(v);
    // Not working (an idle agent, a restart that cut its turn short with no result): no call of its turns still runs.
    if (e.state !== "working") endCalls(v);
  },
  turn_usage(v, e) {
    v.liveUsage = e.usage;
  },
  turn_complete(v, e) {
    // Messages still streaming belong to this turn: the previous turn's end settled everything before it. Walk back to it, not the whole
    // transcript; the final answer is looked up on its own in case it came first.
    let finalSeen = !e.finalMessageId;
    for (let k = v.blocks.length - 1; k >= 0; k--) {
      const b = v.blocks[k];
      if (b.kind === "turn") break;
      if (b.kind !== "assistant") continue;
      const final = b.id === e.finalMessageId;
      finalSeen ||= final;
      if (b.streaming || final) v.blocks[k] = { ...b, streaming: false, ...(final ? { final: true } : {}) };
    }
    if (!finalSeen) {
      const i = findAssistant(v, e.finalMessageId!);
      if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "assistant" }>), streaming: false, final: true };
    }
    // A call its turn ended without answering (a Stop, a subagent cut off) ran no further.
    endCalls(v);
    // A turn that ends without saying what it spent keeps the last total it reported while it ran.
    const usage = e.usage ?? v.liveUsage;
    delete v.liveUsage;
    v.blocks.push({ kind: "turn", id: `t${e.seq}`, outcome: e.outcome ?? null, finalId: e.finalMessageId, durationMs: e.durationMs, at: e.ts, ...(usage ? { usage } : {}) });
    v.lastOutcome = e.outcome ?? null;
  },
  answer_condensed(v, e) {
    const i = findAssistant(v, e.messageId);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "assistant" }>), condensed: e.text };
  },
  pr_opened(v, e) {
    v.prUrl = e.url;
    notice(v, e, "info", `PR opened: ${e.url}`, { type: "pr_opened", url: e.url, number: e.number });
  },
  pr_merged(v, e) {
    v.prUrl = e.url;
    const url = e.url.toLowerCase();
    for (const [i, block] of v.blocks.entries()) {
      // Merged is final however it happened: every card for the PR says so, also one the owner dismissed or whose own merge failed.
      if (block.kind === "merge" && block.status !== "merged" && block.status !== "replaced" && block.url.toLowerCase() === url) {
        v.blocks[i] = { ...block, status: "merged", decidedAt: e.ts };
      }
    }
    notice(v, e, "info", `PR merged: ${e.url}`, { type: "pr_merged", url: e.url, number: e.number });
  },
  ship(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "ship" && b.ship.id === e.ship.id);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "ship" }>), ship: e.ship };
    else v.blocks.push({ kind: "ship", id: `s${e.seq}`, ship: e.ship, at: e.ts });
  },
  notify(v, e) {
    // A standing job's notice is a plain line for the owner, not an autonomy digest.
    if (e.source === "job") return notice(v, e, "info", e.text);
    notice(v, e, "info", e.text, { type: "notify", kinds: e.kinds, prs: e.prs, text: e.text, ...(e.source ? { source: e.source } : {}) });
  },
  routine_suggested(v, e) {
    v.blocks.push({ kind: "routine", id: `r${e.seq}`, routineId: e.routineId, name: e.name, when: e.when, instructions: e.instructions, status: "pending", at: e.ts });
  },
  routine_decision(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "routine" && b.routineId === e.routineId && b.status === "pending");
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "routine" }>), status: e.outcome };
  },
  crew(v, e) {
    v.blocks.push({ kind: "crew", id: `c${e.seq}`, direction: e.direction, peer: e.peer, note: e.kind === "note", text: e.text, at: e.ts });
  },
  subscription(v, e) {
    notice(v, e, e.status === "stalled" ? "error" : "info", `${e.repo}#${e.number}: ${e.status}${e.reason ? ` (${e.reason})` : ""}`, {
      type: "subscription",
      repo: e.repo,
      number: e.number,
      status: e.status,
      ...(e.reason ? { reason: e.reason } : {}),
    });
  },
  build_draft(v, e) {
    v.blocks.push({ kind: "build", id: `b${e.seq}`, draftId: e.draftId, buildId: e.buildId, buildName: e.buildName, note: e.note, changes: e.changes, approved: null, at: e.ts });
  },
  build_run(v, e) {
    // An image build of an approved change becomes that change's card (its steps replace Review and Approve), whoever started it, and so
    // does a rebuild after it failed or was cancelled: one card per change. Trials, and rebuilds after a success, are cards of their own,
    // kept where they started.
    let draft = findLast(v.blocks, (b) => b.kind === "build" && b.run?.id === e.run.id);
    if (draft < 0 && e.run.kind === "image")
      for (let k = v.blocks.length - 1; k >= 0; k--) {
        const b = v.blocks[k];
        if (b.kind !== "build" || b.buildId !== e.run.buildId || b.approved !== true) continue;
        if (!b.run || b.run.status === "failed" || b.run.status === "cancelled") draft = k;
        break;
      }
    if (draft >= 0) {
      v.blocks[draft] = { ...(v.blocks[draft] as Extract<Block, { kind: "build" }>), run: e.run };
      return;
    }
    const i = findLast(v.blocks, (b) => b.kind === "buildRun" && b.run.id === e.run.id);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "buildRun" }>), run: e.run };
    else v.blocks.push({ kind: "buildRun", id: `r${e.seq}`, run: e.run, at: e.ts });
  },
  preview_run(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "verificationRun" && b.run.id === e.run.id);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "verificationRun" }>), run: e.run };
    else v.blocks.push({ kind: "verificationRun", id: `p${e.seq}`, run: e.run, at: e.ts });
  },
  build_withdrawn(v, e) {
    const i = waitingDraft(v, e.draftId);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "build" }>), withdrawn: true };
  },
  build_decision(v, e) {
    // A session can submit the same draft again after a decision: the decision belongs to the latest card still waiting.
    const i = waitingDraft(v, e.draftId);
    if (i >= 0) v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "build" }>), approved: e.approved, reason: e.reason };
    else notice(v, e, "info", `${e.approved ? "Approved" : "Rejected"} the machine draft for ${e.buildName}${e.reason ? `: ${e.reason}` : ""}`);
  },
  merge_request(v, e) {
    // One card speaks for a pull request: an older one for the same PR, whatever became of it, is not a second ask.
    const url = e.url.toLowerCase();
    for (const [i, block] of v.blocks.entries()) {
      if (block.kind === "merge" && !block.superseded && block.requestId !== e.requestId && block.url.toLowerCase() === url) v.blocks[i] = { ...block, superseded: true };
    }
    v.blocks.push({ kind: "merge", id: `m${e.seq}`, requestId: e.requestId, repo: e.repo, number: e.number, url: e.url, title: e.title, sha: e.sha, note: e.note, status: "pending", at: e.ts });
  },
  merge_decision(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "merge" && b.requestId === e.requestId);
    if (i < 0) return;
    const block = v.blocks[i] as Extract<Block, { kind: "merge" }>;
    // GitHub may confirm the merge before the card receives the result of its own merge attempt.
    if (block.status === "merged" && e.status !== "merged") return;
    v.blocks[i] = { ...block, status: e.status, method: e.method, reason: e.reason, decidedAt: e.ts };
  },
  approval_request(v, e) {
    v.blocks.push({ kind: "approval", id: `a${e.seq}`, requestId: e.requestId, request: e.kind, title: e.title, detail: e.detail, reason: e.reason, status: "pending", at: e.ts });
  },
  approval_decision(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "approval" && b.requestId === e.requestId);
    if (i < 0) return;
    v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "approval" }>), status: e.status, error: e.reason };
  },
  local_request(v, e) {
    v.blocks.push({ kind: "local", id: `l${e.seq}`, requestId: e.requestId, request: e.kind, command: e.command, cwd: e.cwd, path: e.path, reason: e.reason, status: "pending", at: e.ts });
  },
  local_decision(v, e) {
    const i = findLocal(v, e.requestId);
    if (i < 0) return;
    const b = v.blocks[i] as Extract<Block, { kind: "local" }>;
    v.blocks[i] = { ...b, status: e.decision, via: e.via };
  },
  local_result(v, e) {
    const i = findLocal(v, e.requestId);
    if (i < 0) return;
    const b = v.blocks[i] as Extract<Block, { kind: "local" }>;
    v.blocks[i] = { ...b, status: e.ok ? "done" : "failed", exitCode: e.exitCode, preview: e.preview, truncated: e.truncated };
  },
  input_request(v, e) {
    v.blocks.push({
      kind: "input",
      id: `i${e.seq}`,
      requestId: e.requestId,
      title: e.title,
      description: e.description,
      fields: e.fields,
      ...(e.link ? { link: e.link } : {}),
      ...(e.platform ? { platform: true } : {}),
      ...(e.hosts?.length ? { hosts: e.hosts } : {}),
      status: "pending",
      at: e.ts,
    });
  },
  input_response(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "input" && b.requestId === e.requestId);
    if (i < 0) return;
    v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "input" }>), status: e.status, names: e.names };
  },
  vault_request(v, e) {
    v.blocks.push({
      kind: "vault",
      id: `v${e.seq}`,
      requestId: e.requestId,
      action: e.action,
      items: e.items,
      reason: e.reason,
      ...(e.hosts?.length ? { hosts: e.hosts } : {}),
      status: "pending",
      at: e.ts,
    });
  },
  vault_decision(v, e) {
    const i = findLast(v.blocks, (b) => b.kind === "vault" && b.requestId === e.requestId);
    if (i < 0) return;
    v.blocks[i] = { ...(v.blocks[i] as Extract<Block, { kind: "vault" }>), status: e.status, refs: e.refs, failure: e.reason };
  },
  rate_limited(v, e) {
    v.rateLimitedUntil = e.resetsAt ?? null;
    notice(v, e, "error", e.resetsAt ? `Rate limited until ${new Date(e.resetsAt).toISOString()}` : "Rate limited");
  },
  agent_exited(v, e) {
    endTasks(v);
    endTools(v);
    endDeadTurn(v, e);
    notice(v, e, "error", e.message);
  },
  turn_recovered(v, e) {
    endTasks(v);
    endTools(v);
    notice(v, e, "info", e.message);
  },
  error(v, e) {
    notice(v, e, "error", e.message);
  },
};

/**
 * The agent died under a turn: that turn ends here, failed, so its "Worked for" stops at the death instead of running on to the next
 * message (hours later, when nobody noticed). Nothing when no turn was running (no work since the last turn's end).
 */
function endDeadTurn(v: DorkView, e: ClientEvent) {
  let from: number | undefined;
  let worked = false;
  for (let k = v.blocks.length - 1; k >= 0; k--) {
    const b = v.blocks[k];
    if (b.kind === "turn") break;
    if (b.kind === "tool" || b.kind === "assistant") ((worked = true), (from = b.at ?? from));
    if (b.kind === "user") {
      from = b.at ?? from;
      break;
    }
  }
  if (!worked) return;
  const usage = v.liveUsage;
  delete v.liveUsage;
  v.blocks.push({ kind: "turn", id: `t${e.seq}`, outcome: "failed", finalId: undefined, durationMs: from === undefined ? 0 : Math.max(0, e.ts - from), at: e.ts, ...(usage ? { usage } : {}) });
  v.lastOutcome = "failed";
}

/** A tool call still running when its agent died never gets a result: it ends as failed instead of spinning. */
function endTools(v: DorkView) {
  v.blocks = v.blocks.map((b) => (b.kind === "tool" && b.status === "running" ? { ...b, status: "error" } : b));
}

/** Marks every task still running as stopped: the agent that ran them is gone. */
function endTasks(v: DorkView) {
  v.blocks = v.blocks.map((b) => (b.kind === "tool" && b.task?.status === "running" ? { ...b, task: { ...b.task, status: "stopped" } } : b));
}

/**
 * Ends every call still running: its turn or its agent ended without answering it, and nothing will now. Only the calls of a
 * background subagent whose task still runs carry on, since that agent outlives the turn.
 */
function endCalls(v: DorkView) {
  if (!v.blocks.some((b) => b.kind === "tool" && b.status === "running")) return;
  const live = new Set(v.blocks.flatMap((b) => (b.kind === "tool" && b.task?.status === "running" ? [b.id] : [])));
  v.blocks = v.blocks.map((b) =>
    b.kind === "tool" && b.status === "running" && !live.has(b.id) && !(b.parentId && live.has(b.parentId)) ? { ...b, status: "error", preview: b.preview ?? INTERRUPTED_CALL } : b,
  );
}

function applyEvent(view: DorkView, e: ClientEvent) {
  view.lastSeq = e.seq;
  const handle = HANDLERS[e.type] as ((v: DorkView, e: ClientEvent) => void) | undefined;
  handle?.(view, e);
}

/** Pure + idempotent: events at or below lastSeq are ignored, so replays can never duplicate output. */
export function fold(view: DorkView, e: ClientEvent): DorkView {
  if (e.seq <= view.lastSeq) return view;
  const next = { ...view, blocks: [...view.blocks] };
  applyEvent(next, e);
  return next;
}

/** Folds ordered events onto `view` with one copy of its blocks for the whole batch, not one per event. Pure, like `fold`. */
export function foldMany(view: DorkView, events: readonly ClientEvent[]): DorkView {
  const next = { ...view, blocks: [...view.blocks] };
  for (const event of events) if (event.seq > next.lastSeq) applyEvent(next, event);
  return next;
}

/** Fold an ordered history in one private view, without copying its growing block list after every event. */
export const foldHistory = (events: readonly ClientEvent[]): DorkView => foldMany(emptyView(), events);
