// The model guide (docs/roster.md, packages/shared roster.ts) on the Worker: one text per member, read against what the member can run
// in this workspace now (their Claude Code, Codex and Antigravity connections, src/runtime/agentAccounts.ts), and turned into the
// provider, model and effort a session starts with when the dork does not settle them. A member with nothing stored gets the default
// guide written for their connections; a member with nothing connected gets no pick at all, and the caller keeps its own safe default
// (Claude on Opus).
import {
  defaultRoster,
  parseRoster,
  pickModel,
  rosterMarkdown,
  rosterView,
  RosterError,
  type Roster,
  type RosterConnections,
  type RosterPick,
  type RosterRole,
  type RosterRuntime,
  type RosterView,
} from "@dorks/shared/roster";
import type { SessionRuntime } from "@dorks/shared/modelProviders";
import { realtimeFromEnv } from "../realtime/index.ts";
import { credentialOrg, namesOf } from "./agentAccounts";
import { antigravityReady } from "./antigravity";
import { codexReady, hostedCodexOn } from "./codex";
import type { RuntimeEnv } from "./env";

export { RosterError };

/** What the member can run in this workspace now, by runtime: the same checks a session's start makes (engine.ts preflight). */
export async function rosterConnections(env: RuntimeEnv, orgId: string, userId: string | null): Promise<RosterConnections> {
  const [claudeOrg, codexOrg, agyOrg] = await Promise.all([
    credentialOrg(env, orgId, userId, "claude"),
    hostedCodexOn(env) ? credentialOrg(env, orgId, userId, "codex") : Promise.resolve(null),
    credentialOrg(env, orgId, userId, "antigravity"),
  ]);
  const [claude, codex, antigravity] = await Promise.all([
    claudeOrg ? namesOf(env, claudeOrg).then((n) => n.has("CLAUDE_CODE_OAUTH_TOKEN")) : false,
    codexOrg ? codexReady(env, codexOrg).catch(() => false) : false,
    agyOrg ? antigravityReady(env, agyOrg).catch(() => false) : false,
  ]);
  return { claude: !!claude, codex: !!codex, antigravity: !!antigravity };
}

/** The member's stored roster, or null when they never saved one. */
export async function storedRoster(env: RuntimeEnv, userId: string): Promise<Roster | null> {
  const row = await env.DB.prepare("select roster from member_rosters where user_id = ?").bind(userId).first<{ roster: string }>();
  if (!row) return null;
  try {
    return parseRoster(JSON.parse(row.roster));
  } catch {
    return null; // a row no longer readable: the default stands in until they save again
  }
}

/** The member's roster (stored, else the default from their connections) and their connections. */
export async function memberRoster(env: RuntimeEnv, orgId: string, userId: string) {
  const [stored, connected] = await Promise.all([storedRoster(env, userId), rosterConnections(env, orgId, userId)]);
  return { roster: stored ?? defaultRoster(connected), connected };
}

export async function memberRosterView(env: RuntimeEnv, orgId: string, userId: string): Promise<RosterView> {
  const { roster, connected } = await memberRoster(env, orgId, userId);
  return rosterView(roster, connected);
}

export async function saveRoster(env: RuntimeEnv, userId: string, raw: unknown): Promise<Roster> {
  const roster = parseRoster(raw);
  await env.DB.prepare("insert into member_rosters (user_id, roster, updated_at) values (?1, ?2, ?3) on conflict (user_id) do update set roster = ?2, updated_at = ?3")
    .bind(userId, JSON.stringify(roster), Date.now())
    .run();
  return roster;
}

/** Back to the default: the stored roster goes, and the one built from the member's connections stands in. */
export async function resetRoster(env: RuntimeEnv, userId: string) {
  await env.DB.prepare("delete from member_rosters where user_id = ?").bind(userId).run();
}

/** Asks every awake coordinator belonging to this member to fetch configure again so its model guide updates immediately. */
export async function reconfigureMemberCoordinators(env: RuntimeEnv, userId: string) {
  const rt = realtimeFromEnv(env);
  if (!rt) return 0;
  const { results } = await env.DB.prepare(
    "select id, org_id from runtime_sessions where coalesce(account_user_id, created_by) = ? and mode = 'nerd' and archived = 0 and deleting = 0 and state in ('creating', 'waking', 'working', 'idle')",
  )
    .bind(userId)
    .all<{ id: string; org_id: string }>();
  await Promise.all(
    results.map(({ id, org_id }) => {
      // A "cfg-" cid: the bridge's state route treats the ack of any other cid as a consumed user message (and clears `queued`).
      const cid = `cfg-${crypto.randomUUID().replaceAll("-", "")}`;
      return rt
        .sendCommand(org_id, id, { cid, body: JSON.stringify({ t: "fetch_configure", id: cid }), by: "system" })
        .catch((e) => console.error("reconfigure roster", id, e instanceof Error ? e.message : e));
    }),
  );
  return results.length;
}

/**
 * The pick for a task, or null: no member to read a roster for, or nothing the member can run here. When the guide's rules prefer a
 * provider that is not connected ("Claude writes all code" with only Codex), the best connected model takes it and `prefers` says so.
 */
export async function rosterPick(
  env: RuntimeEnv,
  orgId: string,
  userId: string | null | undefined,
  ask: { role?: RosterRole; model?: string; effort?: string; message?: string; strict?: boolean },
): Promise<RosterPick | null> {
  if (!userId) return null;
  const { roster, connected } = await memberRoster(env, orgId, userId);
  return pickModel(roster, connected, ask);
}

/** The guide a dork reads (configure's `roster`, the Pi brain's prompt): only the models the member can run now. */
export async function rosterGuide(env: RuntimeEnv, orgId: string, userId: string | null | undefined): Promise<string> {
  if (!userId) return "";
  const { roster, connected } = await memberRoster(env, orgId, userId);
  return rosterMarkdown(roster, connected);
}

/** What a session starts with for a pick: Antigravity names its effort in the model slug (`gemini-4-neon-high`), the others apart. */
export function startChoice(pick: RosterPick): { provider: SessionRuntime; model: string; effort: string | null; rosterRole: RosterRole; rosterPrefers: RosterRuntime | null } {
  const prefers = pick.prefers ?? null;
  return pick.runtime === "antigravity"
    ? { provider: "antigravity", model: pick.model + "-" + pick.effort, effort: null, rosterRole: pick.role, rosterPrefers: prefers }
    : { provider: pick.runtime, model: pick.model, effort: pick.effort, rosterRole: pick.role, rosterPrefers: prefers };
}
