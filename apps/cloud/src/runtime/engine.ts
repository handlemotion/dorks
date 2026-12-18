// How the rest of the Worker starts and reads sessions (automations, the session API): one interface over src/runtime. A refusal
// the org can act on (no Claude token, no Boat key, the wrong plan, a build) is a SessionRefused with a message for a person; an
// automation records its run as failed with it, a route answers 412.
import type { SetupNeed } from "@dorks/shared";
import type { SessionRuntime } from "@dorks/shared/modelProviders";
import type { RuntimeEnv } from "./env";
import { startSession, type StartInput } from "./lifecycle";
import { getSecret } from "./secrets";
import { credentialOrg } from "./agentAccounts";
import { boatAuthStatus, boatConnected } from "./boatAuth";
import { checkCaps, macCredentials, RuntimeCapError } from "./runtimes";
import { NO_NAMESPACE } from "./macRuntime";
import { devinCredentials } from "./devin";
import { antigravityReady } from "./antigravity";
import { CODEX_OFF, codexReady, hostedCodexOn } from "./codex";
import { defaultBuildId, getBuild } from "./builds";
import { currentBase } from "./buildRuns";
import { NO_BASE, teamBase } from "./baseSnapshot";
import { piBrainOn } from "./brainRef";
import { isNerdContainerSession } from "./nerdContainerRef";
import { CONNECT_GITHUB, hasOwnGithub, memberLogin, personalOwner } from "../github/member";
import { rosterPick, startChoice } from "./roster";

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
      /** The kind of task the roster picked the model for (src/runtime/roster.ts). */
      rosterRole?: string | null;
      /** The runtime the guide prefers for that task when it is not connected, so the pick ran elsewhere (src/runtime/roster.ts). */
      rosterPrefers?: string | null;
      /** A build (its image); omitted: the org's default build when it has an image; null: the base machine. */
      buildId?: string | null;
      /** A machine-setup session (docs/builds.md): may start on a build with no image yet, from the base. */
      setup?: boolean;
      by?: { id: string; name: string; email?: string };
      /** On the starter's Mac (src/runtime/macBox.ts), with their own CLI logins; default: the org's Boat. */
      local?: { macId: string } | null;
      /** "mac": on a Namespace macOS VM (src/runtime/macRuntime.ts); default: a Linux sandbox on the org's Boat. */
      location?: "mac" | null;
      /** The member whose own subscriptions the agent may use (src/runtime/agentAccounts.ts); absent (an automation): the team's. */
      accountUser?: string | null;
      /** The nerd that started it (src/runtime/crew.ts). */
      parentId?: string | null;
      /** The seed its face is drawn from (the New dork dialog's preview); omitted: its id. */
      faceSeed?: string | null;
      /** The nerd that wrote its first message (src/runtime/crew.ts). */
      from?: { id: string; title: string };
      /** The owner's own words a nerd forwarded as this first message (dork_create `forward`): `instructions` wraps them for the agent. */
      forwarded?: { by: { id: string; title: string }; text: string; note?: string };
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
async function preflight(env: RuntimeEnv, orgId: string, req: Pick<StartInput, "mode" | "buildId" | "provider" | "local" | "accountUser" | "location"> & { by?: { id: string } | null }) {
  // A local session's agent signs in with the starter's own CLI login on their Mac, and needs no Boat.
  if (req.local) return;
  // The agent's sign-in, from the starter's own or the team's subscription (src/runtime/agentAccounts.ts): Antigravity's Google
  // sign-in (or a Gemini API key), Codex's ChatGPT sign-in (only while hosted Codex is on), or Devin's login. Not Claude's: it is
  // always the member's own, and a worker without one asks for it in its thread (src/runtime/claudeSignIn.ts).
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
    if (!hostedCodexOn(env)) throw new SessionRefused(CODEX_OFF);
    if (!from || !(await codexReady(env, from)))
      throw new SessionRefused(from === orgId ? "Connect Codex first: sign in with ChatGPT in Settings › Connections." : "Connect your own Codex in Settings › Connections, or use the team's.");
  }
  // A coordinator dork (`mode: "nerd"`) runs on Cloudflare Containers (src/runtime/nerdContainer.ts): no Boat, no base snapshot.
  if (isNerdContainerSession({ mode: req.mode, provider: agent, local: req.local, location: req.location })) return;
  // A Mac worker needs the workspace's Namespace account (or Dorks' hosted Macs) and room under its member's caps, not Boat.
  if (req.location === "mac") {
    if (!(await macCredentials(env, orgId))) throw new SessionRefused(NO_NAMESPACE);
    try {
      await checkCaps(env, "mac", req.accountUser ?? req.by?.id ?? null, "");
    } catch (e) {
      if (e instanceof RuntimeCapError) throw new SessionRefused(e.message);
      throw e;
    }
    return;
  }
  if (!(await boatConnected(env, orgId))) {
    const revoked = (await boatAuthStatus(env, orgId)).revoked;
    throw new SessionRefused(revoked ? (await import("./boatNotice")).revokedText(revoked.reason, revoked.at) : "The team has not connected Boat: an owner or admin connects it in Settings.", "boat");
  }
  // Dorks' published base snapshot once Boat is connected (src/runtime/baseSnapshot.ts): nothing to build or wait for.
  if (!(await teamBase(env, orgId))) throw new SessionRefused(NO_BASE, "boat");
}

type StartReq = Parameters<SessionEngine["startSession"]>[1];

/**
 * A session that names neither its agent nor its model runs on its member's model roster (src/runtime/roster.ts, docs/roster.md): a
 * dork on the roster's orchestrator pick, a worker on the pick for its kind of task (read from its first message). A local session uses
 * the Mac's own logins, so it keeps the default; with no member, or nothing in their roster they can run, Claude on Opus stays the default.
 */
async function withRosterPick(env: RuntimeEnv, org: string, req: StartReq): Promise<StartReq> {
  if (req.provider || req.model || req.local) return req;
  const member = req.accountUser ?? req.by?.id ?? null;
  const pick = await rosterPick(env, org, member, req.mode === "nerd" ? { role: "orchestrator" } : { message: req.instructions }).catch((e: unknown) => {
    console.error("roster pick failed, starting on the default:", e instanceof Error ? e.message : e);
    return null;
  });
  return pick ? { ...req, ...startChoice(pick) } : req;
}

export function runtimeEngine(env: RuntimeEnv): SessionEngine {
  return {
    async startSession(org, input) {
      const req = await withRosterPick(env, org, input);
      if (req.repo) {
        const owner = await personalOwner(env, org);
        if (owner && !(await memberLogin(env, org, owner))) throw new SessionRefused("Authorize your GitHub account in Settings › Organization before starting a repository worker.", "github");
        // A team session run for a member commits and opens PRs as them, never as the App's bot (src/runtime/github.ts).
        if (!owner && req.accountUser && !(await hasOwnGithub(env, req.accountUser))) throw new SessionRefused(CONNECT_GITHUB, "github");
      }
      await preflight(env, org, req);
      const { setup, ...rest } = req;
      // A local session runs on the Mac itself, a Mac worker on a macOS VM, a coordinator on a Cloudflare Container: no Boat build image.
      const buildId = req.local || req.location === "mac" || req.provider === "pi" || req.mode === "nerd" ? null : await resolveBuild(env, org, req.buildId, !!setup);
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
