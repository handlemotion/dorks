// How the rest of the Worker starts and reads sessions (automations, the session API): one interface over src/runtime. A refusal
// the org can act on (no Claude token, no Boat key, the wrong plan, a build) is a SessionRefused with a message for a person; an
// automation records its run as failed with it, a route answers 412.
import type { SetupNeed } from "@dorks/shared";
import type { SessionRuntime } from "@dorks/shared/modelProviders";
import type { RuntimeEnv } from "./env";
import { startSession, type StartInput } from "./lifecycle";
import { getSecret } from "./secrets";
import { credentialOrg } from "./agentAccounts";
import { boatConnected } from "./boatAuth";
import { devinCredentials } from "./devin";
import { antigravityReady } from "./antigravity";
import { codexReady } from "./codex";
import { defaultBuildId, getBuild } from "./builds";
import { currentBase } from "./buildRuns";
import { NO_BASE, teamBase } from "./baseSnapshot";
import { piBrainOn } from "./brainRef";
import { CONNECT_GITHUB, hasOwnGithub, memberLogin, personalOwner } from "../github/member";

/** `need`: the refusal waits on Boat or GitHub, which the owner connects from a card in the dork's thread (crew.ts). */
export class SessionRefused extends Error {
  constructor(
    message: string,
    readonly need?: SetupNeed,
  ) {
    super(message);
  }
}

export type SessionSummary = { title: string; state: string; archived: boolean; branch: string | null };

export interface SessionEngine {
  startSession(
    org: string,
    req: {
      mode: "code" | "chat" | "nerd";
      repo?: string;
      branch?: string;
      instructions: string;
      title: string;
      /** claude (default), antigravity or codex. */
      provider?: SessionRuntime;
      model?: string | null;
      effort?: string | null;
      /** A build (its image); omitted: the org's default build when it has an image; null: the base machine. */
      buildId?: string | null;
      /** A machine-setup session (docs/builds.md): may start on a build with no image yet, from the base. */
      setup?: boolean;
      by?: { id: string; name: string; email?: string };
      /** On the starter's Mac (src/runtime/macBox.ts), with their own CLI logins; default: the org's Boat. */
      local?: { macId: string } | null;
      /** The member whose own subscriptions the agent may use (src/runtime/agentAccounts.ts); absent (an automation): the team's. */
      accountUser?: string | null;
      /** The nerd that started it (src/runtime/crew.ts). */
      parentId?: string | null;
      /** The seed its face is drawn from (the New dork dialog's preview); omitted: its id. */
      faceSeed?: string | null;
      /** The nerd that wrote its first message (src/runtime/crew.ts). */
      from?: { id: string; title: string };
    },
  ): Promise<{ id: string }>;
  /** The org's sessions among `ids` (others, and deleted ones, are absent). */
  sessions(org: string, ids: string[]): Promise<Map<string, SessionSummary>>;
}

/**
 * The build a session starts from (handlemotion/dorks services/dorks.ts checkBuild), or null for the base machine: an explicit null is
 * the base, an omitted one the org's default build once it has an image. A working session needs the build's image; a setup session
 * may start before it (from the base). An image made under the other plan (another Boat account) is no image.
 */
async function resolveBuild(env: RuntimeEnv, orgId: string, input: string | null | undefined, setup: boolean): Promise<string | null> {
  if (setup && typeof input !== "string") throw new SessionRefused("A setup worker needs the build it sets up.");
  const buildId = typeof input === "string" ? input : input === null ? null : await defaultBuildId(env, orgId);
  if (!buildId) return null;
  const b = await getBuild(env, orgId, buildId);
  if (!b) {
    if (input === undefined) return null; // a default that went away: the base machine
    throw new SessionRefused("This build no longer exists.");
  }
  const base = await currentBase(env, orgId);
  const usable = !!b.image && (!b.imageProvider || !base || b.imageProvider === base.provider);
  if (!usable && !setup) {
    if (input === undefined) return null;
    throw new SessionRefused(b.image ? "This build's image was made under another plan: build it again." : "This build has not been built yet. Build it first, or start a setup worker on it.");
  }
  return buildId;
}

/** What the org must have before a session can start; checked up front so the refusal names it. */
async function preflight(env: RuntimeEnv, orgId: string, req: Pick<StartInput, "buildId" | "provider" | "local" | "accountUser">) {
  // A local session's agent signs in with the starter's own CLI login on their Mac, and needs no Boat.
  if (req.local) return;
  // The agent's sign-in, from the team's subscription or the starter's own (src/runtime/agentAccounts.ts): Claude's token,
  // Antigravity's Google sign-in (or a Gemini API key), Codex's ChatGPT sign-in, or Devin's login.
  const agent = req.provider ?? "claude";
  // A pi dork's brain runs in the Worker (src/runtime/brain.ts): no Boat, no snapshot, and no sign-in up front. Its model is the
  // member's own credential, which the dork asks for with a card in its thread when it has none (src/runtime/modelCredentials.ts).
  if (agent === "pi") {
    if (!piBrainOn(env, orgId)) throw new SessionRefused("pi dorks are not on for this team.");
    return;
  }
  const from = await credentialOrg(env, orgId, req.accountUser ?? null, agent);
  if (agent === "devin") {
    if (!from || !(await devinCredentials(env, from))) throw new SessionRefused("Connect Devin in Settings › Connections.");
  } else if (agent === "antigravity") {
    if (!from || !(await antigravityReady(env, from))) throw new SessionRefused("Connect Antigravity first: sign in with Google in Settings › Connections, or save a Gemini API key (GEMINI_API_KEY).");
  } else if (agent === "codex") {
    if (!from || !(await codexReady(env, from)))
      throw new SessionRefused(from === orgId ? "Connect Codex first: sign in with ChatGPT in Settings › Connections." : "Connect your own Codex in Settings › Connections, or use the team's.");
  } else if (!from || !(await getSecret(env, from, "CLAUDE_CODE_OAUTH_TOKEN")))
    throw new SessionRefused(from === orgId ? "The team has no Claude token (secret CLAUDE_CODE_OAUTH_TOKEN)." : "Connect your own Claude Code in Settings › Connections, or use the team's.");
  if (!(await boatConnected(env, orgId))) throw new SessionRefused("The team has not connected Boat: an owner or admin connects it in Settings.", "boat");
  // Dorks' published base snapshot once Boat is connected (src/runtime/baseSnapshot.ts): nothing to build or wait for.
  if (!(await teamBase(env, orgId))) throw new SessionRefused(NO_BASE, "boat");
}

export function runtimeEngine(env: RuntimeEnv): SessionEngine {
  return {
    async startSession(org, req) {
      if (req.repo) {
        const owner = await personalOwner(env, org);
        if (owner && !(await memberLogin(env, org, owner))) throw new SessionRefused("Authorize your GitHub account in Settings › Organization before starting a repository worker.", "github");
        // A team session run for a member commits and opens PRs as them, never as the App's bot (src/runtime/github.ts).
        if (!owner && req.accountUser && !(await hasOwnGithub(env, req.accountUser))) throw new SessionRefused(CONNECT_GITHUB, "github");
      }
      await preflight(env, org, req);
      const { setup, ...rest } = req;
      // A local session runs on the Mac itself: no build image.
      const buildId = req.local || req.provider === "pi" ? null : await resolveBuild(env, org, req.buildId, !!setup);
      try {
        return await startSession(env, org, { ...rest, buildId });
      } catch (e) {
        if (e instanceof RangeError) throw new SessionRefused(e.message);
        throw e;
      }
    },
    async sessions(org, ids) {
      const out = new Map<string, SessionSummary>();
      const unique = [...new Set(ids)];
      for (let i = 0; i < unique.length; i += 90) {
        const chunk = unique.slice(i, i + 90);
        const { results } = await env.DB.prepare(`select id, title, state, archived, branch from runtime_sessions where org_id = ? and deleting = 0 and id in (${chunk.map(() => "?").join(", ")})`)
          .bind(org, ...chunk)
          .all<{ id: string; title: string; state: string; archived: number; branch: string | null }>();
        for (const r of results) out.set(r.id, { title: r.title, state: r.state, archived: !!r.archived, branch: r.branch });
      }
      return out;
    },
  };
}
