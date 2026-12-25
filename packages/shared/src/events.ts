import { questionResponse } from "./questions.ts";
import { z } from "zod";
import { notifyKind, prRef } from "./autonomy.ts";
import { appError, type AppError } from "./errors.ts";
import { inputField, inputLink } from "./inputs.ts";
import { vaultAction, vaultRequestItem } from "./vault.ts";
import { shipView } from "./ship.ts";
import { chatRun, verificationRun } from "./builds.ts";
import { draftChanges } from "./buildDiff.ts";
import { approvalKind, approvalStatus } from "./approvals.ts";

/** The result of a call its agent never answered: its turn or the agent itself ended (or restarted) first. */
export const INTERRUPTED_CALL = "Interrupted: the agent ended before this call returned.";

export const dorkState = z.enum(["creating", "working", "idle", "sleeping", "waking", "error"]);

/**
 * What an agent may ask to do on the owner's computer: run a shell command, read one text file, or call one Cua Driver tool (`computer`,
 * its `command` is the tool name then its arguments as JSON).
 */
export const localKind = z.enum(["run", "read", "computer"]);
export type LocalKind = z.infer<typeof localKind>;

export const turnOutcome = z.enum(["done", "stopped", "failed"]);
/** A turn's tokens: new input, output (thinking included), cache reads and cache writes, and its cost at API list prices (USD). */
export const turnUsage = z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number(), costUsd: z.number().optional() });
export type TurnUsage = z.infer<typeof turnUsage>;
export type TurnOutcome = z.infer<typeof turnOutcome>;

const base = { seq: z.number().int(), dorkId: z.string(), ts: z.number() };

/** Who forwarded the owner's message to a worker (a user_message's `forwarded`), and the note it added. */
export const forwardedFrom = z.object({ by: z.object({ id: z.string(), title: z.string() }), note: z.string().optional() });
export type ForwardedFrom = z.infer<typeof forwardedFrom>;

/** The reactions a dork can leave on its owner's message (message_react): a small fixed set. */
export const REACTIONS = ["👍", "❤️", "😂", "👀", "✅", "🙏"] as const;
export type Reaction = (typeof REACTIONS)[number];
export const isReaction = (v: unknown): v is Reaction => typeof v === "string" && (REACTIONS as readonly string[]).includes(v);

export const clientEvent = z.discriminatedUnion("type", [
  // `from`: a message a coordinator dork sent its worker (docs/crew.md); absent for the owner's own messages.
  // `by`: the teammate who sent it on a team server (docs/cloud.md); absent for the local owner's own messages.
  // `forwarded`: the owner's own words, which their dork (`by`) forwarded to this worker as they wrote them (dork_forward), with the
  // dork's own `note` beside them. `text` is the owner's words alone.
  z.object({
    ...base,
    type: z.literal("user_message"),
    text: z.string(),
    from: z.object({ id: z.string(), title: z.string() }).optional(),
    by: z.object({ id: z.string(), name: z.string() }).optional(),
    forwarded: forwardedFrom.optional(),
    // The command id it was sent with: a client that sent it with its own id (POST messages' `cid`) swaps its optimistic row for this one.
    cid: z.string().optional(),
  }),
  // In a dork's own chat (docs/crew.md, "Forwarding and reactions"): it forwarded the owner's message `messageSeq` (its user_message's
  // seq) to its worker `to`, or reacted to it with `emoji` (one reaction a message: a later one replaces it).
  z.object({ ...base, type: z.literal("message_forwarded"), messageSeq: z.number(), to: z.object({ id: z.string(), title: z.string() }) }),
  z.object({ ...base, type: z.literal("message_reaction"), messageSeq: z.number(), emoji: z.string() }),
  z.object({ ...base, type: z.literal("assistant_delta"), messageId: z.string(), text: z.string() }),
  z.object({ ...base, type: z.literal("assistant_message"), messageId: z.string(), text: z.string() }),
  z.object({
    ...base,
    type: z.literal("tool_use"),
    toolId: z.string(),
    name: z.string(),
    summary: z.string(),
    // The call's arguments, each long string clipped: the progress panel shows them and draws an edit's diff from them. Absent on events
    // stored before calls kept their input.
    input: z.record(z.string(), z.unknown()).optional(),
    // The subagent call (Claude's Agent/Task tool) this call ran inside, when a subagent made it. Absent on the agent's own calls.
    parentId: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal("tool_result"), toolId: z.string(), ok: z.boolean(), preview: z.string() }),
  // A task the agent runs beside its turn (Claude's `system/task_*`: a subagent or a background command), which can outlive the turn that
  // started it. `toolId`: the call that started it; later updates may name only `taskId`. `status` is absent on a progress update;
  // `lastTool` is the name of the task's newest call, `summary` a short line of what it is doing or, once it ended, what it found.
  z.object({
    ...base,
    type: z.literal("task"),
    taskId: z.string(),
    toolId: z.string().optional(),
    status: z.enum(["running", "done", "failed", "stopped"]).optional(),
    background: z.boolean().optional(),
    lastTool: z.string().optional(),
    summary: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal("status"), state: dorkState }),
  // The end of an agent turn. `finalMessageId` names the turn's final answer: the last assistant message with no tool call after it,
  // stamped by the server from the agent's stream (clients never guess it from position). `outcome` is how the turn ended: `stopped`
  // after the user's Stop, `failed` when the agent reported an error. Both are absent on events stored before they existed, and
  // `outcome` on a turn that made way for the user's next message (sent mid-turn, it cut short an answer still being written).
  // `usage`: what the turn spent, every model and subagent of it, when the agent reports it (Claude Code, Pi): tokens by kind and the
  // API list-price equivalent (docs/research/usage-limits.md). Absent for agents that report none and on older events.
  z.object({
    ...base,
    type: z.literal("turn_complete"),
    durationMs: z.number(),
    finalMessageId: z.string().optional(),
    outcome: turnOutcome.optional(),
    usage: turnUsage.optional(),
  }),
  // What the running turn has spent so far, every few seconds while the agent reports it (infra/bridge/src/usage.ts): the latest one
  // replaces the ones before it, and the turn's `turn_complete` replaces them all. `costUsd` is an estimate at list prices until then.
  z.object({ ...base, type: z.literal("turn_usage"), usage: turnUsage }),
  // A long final answer condensed for reading (yapgate, infra/bridge/src/condense.ts): `text` is shown in place of the message
  // `messageId` names, whose own text stays in the transcript, a click away.
  z.object({ ...base, type: z.literal("answer_condensed"), messageId: z.string(), text: z.string() }),
  z.object({ ...base, type: z.literal("pr_opened"), url: z.string(), number: z.number() }),
  z.object({ ...base, type: z.literal("pr_merged"), url: z.string(), number: z.number() }),
  // After a merge, what the merge commit set off (docs/shipping.md): the whole snapshot each time it changes; the latest per `ship.id` wins.
  z.object({ ...base, type: z.literal("ship"), ship: shipView }),
  // An autonomy notification was handed to the agent (the transcript's event card). `text` is the human-readable digest, without the envelope.
  // A crew report or note (docs/crew.md): `in` received from `peer`, `out` sent to it. A report is a worker's final answer.
  z.object({
    ...base,
    type: z.literal("crew"),
    direction: z.enum(["in", "out"]),
    peer: z.object({ id: z.string(), title: z.string() }),
    kind: z.enum(["report", "note"]),
    text: z.string(),
  }),
  // `source`: "preview" for the owner's preview comments (docs/architecture.md, "Preview comments"); "job" for a standing job's notice
  // to the owner (docs/automations.md, "Standing jobs": a job made, changed or deleted, or one that woke the dork); "merge" / "approval"
  // for the owner's decision on a merge or setup card waking the next turn; absent for GitHub.
  questionResponse.extend({ ...base, type: z.literal("question_responded") }),
  z.object({ ...base, type: z.literal("notify"), kinds: z.array(notifyKind), prs: z.array(prRef), text: z.string(), source: z.enum(["preview", "job", "merge", "approval"]).optional() }),
  // Routines (docs/automations.md): the dork suggested one with job_create, a card with Add and Dismiss until the owner decides; then
  // how it ended: `added` (it runs from now), `dismissed` (deleted), or `withdrawn` (the dork deleted or replaced it first).
  z.object({ ...base, type: z.literal("routine_suggested"), routineId: z.string(), name: z.string(), when: z.string(), instructions: z.string() }),
  z.object({ ...base, type: z.literal("routine_decision"), routineId: z.string(), name: z.string(), outcome: z.enum(["added", "dismissed", "withdrawn"]) }),
  // A PR subscription changed (subscribed, ended, or stalled after CI_FIX_MAX_ATTEMPTS).
  z.object({ ...base, type: z.literal("subscription"), repo: z.string(), number: z.number(), status: z.enum(["active", "stalled", "ended"]), reason: z.string().optional() }),
  // Builds (docs/builds.md): the agent submitted a draft of its machine for the owner's approval, and the owner's answer.
  // `changes`: what the draft changes against the build, taken at submission (absent on drafts submitted before it existed).
  z.object({
    ...base,
    type: z.literal("build_draft"),
    draftId: z.string(),
    buildId: z.string().nullable(),
    buildName: z.string(),
    note: z.string().optional(),
    changes: draftChanges.optional(),
  }),
  // The agent edited its submitted draft, which takes it back from the owner until it submits again.
  z.object({ ...base, type: z.literal("build_withdrawn"), draftId: z.string(), buildId: z.string().nullable(), buildName: z.string() }),
  z.object({ ...base, type: z.literal("build_decision"), draftId: z.string(), buildId: z.string().nullable(), buildName: z.string(), approved: z.boolean(), reason: z.string().optional() }),
  // A build run this session started, or the image build its approved draft set off: appended again as it moves, one card in the chat.
  z.object({ ...base, type: z.literal("build_run"), run: chatRun }),
  // A verification of this session (docs/services.md): appended again as it moves, one card in the chat.
  z.object({ ...base, type: z.literal("preview_run"), run: verificationRun }),
  // Asking to merge (docs/autonomy.md, "Asking to merge"): the agent asked the owner to merge one of its PRs at `sha`, and how it ended.
  z.object({
    ...base,
    type: z.literal("merge_request"),
    requestId: z.string(),
    repo: z.string(),
    number: z.number(),
    url: z.string(),
    title: z.string(),
    sha: z.string(),
    note: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("merge_decision"),
    requestId: z.string(),
    status: z.enum(["merged", "queued", "declined", "failed", "replaced"]),
    method: z.enum(["squash", "merge", "rebase"]).optional(),
    reason: z.string().optional(),
  }),
  // A dork configuring itself (docs/self-config.md): a change that asks first (Allow once / Always allow / Deny), and how it ended.
  z.object({
    ...base,
    type: z.literal("approval_request"),
    requestId: z.string(),
    kind: approvalKind,
    title: z.string(),
    detail: z.string().optional(),
    reason: z.string().optional(),
  }),
  z.object({
    ...base,
    type: z.literal("approval_decision"),
    requestId: z.string(),
    status: approvalStatus.exclude(["pending"]),
    reason: z.string().optional(),
  }),
  // Local access (docs/local-access.md): the agent asked to run a command or read a file on the owner's own computer, the owner's
  // answer (asked once per session, or covered by an earlier answer), and what came back.
  z.object({
    ...base,
    type: z.literal("local_request"),
    requestId: z.string(),
    kind: localKind,
    command: z.string().optional(),
    cwd: z.string().optional(),
    path: z.string().optional(),
    reason: z.string(),
  }),
  z.object({
    ...base,
    type: z.literal("local_decision"),
    requestId: z.string(),
    decision: z.enum(["allowed", "denied", "expired"]),
    // `session`: the owner allowed this session to use the computer; `always`: the owner allowed every session (the localAlwaysAllow
    // setting); `standing`: an earlier answer covered it. `once` and `grant` are per-command answers in transcripts from before.
    via: z.enum(["session", "always", "standing", "once", "grant"]).optional(),
  }),
  z.object({ ...base, type: z.literal("local_result"), requestId: z.string(), ok: z.boolean(), exitCode: z.number().nullable().optional(), preview: z.string(), truncated: z.boolean().optional() }),
  // Secure inputs (docs/secure-inputs.md): the agent asked the owner for values it may use but never read, and how that ended. Neither
  // event carries a value: `names` are the fields the owner filled in.
  // `link`: a sign-in that answers the request another way (the model connect card's "Sign in with OpenRouter"). `platform`: Dorks
  // keeps the values (platform custody), so they are never saved to a vault or handed to the agent.
  z.object({
    ...base,
    type: z.literal("input_request"),
    requestId: z.string(),
    title: z.string(),
    description: z.string().optional(),
    fields: z.array(inputField),
    link: inputLink.optional(),
    platform: z.boolean().optional(),
    /** A pi dork's request: the only hosts its values may be sent to (each with its subdomains). */
    hosts: z.array(z.string()).optional(),
  }),
  z.object({ ...base, type: z.literal("input_response"), requestId: z.string(), status: z.enum(["provided", "dismissed", "expired"]), names: z.array(z.string()).optional() }),
  // The vault (docs/vault.md): the agent asked to use, save or delete vault items, and the owner's answer. No value in either: `refs`
  // are the references an allowed use gave the session.
  // `hosts` (a pi dork's use): the only hosts the values may be sent to, each with its subdomains.
  z.object({
    ...base,
    type: z.literal("vault_request"),
    requestId: z.string(),
    action: vaultAction,
    items: z.array(vaultRequestItem),
    reason: z.string().optional(),
    hosts: z.array(z.string()).optional(),
  }),
  z.object({
    ...base,
    type: z.literal("vault_decision"),
    requestId: z.string(),
    status: z.enum(["allowed", "denied", "expired", "failed"]),
    refs: z.array(z.string()).optional(),
    reason: z.string().optional(),
  }),
  z.object({ ...base, type: z.literal("rate_limited"), resetsAt: z.number().optional() }),
  z.object({ ...base, type: z.literal("agent_exited"), message: z.string() }),
  // A turn died (its agent was killed, the machine restarted) and was restarted by itself (turnDeath.ts): a line in the chat, not an error.
  z.object({ ...base, type: z.literal("turn_recovered"), message: z.string() }),
  // `error` is the typed form (absent on events stored before the taxonomy); `message` is always present for display.
  z.object({ ...base, type: z.literal("error"), message: z.string(), error: appError.optional() }),
]);

export type ClientEvent = z.infer<typeof clientEvent>;
export type DorkState = z.infer<typeof dorkState>;

type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;
/** An event before the server assigns seq / dorkId / ts. */
export type ClientEventBody = DistributiveOmit<ClientEvent, "seq" | "dorkId" | "ts">;

/** The `error` event for a typed error: `message` stays populated so older clients and stored-event readers keep working. */
export const errorEvent = (error: AppError): Extract<ClientEventBody, { type: "error" }> => ({ type: "error", message: error.message, error });
