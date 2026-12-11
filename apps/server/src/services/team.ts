import type { Context } from "hono";
import { planOf, type PlanId } from "@dorks/shared";
import type { App } from "../app";

// Who is asking (docs/cloud.md, "This server"). The local owner holds the owner token on loopback and may do anything here. Through
// the relay, a request proves who sent it with a short-lived JWT the cloud signed, in the `x-dorks-actor` header. The server checks
// the signature against the cloud's JWKS itself (lib/jwt.ts), so the relay is trusted with nothing; it then lets the request through
// only when it is this computer's owner's cloud asking to use it (`remoteLocalAllowed`).

export type Role = "owner" | "admin" | "member";
const ROLES: readonly Role[] = ["owner", "admin", "member"];

/** A person in the organization, as their token names them. */
export interface Member {
  id: string;
  name: string;
  email: string;
  org: string;
  role: Role;
  plan: PlanId;
}

export type Actor =
  /** The owner token on loopback: this computer's owner. */
  { kind: "local" } | { kind: "member"; member: Member };

export const LOCAL: Actor = { kind: "local" };

/** Who someone is, as the cloud names them. */
export type By = { id: string; name: string; email?: string };

/**
 * The local owner as the cloud knows them: who paired this server (`pairedBy` from `PATCH /v1/mac`), so teammates see their name
 * and their messages carry their user id. Undefined before the cloud said (then they show as "Owner").
 */
export function localOwner(app: App): By | undefined {
  const raw = app.db.get<{ cloud_owner: string | null }>("SELECT cloud_owner FROM settings WHERE id = 1")?.cloud_owner;
  if (!raw) return undefined;
  try {
    const o = JSON.parse(raw) as { id?: unknown; name?: unknown; email?: unknown };
    if (typeof o.id !== "string" || !o.id) return undefined;
    const email = typeof o.email === "string" ? o.email : "";
    return { id: o.id, name: (typeof o.name === "string" && o.name) || email || "Owner", ...(email ? { email } : {}) };
  } catch {
    return undefined;
  }
}

// ---- the actor of a request. The relay path runs the request against the UI app with the owner token and register who
// it is for here, keyed by the Request object itself: nothing a client sends can name an actor.
const actors = new WeakMap<Request, Actor>();

export function runAs(actor: Actor, req: Request): Request {
  actors.set(req, actor);
  return req;
}

export const actorOf = (c: Context): Actor => actors.get(c.req.raw) ?? LOCAL;

// ---- the server's organization

/** The dorks-cloud organization this computer is linked in (the account's personal one): what the cloud said when it paired or last connected. */
export function serverOrg(app: App): string | null {
  return app.db.get<{ cloud_org_id: string | null }>("SELECT cloud_org_id FROM settings WHERE id = 1")?.cloud_org_id ?? null;
}

// ---- identity tokens

export type ActorFailure = "invalid" | "wrong_org" | "no_org";

/** Verifies an identity token and reads the member it names. Fails with why (for the 403 message, never the token). */
export async function memberFromToken(app: App, token: string): Promise<{ ok: true; actor: Actor } | { ok: false; why: ActorFailure }> {
  const jwks = app.jwks();
  if (!jwks) return { ok: false, why: "invalid" };
  let c: Record<string, unknown>;
  try {
    c = await jwks.verify(token);
  } catch {
    return { ok: false, why: "invalid" };
  }
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  // Better Auth may name several roles, comma-separated: the strongest one counts.
  const named = str(c.role)
    .split(",")
    .map((r) => r.trim());
  const role = ROLES.find((r) => named.includes(r));
  // The cloud's older names (free, collab) read as the new ones (local, teams) until it has moved over.
  const plan = planOf(c.plan) ?? "local";
  if (!str(c.sub) || !str(c.org) || !role) return { ok: false, why: "invalid" };
  const org = serverOrg(app);
  if (!org) return { ok: false, why: "no_org" };
  if (str(c.org) !== org) return { ok: false, why: "wrong_org" };
  const member: Member = { id: str(c.sub), name: str(c.name).slice(0, 80), email: str(c.email).slice(0, 200), org: str(c.org), role, plan };
  return { ok: true, actor: { kind: "member", member } };
}

export const FAILURE_MESSAGE: Record<ActorFailure, string> = {
  invalid: "Your sign-in could not be checked. Sign in again.",
  wrong_org: "This server belongs to another team.",
  no_org: "This server is not part of a team yet.",
};

// ---- what the relay may reach. Paths are pathnames alone; encoded slashes and dots are refused outright.

const SNEAKY = /%2f|%2e|%5c|\/\/|\/\.\.?(\/|$)/i;

/**
 * The path a relayed request is routed by, or null when it may not run: the router decodes percent-escapes (`loc%61l` reaches
 * `/local`), so the rules match the decoded path. Encoded slashes and dots, `//`, dot segments and malformed escapes are refused.
 */
export function routedPath(path: string): string | null {
  if (SNEAKY.test(path)) return null;
  let decoded: string;
  try {
    decoded = decodeURI(path);
  } catch {
    return null;
  }
  return SNEAKY.test(decoded) ? null : decoded;
}

/** A cloud session asking to use this computer (services/local.ts, "cloud sessions"): reachable over the relay by its owner only. */
const REMOTE_LOCAL = /^\/api\/local-access\/remote(\/[^/]+)?$/;
/** A local session's box in the Mac app (services/macBoxes.ts), driven by dorks-cloud: create, resume, pause, delete. */
const MAC_BOX = /^\/api\/mac-boxes(\/[0-9a-f-]{36}(\/(resume|pause))?)?$/;

/** A connect flow (services/connect.ts): start one, read how it is going. */
const CONNECT = /^\/api\/connect(\/[0-9a-f-]{36})?$/;

/** Whether the actor is this computer's owner: the owner token here, or, through the relay, the account that paired it. */
export function ownsComputer(app: App, actor: Actor): boolean {
  if (actor.kind === "local") return true;
  if (actor.kind !== "member") return false;
  const owner = localOwner(app)?.id;
  return !!owner && actor.member.id === owner;
}

/** Whether a relayed request is a cloud session's request to use this computer, from the computer's owner. */
export function remoteLocalAllowed(app: App, actor: Actor, method: string, raw: string): boolean {
  const path = routedPath(raw);
  if (path === null || actor.kind !== "member") return false;
  const m = method.toUpperCase();
  if (MAC_BOX.test(path)) {
    const deep = path.split("/").length;
    const allowed = deep === 3 ? m === "POST" : deep === 4 ? m === "DELETE" : m === "POST";
    return allowed && ownsComputer(app, actor);
  }
  if (CONNECT.test(path)) return ownsComputer(app, actor) && (m === "POST" ? path === "/api/connect" : m === "GET" && path !== "/api/connect");
  if (!REMOTE_LOCAL.test(path)) return false;
  return (m === "POST" ? path === "/api/local-access/remote" : m === "GET" && path !== "/api/local-access/remote") && ownsComputer(app, actor);
}
