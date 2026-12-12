/** The error body the Dorks UI API uses (`AppError`), so the phone's client reads relay errors the same way. */
export const fail = (status: number, code: string, message: string) => Response.json({ error: { code, message } }, { status });

// 32 symbols, no 0/O/1/I. 256 is a multiple of 32, so masking a random byte is unbiased.
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** An 8-character pair code, stored without the dash. */
export const newPairCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => CODE_ALPHABET[b & 31]).join("");

/** `ABCD2345` → `ABCD-2345`. */
export const displayCode = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`;

/** Accepts the code typed in any case, with or without the dash or spaces. */
export const normalizeCode = (input: string) => input.toUpperCase().replace(/[\s-]/g, "");

/** 32 random bytes, base64url. Only its SHA-256 is stored. */
export const newToken = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

export async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export const bearer = (req: Request) => req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;

/** Counts a hit in the current window (a minute unless `windowMs` says otherwise; one length a key); false once `limit` is passed. */
export async function rateLimit(db: D1Database, key: string, limit: number, windowMs = 60_000) {
  const window = Math.floor(Date.now() / windowMs);
  const row = await db
    .prepare(
      `insert into rate_limits (key, window_start, count) values (?1, ?2, 1)
       on conflict (key) do update set
         count = case when window_start = ?2 then count + 1 else 1 end,
         window_start = ?2
       returning count`,
    )
    .bind(key, window)
    .first<{ count: number }>();
  return (row?.count ?? 0) <= limit;
}

/**
 * How long an isolate trusts a session it resolved and a member role it read (src/session.ts, orgRole in src/teams.ts) before it
 * asks D1 again. Sign-out, a revoked session or a team change made elsewhere takes effect here within this (Better Auth's own
 * cookie cache, which bearer requests cannot use, defaults to 5 minutes).
 */
export const AUTH_CACHE_MS = 30_000;

/**
 * A per-isolate cache whose entries live `ttlMs`, for reads every request repeats (the session behind a token, a member's role).
 * Each Worker isolate has its own: `clear` and `delete` reach only this one, so a change made elsewhere shows here within `ttlMs`.
 */
export function ttlCache<V>(ttlMs: number, max = 10_000) {
  const m = new Map<string, { at: number; value: V }>();
  return {
    get(key: string): V | undefined {
      const hit = m.get(key);
      if (!hit) return undefined;
      if (Date.now() - hit.at < ttlMs) return hit.value;
      m.delete(key);
      return undefined;
    },
    set(key: string, value: V) {
      if (m.size >= max) m.clear();
      m.set(key, { at: Date.now(), value });
    },
    delete: (key: string) => void m.delete(key),
    clear: () => m.clear(),
  };
}

/**
 * Members' roles (orgRole in src/teams.ts), by `org|user`: every org route checks one before anything else, and on D1 each check is
 * a round trip. Only a role is kept, never "not a member", so someone who just joined is let in at once. Here, not in src/teams.ts,
 * so src/session.ts can clear it without importing teams (src/personal-org.ts explains that cycle).
 */
export const roleCache = ttlCache<string>(AUTH_CACHE_MS);
