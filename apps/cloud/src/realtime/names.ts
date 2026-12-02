// Stream and token names. Tenancy lives in the names: every stream of an org is under `orgs/<org>/` and every token the Worker
// issues for it is under `rt/<org>/`, so one prefix lists (and deletes or revokes) all of an org's or a session's s2 resources.
// Ids are restricted to [A-Za-z0-9_-] so no id can contain the "/" delimiter: `orgs/abc/` can never match a stream of org
// `abcd` or `abc/x`, and a token scoped to one session's prefix can never reach another session or org.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export class NameError extends Error {}

export function assertId(value: string, what: string) {
  if (!ID.test(value)) throw new NameError(`${what} must be 1-64 characters of A-Z a-z 0-9 _ -`);
}

export type SessionStreams = {
  /** `orgs/<org>/sessions/<session>/`: the bridge's token is scoped to this prefix. */
  prefix: string;
  /** The transcript: written only by the session's bridge (fenced), read by members' clients. */
  events: string;
  /** Input for the bridge: written only by the Worker, tailed by the bridge. */
  commands: string;
};

export function sessionStreams(orgId: string, sessionId: string): SessionStreams {
  assertId(orgId, "orgId");
  assertId(sessionId, "sessionId");
  const prefix = `orgs/${orgId}/sessions/${sessionId}/`;
  return { prefix, events: `${prefix}events`, commands: `${prefix}commands` };
}

export type OrgLiveStreams = {
  /** `orgs/<org>/live/`: one read-only token covers both streams. */
  prefix: string;
  /** Invalidations the Worker appends after D1 changes ({t: "dork", dorkId}, as /api/live today). */
  feed: string;
  /** Who is looking at what: the Worker appends a member's heartbeat after checking the session. */
  presence: string;
};

/** The org-wide live streams. "live/" can never collide with "sessions/<id>/". */
export function orgLiveStreams(orgId: string): OrgLiveStreams {
  assertId(orgId, "orgId");
  const prefix = `orgs/${orgId}/live/`;
  return { prefix, feed: `${prefix}feed`, presence: `${prefix}presence` };
}

export function orgStreamPrefix(orgId: string) {
  assertId(orgId, "orgId");
  return `orgs/${orgId}/`;
}

/** Prefix of every token id issued for an org (or one of its sessions): revocation lists by it. */
export function tokenPrefix(orgId: string, sessionId?: string) {
  assertId(orgId, "orgId");
  if (sessionId === undefined) return `rt/${orgId}/`;
  assertId(sessionId, "sessionId");
  return `rt/${orgId}/${sessionId}/`;
}

/** Prefix of an org's live-stream tokens. "~" is not a valid session id character, so no session's prefix covers it. */
export const liveTokenPrefix = (orgId: string) => `${tokenPrefix(orgId)}~live/`;

/**
 * s2 token ids are unique per account and at most 96 bytes. `kind`: r = a member's read token, b = a bridge token,
 * l = a member's org live token (sessionId null).
 */
export function tokenId(orgId: string, sessionId: string | null, kind: "r" | "b" | "l") {
  const rand = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, "0")).join("");
  const prefix = sessionId === null ? liveTokenPrefix(orgId) : tokenPrefix(orgId, sessionId);
  const id = `${prefix}${kind}.${Date.now().toString(36)}.${rand}`;
  if (id.length > 96) throw new NameError("orgId and sessionId are too long together for an s2 token id (96 bytes)");
  return id;
}
