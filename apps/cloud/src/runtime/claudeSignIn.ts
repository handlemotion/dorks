// Claude Code workers sign in with their member's own token (`claude setup-token`), never a team's: Anthropic's terms have each end
// user authenticate with their own credentials (docs/research/hosted-sign-ins-2026.md). A cloud session whose member has none asks
// in its thread with a card instead of failing: platform custody (inputs.ts), so the token goes straight to the member's own
// workspace and never through the bridge, and the bridge's configure retries until it is there. A token a member once saved as
// their team's becomes their own the first time one of their sessions needs it (the team keeps no copy).
import type { InputField } from "@dorks/shared";
import { realtimeFromEnv } from "../realtime/index.ts";
import { credentialOrg, sessionMember } from "./agentAccounts";
import { sessionCard } from "./chatCards";
import type { RuntimeEnv } from "./env";
import { InputError, requestPlatformInput } from "./inputs";
import { dispatch, type SessionRow } from "./lifecycle";
import { deleteSecret, getSecret, setSecret } from "./secrets";
import { can, workspaceRole } from "../teams";

export const CLAUDE_SIGN_IN_CUSTODY = "claude_sign_in";
export const CLAUDE_TOKEN = "CLAUDE_CODE_OAUTH_TOKEN";
const FIELD = "CLAUDE_TOKEN";
const PREFIX = "sk-ant-";

type Session = SessionRow & { created_by?: string | null };

/** The Claude token a session of `orgId` run for `userId` signs in with: the member's own, or none (the card asks for it). */
export async function memberClaudeToken(env: RuntimeEnv, orgId: string, userId: string | null): Promise<string | undefined> {
  const from = await credentialOrg(env, orgId, userId, "claude");
  if (!from) return undefined;
  return (await getSecret(env, from, CLAUDE_TOKEN)) ?? (userId && from !== orgId ? adoptTeamToken(env, orgId, from, userId) : undefined);
}

/** The team's old shared token, when this member is the one who saved it: moved to their own workspace, the team's copy deleted. */
async function adoptTeamToken(env: RuntimeEnv, teamId: string, own: string, userId: string) {
  const row = await env.DB.prepare("select updated_by from org_secrets where org_id = ? and name = ?").bind(teamId, CLAUDE_TOKEN).first<{ updated_by: string | null }>();
  if (row?.updated_by !== userId) return undefined;
  const value = await getSecret(env, teamId, CLAUDE_TOKEN);
  if (!value) return undefined;
  await setSecret(env, own, CLAUDE_TOKEN, value, userId);
  await deleteSecret(env, teamId, CLAUDE_TOKEN);
  return value;
}

const fields = (): InputField[] => [{ name: FIELD, label: "Claude Code token", kind: "secret", description: PREFIX + "oat01-…" }];

/** Asks the session's member for their own Claude Code token in its thread, once: nothing when a card is already waiting. */
export async function askForClaude(env: RuntimeEnv, s: Session) {
  const waiting = await env.DB.prepare("select id from runtime_input_requests where session_id = ? and custody = ? and status = 'pending' and expires_at > ? limit 1")
    .bind(s.id, CLAUDE_SIGN_IN_CUSTODY, Date.now())
    .first();
  if (waiting) return false;
  const { requestId, event } = await requestPlatformInput(env, s, CLAUDE_SIGN_IN_CUSTODY, {
    title: "Connect Claude Code",
    description: "Run claude setup-token in a terminal and paste the token here. Workers sign in with your own Claude subscription now, not the team's.",
    fields: fields(),
  });
  return sessionCard(env, s.id, [event], "claude-sign-in|" + requestId);
}

/**
 * The card's answer: the member's own token, saved where their sessions read it, then the waiting session configured again. A worker
 * with no member (a team automation's scheduled or webhook run) signs in as the owner or admin who answers, and so do that
 * automation's next runs (automationRunner).
 */
export async function claudeTokenAnswered(env: RuntimeEnv, s: Session, values: Map<string, string>, by: string) {
  const member = sessionMember(s) ?? (can(await workspaceRole(env, s.org_id, by), { server: ["manage"] }) ? by : null);
  if (!member || by !== member)
    throw new InputError(
      "forbidden",
      sessionMember(s) ? "Only the member this worker runs for can connect their Claude Code." : "An owner or admin of this team connects their Claude Code for its automations.",
    );
  const token = values.get(FIELD)?.trim();
  if (!token) throw new InputError("invalid", "Paste the token claude setup-token printed.");
  if (!token.startsWith(PREFIX)) throw new InputError("invalid", `That doesn't look like a Claude Code token (it starts with ${PREFIX}).`);
  const to = await credentialOrg(env, s.org_id, member, "claude");
  if (!to) throw new InputError("forbidden", "Connect Claude Code from your own workspace.");
  await setSecret(env, to, CLAUDE_TOKEN, token, by);
  await configureAgain(env, s);
}

/**
 * Whose Claude an automation's run signs in with when nobody started it (a schedule or a webhook): the owner or admin who last answered
 * one of that automation's Connect Claude Code cards, this run's included. Null for any other session, or before anyone has.
 */
export async function automationRunner(env: RuntimeEnv, sessionId: string): Promise<string | null> {
  const r = await env.DB.prepare(
    `select i.decided_by as user from automation_runs mine
       join automation_runs r on r.automation_id = mine.automation_id
       join runtime_input_requests i on i.session_id = r.dork_id
     where mine.dork_id = ? and i.custody = ? and i.status = 'provided' and i.decided_by is not null
     order by i.decided_at desc limit 1`,
  )
    .bind(sessionId, CLAUDE_SIGN_IN_CUSTODY)
    .first<{ user: string }>();
  return r?.user ?? null;
}

/** Wakes a session that slept while the card waited (its connect fetches configure), or asks an awake bridge to fetch it now. */
async function configureAgain(env: RuntimeEnv, s: Session) {
  const log = (e: unknown) => console.error("claude sign-in: could not configure the session", e instanceof Error ? e.message.slice(0, 200) : e);
  await dispatch(env, s.id, { t: "wake" }).catch(log);
  const cid = `cfg-${crypto.randomUUID().replaceAll("-", "")}`;
  await realtimeFromEnv(env)
    ?.sendCommand(s.org_id, s.id, { cid, body: JSON.stringify({ t: "fetch_configure", id: cid }), by: "system" })
    .catch(log);
}
