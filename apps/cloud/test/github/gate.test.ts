// The installation gate's budget logic (src/github/gateCore.ts) against a scripted GitHub: conditional reads with a held token, the
// reserve background reads leave, and silence once the budget is used up.
import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { GateCore, type GateStore, type RateState } from "../../src/github/gateCore.ts";

function memoryStore(): GateStore {
  const cache = new Map<string, { etag: string; body: string; at: number }>();
  let rate: RateState | null = null;
  return {
    cached: (p) => cache.get(p) ?? null,
    save: (p, etag, body, at) => void cache.set(p, { etag, body, at }),
    touch: (p, at) => void (cache.get(p) && (cache.get(p)!.at = at)),
    rate: () => rate,
    setRate: (r) => void (rate = r),
    prune: () => {},
  };
}

type Call = { path: string; token: string; ifNoneMatch?: string };

/** GitHub as a script: ETags are per token (as GitHub's are), the budget counts 200s, not 304s. */
function fakeGithub(opts: { limit?: number; remaining?: number; resetAt?: number } = {}) {
  const calls: Call[] = [];
  const state = { remaining: opts.remaining ?? 5000, body: { n: 1 } };
  const limit = opts.limit ?? 5000;
  const reset = Math.floor((opts.resetAt ?? 2_000_000_000_000) / 1000);
  const fetchFn = (async (url: string, init: RequestInit) => {
    const h = init.headers as Record<string, string>;
    const token = h.authorization.replace("Bearer ", "");
    const call: Call = { path: url.replace("https://gh.test", ""), token, ...(h["if-none-match"] ? { ifNoneMatch: h["if-none-match"] } : {}) };
    calls.push(call);
    const etag = `"${token}:${JSON.stringify(state.body)}"`;
    const rl = (left: number) => ({ "x-ratelimit-limit": String(limit), "x-ratelimit-remaining": String(left), "x-ratelimit-reset": String(reset), "x-ratelimit-resource": "core" });
    if (state.remaining <= 0) return new Response(JSON.stringify({ message: "API rate limit exceeded for installation ID 1." }), { status: 403, headers: rl(0) });
    if (call.ifNoneMatch === etag) return new Response(null, { status: 304, headers: { etag, ...rl(state.remaining) } });
    state.remaining--;
    return new Response(JSON.stringify(state.body), { status: 200, headers: { etag, ...rl(state.remaining) } });
  }) as unknown as typeof fetch;
  return { calls, state, fetchFn };
}

const minter = (now: () => number) => {
  let n = 0;
  const mint = async () => ({ token: `t${++n}`, expiresAt: now() + 3_600_000 });
  return { mint, minted: () => n };
};

test("a held token makes repeat reads conditional: an unchanged path is a free 304, a changed one a 200", async () => {
  let now = 1_000_000;
  const gh = fakeGithub();
  const m = minter(() => now);
  const gate = new GateCore(memoryStore(), m.mint, "https://gh.test", gh.fetchFn, () => now);
  assert.deepEqual((await gate.read("acme/app", "/repos/acme/app/pulls/1", "poll")).json, { n: 1 });
  assert.deepEqual((await gate.read("acme/app", "/repos/acme/app/pulls/1", "poll")).json, { n: 1 });
  assert.equal(gh.calls[1].ifNoneMatch, `"t1:{"n":1}"`, "the second read is conditional, with the same token");
  assert.equal(gh.state.remaining, 4999, "the 304 cost nothing");
  gh.state.body = { n: 2 };
  assert.deepEqual((await gate.read("acme/app", "/repos/acme/app/pulls/1", "poll")).json, { n: 2 });
  assert.equal(m.minted(), 1, "one token for all of it");
  now += 3_600_000 - 4 * 60_000; // four minutes before the token expires
  await gate.read("acme/app", "/repos/acme/app/pulls/1", "poll");
  assert.equal(m.minted(), 2, "a token close to expiry is replaced");
});

test("background reads leave a reserve; the owner's reads still go", async () => {
  const now = 1_000_000;
  const gh = fakeGithub({ remaining: 1400 }); // 28% of 5000 left
  const gate = new GateCore(memoryStore(), minter(() => now).mint, "https://gh.test", gh.fetchFn, () => now);
  await gate.read("acme/app", "/repos/acme/app/pulls/1", "user"); // learns where the budget stands
  const held = await gate.read("acme/app", "/repos/acme/app/pulls/2", "poll");
  assert.equal(held.deferred, true, "the cron waits below 30%");
  assert.equal((await gate.read("acme/app", "/repos/acme/app/pulls/2", "event")).status, 200, "webhook catch-up still reads above 10%");
  assert.equal(gh.calls.length, 2);
});

test("once GitHub says the budget is used up, nothing is sent until it resets; cached paths answer stale", async () => {
  let now = 1_000_000;
  const resetAt = now + 20 * 60_000;
  const gh = fakeGithub({ remaining: 1, resetAt });
  const gate = new GateCore(memoryStore(), minter(() => now).mint, "https://gh.test", gh.fetchFn, () => now);
  assert.equal((await gate.read("acme/app", "/repos/acme/app/pulls/1", "user")).status, 200); // the last unit
  gh.state.body = { n: 2 };
  const refused = await gate.read("acme/app", "/repos/acme/app/pulls/1", "user"); // GitHub: 403, remaining 0
  assert.deepEqual(refused, { status: 200, json: { n: 1 }, stale: true, limitedUntil: resetAt });
  const sent = gh.calls.length;
  const again = await gate.read("acme/app", "/repos/acme/app/pulls/1", "user");
  assert.equal(again.stale, true);
  const unknown = await gate.read("acme/app", "/repos/acme/app/pulls/9", "user");
  assert.deepEqual(unknown, { status: 429, json: null, limitedUntil: resetAt });
  assert.equal(gh.calls.length, sent, "no request while the budget is used up");
  now = resetAt + 1;
  gh.state.remaining = 5000;
  assert.deepEqual((await gate.read("acme/app", "/repos/acme/app/pulls/1", "user")).json, { n: 2 }, "reads again after the reset");
});
