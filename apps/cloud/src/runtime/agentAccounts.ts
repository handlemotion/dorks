// Whose subscription signs a cloud session's agent in. A personal workspace uses its own connections. A team has two kinds:
// - shared: Claude Code and Codex connected by an owner or admin, as the team's org secrets, for every member's sessions;
// - personal: each member's own, which are the connections saved in that member's personal workspace (every agent).
// For Claude Code and Codex each member picks which one their sessions use (member_agent_accounts, migration 0049). Antigravity's
// Google sign-in and Devin's login are one person's and are never shared: a team session uses its starter's (Antigravity falls back
// to the team's GEMINI_API_KEY). A session keeps the member it runs for in runtime_sessions.account_user_id (its starter, or the
// starter of the session that started it; null for an automation's, which uses the team's), and its bridge's configure reads the
// agent's credentials from the org credentialOrg names. A member who has left the team gets the team's again.
import { personalOwner } from "../github/member";
import { personalOrgId } from "../personal-org";
import { workspaceRole } from "../teams";
import { ANTIGRAVITY_TOKEN } from "./antigravity";
import { CODEX_AUTH } from "./codex";
import type { RuntimeEnv } from "./env";
import { getSecret, secretNames, SecretsUnavailable } from "./secrets";
import { DEVIN_CREDENTIALS } from "./devin";
import type { WorkerRuntime } from "@dorks/shared/modelProviders";

export type AgentSource = "shared" | "personal";
/** The agents a team can hold one subscription of for all its members. */
export const SHARED_AGENTS = ["claude", "codex"] as const;
export type SharedAgent = (typeof SHARED_AGENTS)[number];
/** A worker's agent. A dork's brain is not one: it thinks with its member's model credential (modelCredentials.ts), never these. */
export type Agent = WorkerRuntime;
/** The org secret that is each shared agent's sign-in. */
export const SIGN_IN_SECRET: Record<SharedAgent, string> = { claude: "CLAUDE_CODE_OAUTH_TOKEN", codex: CODEX_AUTH };

export const isSharedAgent = (a: unknown): a is SharedAgent => a === "claude" || a === "codex";

export const ownWorkspace = (env: RuntimeEnv, userId: string) => personalOrgId(env.DB, userId);

export const namesOf = async (env: RuntimeEnv, orgId: string | null) =>
  orgId ? new Set((await secretNames(env, orgId).catch((e) => (e instanceof SecretsUnavailable ? [] : Promise.reject(e)))).map((n) => n.name)) : new Set<string>();

/**
 * Which subscription a member's sessions in a team use for each shared agent: the stored pick, else the team's when it has one, else
 * their own when they have one, else the team's. `team` and `own` are the two orgs' secret names when the caller has them.
 */
export async function sourcesFor(env: RuntimeEnv, teamId: string, userId: string, have?: { team: Set<string>; own: Set<string> }): Promise<Record<SharedAgent, AgentSource>> {
  const { results } = await env.DB.prepare("select agent, source from member_agent_accounts where org_id = ? and user_id = ?").bind(teamId, userId).all<{ agent: string; source: string }>();
  const picked = new Map(results.map((r) => [r.agent, r.source as AgentSource]));
  const { team, own } = have ?? { team: await namesOf(env, teamId), own: await namesOf(env, await ownWorkspace(env, userId)) };
  const out = {} as Record<SharedAgent, AgentSource>;
  for (const a of SHARED_AGENTS) out[a] = picked.get(a) ?? (!team.has(SIGN_IN_SECRET[a]) && own.has(SIGN_IN_SECRET[a]) ? "personal" : "shared");
  return out;
}

export async function setSource(env: RuntimeEnv, teamId: string, userId: string, agent: SharedAgent, source: AgentSource) {
  await env.DB.prepare(
    "insert into member_agent_accounts (org_id, user_id, agent, source, updated_at) values (?1, ?2, ?3, ?4, ?5) on conflict (org_id, user_id, agent) do update set source = ?4, updated_at = ?5",
  )
    .bind(teamId, userId, agent, source, Date.now())
    .run();
}

/**
 * The org whose secrets sign `agent` in for a session of `orgId` run for `userId` (account_user_id), or null when there is none (Devin
 * with no member to run for, a member with no personal workspace).
 */
/** The sign-ins in the personal workspace of the member a session runs for (in a team), for scrubbing what leaves: [] otherwise. */
export async function ownSignInValues(env: RuntimeEnv, orgId: string, userId: string | null | undefined): Promise<string[]> {
  if (!userId || (await personalOwner(env, orgId))) return [];
  const own = await ownWorkspace(env, userId);
  if (!own) return [];
  const values = await Promise.all(OWN_SIGN_INS.map((n) => getSecret(env, own, n).catch(() => undefined)));
  return values.filter((v): v is string => !!v);
}
const OWN_SIGN_INS = ["CLAUDE_CODE_OAUTH_TOKEN", CODEX_AUTH, ANTIGRAVITY_TOKEN, DEVIN_CREDENTIALS];

export async function credentialOrg(env: RuntimeEnv, orgId: string, userId: string | null, agent: Agent): Promise<string | null> {
  if (await personalOwner(env, orgId)) return orgId;
  if (!userId || !(await workspaceRole(env, orgId, userId))) return agent === "devin" ? null : orgId;
  const own = await ownWorkspace(env, userId);
  if (agent === "devin") return own;
  if (agent === "antigravity") return own && (await namesOf(env, own)).has(ANTIGRAVITY_TOKEN) ? own : orgId;
  return (await sourcesFor(env, orgId, userId))[agent] === "personal" ? own : orgId;
}
