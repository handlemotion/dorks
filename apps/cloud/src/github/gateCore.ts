// The logic of an installation's GitHub gate (src/github/gate.ts), without workerd: the storage, the token minting and fetch are
// handed in, so it runs under node in tests.
//
// GitHub gives every App installation one hourly budget for REST reads (5,000 plus a little per repository), shared by everything
// that uses the installation's tokens: the agents' git and gh in their boxes, and the Worker's own reads (the PR panel, the minute
// cron's PR and ship reads, webhook catch-up). The Worker's share stays small three ways:
// - Conditional requests. A 304 costs nothing, but an ETag only matches for the token that received it, so the gate keeps one token
//   per repository (in memory only, never stored) until shortly before it expires, and keeps each path's last ETag and body.
// - A reserve. The gate knows where the budget stands from GitHub's rate-limit headers; background reads wait while it is low
//   (`poll`: the minute cron, below 30% left; `event`: webhook catch-up, below 10%), so the agents and the owner keep the rest.
// - No hammering. Once GitHub says the budget is used up (or asks to slow down), nothing is sent until it resets: a read answers
//   what the path said last time (`stale`), or `limitedUntil` when the gate has nothing for it.

export type Priority = "user" | "event" | "poll";

/** A GitHub answer as the gate passes it on. `status` 0: GitHub did not answer (`timeout` when it ran out of time). */
export type GateRead = {
  status: number;
  json: unknown;
  /** Read from the gate's cache because the budget is used up: what GitHub said last time. */
  stale?: true;
  /** When GitHub takes reads again (epoch ms), on a stale read or a refusal. */
  limitedUntil?: number;
  /** A background read not sent, to keep the budget's reserve. */
  deferred?: true;
  timeout?: true;
};

export type RateState = { limit: number; remaining: number; resetAt: number; blockedUntil?: number };

export interface GateStore {
  cached(path: string): { etag: string; body: string } | null;
  save(path: string, etag: string, body: string, now: number): void;
  /** The path's cached answer was used again (a 304). */
  touch(path: string, now: number): void;
  rate(): RateState | null;
  setRate(r: RateState): void;
  /** Forgets paths not read since `before`. */
  prune(before: number): void;
}

export type Mint = (repo: string) => Promise<{ token: string; expiresAt: number }>;

/** The share of the budget each priority leaves to others: below it, the read waits for the reset. */
export const RESERVE: Record<Priority, number> = { user: 0, event: 0.1, poll: 0.3 };
/** A token this close to expiry is replaced. */
const TOKEN_MARGIN_MS = 5 * 60_000;
/** Bodies over this are not kept (a Durable Object's SQLite row holds 2 MB). */
const MAX_BODY = 1_500_000;
const TIMEOUT_MS = 10_000;
/** GitHub's secondary limit without a retry-after: wait this long. */
const SECONDARY_WAIT_MS = 60_000;
const PRUNE_AFTER_MS = 2 * 86_400_000;

export class GateCore {
  private tokens = new Map<string, Promise<{ token: string; expiresAt: number }>>();
  private inflight = new Map<string, Promise<GateRead>>();
  private prunedAt = 0;

  constructor(
    private store: GateStore,
    private mint: Mint,
    private api: string,
    private fetchFn: typeof fetch = (...a) => fetch(...a),
    private now: () => number = () => Date.now(),
  ) {}

  /** GETs `path` (it starts with `/repos/<repo>/`) with a token for `repo`, within the budget `priority` may use. */
  async read(repo: string, path: string, priority: Priority): Promise<GateRead> {
    const now = this.now();
    const rate = this.store.rate();
    const blocked = blockedUntil(rate, now);
    if (blocked) {
      const hit = this.store.cached(path);
      return hit ? { status: 200, json: JSON.parse(hit.body), stale: true, limitedUntil: blocked } : { status: 429, json: null, limitedUntil: blocked };
    }
    if (rate && rate.resetAt > now && rate.remaining < rate.limit * RESERVE[priority]) return { status: 429, json: null, deferred: true, limitedUntil: rate.resetAt };
    // The same read already on its way (the panel and the cron at once, a webhook burst): one request.
    let pending = this.inflight.get(path);
    if (!pending) {
      pending = this.send(repo, path, true).finally(() => this.inflight.delete(path));
      this.inflight.set(path, pending);
    }
    return pending;
  }

  /** A token for `repo`: the one held while it has more than a few minutes left, else a new one (concurrent reads share a mint). */
  private async token(repo: string): Promise<string> {
    const key = repo.toLowerCase();
    const held = this.tokens.get(key);
    if (held) {
      const t = await held.catch(() => null);
      if (t && t.expiresAt - TOKEN_MARGIN_MS > this.now()) return t.token;
      if (this.tokens.get(key) === held) this.tokens.delete(key);
    }
    let minting = this.tokens.get(key);
    if (!minting) {
      const m = this.mint(repo);
      minting = m;
      this.tokens.set(key, m);
      m.catch(() => this.tokens.get(key) === m && this.tokens.delete(key));
      if (this.now() - this.prunedAt > 3_600_000) {
        this.prunedAt = this.now();
        this.store.prune(this.now() - PRUNE_AFTER_MS);
      }
    }
    return (await minting).token;
  }

  private async send(repo: string, path: string, retryAuth: boolean): Promise<GateRead> {
    let token: string;
    try {
      token = await this.token(repo);
    } catch (e) {
      // No installation for the repository any more, or GitHub would not mint: the caller's "not configured".
      return { status: 412, json: { message: e instanceof Error ? e.message : String(e) } };
    }
    const hit = this.store.cached(path);
    let res: Response;
    try {
      res = await this.fetchFn(this.api + path, {
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "dorks-cloud",
          ...(hit ? { "if-none-match": hit.etag } : {}),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      return { status: 0, json: null, ...(e instanceof Error && e.name === "TimeoutError" ? { timeout: true as const } : {}) };
    }
    const now = this.now();
    this.learn(res, now);
    if (res.status === 401 && retryAuth) {
      await res.body?.cancel();
      this.tokens.delete(repo.toLowerCase());
      return this.send(repo, path, false);
    }
    if (res.status === 304 && hit) {
      this.store.touch(path, now);
      return { status: 200, json: JSON.parse(hit.body) };
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (res.status === 403 || res.status === 429) {
      const refused = this.refused(res, json, hit, now);
      if (refused) return refused;
    }
    const etag = res.headers.get("etag");
    if (res.status === 200 && etag && text.length <= MAX_BODY) this.store.save(path, etag, text, now);
    return { status: res.status, json };
  }

  /**
   * A 403 or 429 for the budget used up (remaining 0) or GitHub's secondary limit (going too fast): nothing more is sent until it
   * lifts, and the path's cached answer, if any, stands in. Any other refusal is passed on (null).
   */
  private refused(res: Response, json: unknown, hit: { body: string } | null, now: number): GateRead | null {
    const retryAfter = Number(res.headers.get("retry-after"));
    const message = json && typeof json === "object" && typeof (json as { message?: unknown }).message === "string" ? (json as { message: string }).message : "";
    if (retryAfter > 0 || /secondary rate limit/i.test(message)) {
      const rate = this.store.rate() ?? { limit: 0, remaining: 1, resetAt: 0 };
      this.store.setRate({ ...rate, blockedUntil: now + (retryAfter > 0 ? retryAfter * 1000 : SECONDARY_WAIT_MS) });
    }
    const until = blockedUntil(this.store.rate(), now);
    if (!until) return null;
    return hit ? { status: 200, json: JSON.parse(hit.body), stale: true, limitedUntil: until } : { status: 429, json, limitedUntil: until };
  }

  /** Where the budget stands, from GitHub's headers on every answer (304s included). */
  private learn(res: Response, now: number) {
    const h = res.headers;
    const limit = Number(h.get("x-ratelimit-limit"));
    const remaining = Number(h.get("x-ratelimit-remaining"));
    const reset = Number(h.get("x-ratelimit-reset"));
    const resource = h.get("x-ratelimit-resource");
    if ((resource && resource !== "core") || !h.has("x-ratelimit-remaining") || !(limit > 0) || !(reset > 0)) return;
    const old = this.store.rate();
    this.store.setRate({ limit, remaining, resetAt: reset * 1000, ...(old?.blockedUntil && old.blockedUntil > now ? { blockedUntil: old.blockedUntil } : {}) });
  }
}

/** Until when the gate sends nothing: the budget is used up, or GitHub asked to slow down. */
export function blockedUntil(rate: RateState | null, now: number): number | undefined {
  if (!rate) return undefined;
  const until = Math.max(rate.blockedUntil ?? 0, rate.remaining <= 0 ? rate.resetAt : 0);
  return until > now ? until : undefined;
}
