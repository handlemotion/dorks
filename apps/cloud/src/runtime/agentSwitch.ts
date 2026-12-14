/**
 * Moving a dork to another runtime (Claude Code, Codex, Antigravity, Devin): the owner picks another provider's model in the dork's
 * Details or its composer (POST /dorks/:id/model with `provider`). Its row takes the new provider and model and forgets the old agent's
 * session, so the bridge starts the new runtime with a fresh session (an awake box at once, once its turn ends; an asleep one at its
 * next wake). The old session's history stays with the old CLI, so the switch writes a short handoff: the standing instructions and the
 * recent conversation from the transcript. configure carries it and the bridge briefs the new session with it on its first turn
 * (infra/bridge hooks.ts sessionStart). `switch_pending` lasts until the new runtime takes its first message: the picker says the
 * switch is on its way meanwhile.
 */
import { rosterModelName } from "@dorks/shared/roster";
import type { ClientEvent } from "@dorks/shared";
import { modelChoiceFor, reconfigure, type DorkRow } from "./api";
import { antigravityReady } from "./antigravity";
import { credentialOrg, sessionMember } from "./agentAccounts";
import { codexAuth, hostedCodexOn } from "./codex";
import { devinCredentials } from "./devin";
import type { RuntimeEnv } from "./env";
import { listEvents } from "./events";

/** The runtimes a dork can be moved to. A pi dork thinks in the Worker (brain.ts) and stays there; OpenCode only runs on a Mac. */
const SWITCHABLE = new Set(["claude", "codex", "antigravity", "devin"]);
const RUNTIME_NAMES: Record<string, string> = { claude: "Claude Code", codex: "Codex", antigravity: "Antigravity", devin: "Devin", opencode: "OpenCode" };
/** How much of the conversation the handoff carries: the last exchanges, each clipped. */
const HANDOFF_LINES = 12;
const LINE_CHARS = 700;
export const MAX_HANDOFF_CHARS = 8000;

export class SwitchError extends Error {
  constructor(
    readonly status: 400 | 409 | 412,
    readonly code: "invalid" | "conflict" | "onboarding_incomplete",
    message: string,
  ) {
    super(message);
  }
}

/** Throws a SwitchError when `to` cannot run this dork: one that is not switchable, or not connected for the member it runs for. */
export async function checkRuntime(env: RuntimeEnv, row: DorkRow, to: string): Promise<void> {
  const local = row.location === "local";
  if (row.provider === "pi") throw new SwitchError(400, "invalid", "A Pi dork keeps its brain");
  if (!SWITCHABLE.has(to) && !(local && to === "opencode")) throw new SwitchError(400, "invalid", `A dork cannot run on ${to}`);
  // A local dork's CLIs use their own logins on the Mac (docs/local-dorks.md): one that is signed out says so in the chat.
  if (local) return;
  const from = (agent: "codex" | "antigravity" | "devin") => credentialOrg(env, row.org_id, sessionMember(row), agent);
  if (to === "antigravity") {
    const org = await from("antigravity");
    if (!org || !(await antigravityReady(env, org))) throw new SwitchError(412, "onboarding_incomplete", "Antigravity is not connected: connect it in Settings › Connections");
  } else if (to === "codex") {
    if (!hostedCodexOn(env)) throw new SwitchError(400, "invalid", "Codex is off on Dorks Cloud");
    const org = await from("codex");
    if (!org || !(await codexAuth(env, org).catch(() => null))) throw new SwitchError(412, "onboarding_incomplete", "Codex is not connected: connect it in Settings › Connections");
  } else if (to === "devin") {
    const org = await from("devin");
    if (!org || !(await devinCredentials(env, org))) throw new SwitchError(412, "onboarding_incomplete", "Devin is not connected: connect it in Settings › Connections");
  }
  // Claude Code needs nothing ahead: a member without their own token is asked for it in the thread (claudeSignIn.ts).
}

/** "Claude Code (Opus 5.5)": a runtime and the model it runs, by the names people use. */
export function runtimeLabel(provider: string, model: string | null | undefined): string {
  const runtime = RUNTIME_NAMES[provider] ?? provider;
  const name = rosterModelName(provider, model);
  return name && name !== runtime ? `${runtime} (${name})` : runtime;
}

/** One exchange of the recent conversation: what the owner (or a worker's report) said, or the dork's final answer. */
export type HandoffLine = { who: "owner" | "dork"; text: string };

/** The recent conversation from the transcript, oldest first: the messages it took and its final answers. Best effort: none on a read failure. */
export async function recentLines(env: RuntimeEnv, row: Pick<DorkRow, "id" | "org_id">): Promise<HandoffLine[]> {
  const page = await listEvents(env, row.org_id, row.id, { limit: 400 }).catch((e: unknown) => {
    console.error("agent switch: could not read the transcript", e instanceof Error ? e.message.slice(0, 200) : e);
    return { events: [] as ClientEvent[] };
  });
  const events = [...page.events].sort((a, b) => a.seq - b.seq);
  const finals = new Set(events.flatMap((e) => (e.type === "turn_complete" && e.finalMessageId ? [e.finalMessageId] : [])));
  const lines = events.flatMap((e): HandoffLine[] => {
    if (e.type === "user_message")
      return [
        {
          who: "owner",
          text:
            (e.from ? `(from ${e.from.title}) ` : e.forwarded ? `(forwarded by ${e.forwarded.by.title}) ` : "") +
            e.text +
            (e.forwarded?.note ? `\n(${e.forwarded.by.title}'s note) ${e.forwarded.note}` : ""),
        },
      ];
    if (e.type === "assistant_message" && finals.has(e.messageId)) return [{ who: "dork", text: e.text }];
    return [];
  });
  return lines.slice(-HANDOFF_LINES);
}

const clipLine = (s: string) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > LINE_CHARS ? `${one.slice(0, LINE_CHARS)}…` : one;
};

/**
 * The note a dork's new runtime starts with: where it came from, its standing instructions and the recent conversation. Plain text,
 * read once as part of the new session's briefing; never shown in the thread.
 */
export function handoffText(o: { from: string; to: string; instructions?: string | null; lines: HandoffLine[] }): string {
  const parts = [
    "## Handoff",
    `Until now you ran on ${o.from}. The owner moved you to ${o.to}, so this is a fresh session: your earlier session's history did not come with you. This note is what you need from it. Carry on as the same dork; mention the move only if asked.`,
  ];
  if (o.instructions?.trim()) parts.push("", "Your standing instructions from the owner (still in force):", o.instructions.trim());
  if (o.lines.length) {
    parts.push("", "The recent conversation, oldest first:");
    for (const l of o.lines) parts.push(`- ${l.who === "owner" ? "Owner" : "You"}: ${clipLine(l.text)}`);
  } else parts.push("", "There was no conversation yet.");
  const text = parts.join("\n");
  return text.length > MAX_HANDOFF_CHARS ? `${text.slice(0, MAX_HANDOFF_CHARS - 1)}…` : text;
}

/**
 * Moves the dork to `to` on the model {model, effort} named (checked against what that runtime offers, as a model change is): its next
 * turn runs there, in a fresh session briefed with the handoff. Throws a SwitchError, ChoiceError or CodexError for a choice it cannot run.
 */
export async function switchRuntime(env: RuntimeEnv, row: DorkRow, to: string, b: { model?: unknown; effort?: unknown }) {
  if (row.archived) throw new SwitchError(409, "conflict", "This worker is archived");
  await checkRuntime(env, row, to);
  // The model as the new runtime takes it: its own list is not known yet (the old agent's is), so the org's or the known one decides.
  const next = await modelChoiceFor(env, { ...row, provider: to, model: null, effort: null, model_choices: null, agent_model: null }, { ...b, fast: false });
  const handoff = handoffText({
    from: runtimeLabel(row.provider, row.agent_model ?? row.model),
    to: runtimeLabel(to, next.model),
    instructions: row.instructions,
    lines: await recentLines(env, row),
  });
  await reconfigure(env, row, {
    provider: to,
    model: next.model,
    effort: next.effort,
    fast: 0,
    // The old agent's: its session cannot be resumed by another CLI, and its model list and confirmed model are not this one's.
    agent_session_id: null,
    agent_model: null,
    agent_effort: null,
    model_choices: null,
    codex_model_choices: null,
    handoff,
    switch_pending: 1,
  });
  return { provider: to, ...next };
}
