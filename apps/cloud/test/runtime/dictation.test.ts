// Dictation (src/runtime/dictation.ts, docs/dictation.md). On a member's own key: the key is sealed per member and never comes back,
// a grant is Google's one-use token locked to transcription, and Google's refusals become lines the composer can show. On the plan:
// a Teams workspace's members dictate on Dorks' key, a member's own key still wins, a recording has a length and a member's day a
// number of them, and each recording leaves one log line. Nothing is counted or stored. Runs on an in-memory SQLite D1 built from
// the real migrations; Google's HTTP is a fake.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "vite-plus/test";
import { PLAN_CONFIG } from "../../src/entitlements.ts";
import { d1, OTHER_TABLES } from "./dictation-d1.ts";
import { DictationError, dictationGrant, dictationKey, dictationRecorded, dictationSettings, forgetDictationKey, saveDictationKey } from "../../src/runtime/dictation.ts";

const sql = (name: string) => readFileSync(decodeURIComponent(new URL("../../migrations/" + name, import.meta.url).pathname), "utf8");
const migration = sql("0075_dictation.sql");
const KEY = "test-google-key-0123456789";
/** Dorks' own key (the Worker secret DICTATION_GOOGLE_API_KEY). */
const DORKS_KEY = "dorks-google-key-9876543210";
const LIMITS = PLAN_CONFIG.teams.dictation;
const NOW = Date.UTC(2026, 11, 12, 12);
let db: DatabaseSync;
let env: never;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(migration + OTHER_TABLES);
  env = envOf(db);
});

const envOf = (db: DatabaseSync, more: Record<string, string> = {}) => ({ DB: d1(db), ORG_SECRETS_KEK: randomBytes(32).toString("base64"), ...more }) as never;
/** The same database on a server that has Dorks' own key. */
const withDorksKey = () => ({ ...(env as object), DICTATION_GOOGLE_API_KEY: DORKS_KEY }) as never;
/** Puts the workspace on Dorks Teams (a Stripe subscription, as @better-auth/stripe keeps it). */
const subscribe = (org: string, status = "active") => db.prepare(`insert into "subscription" (id, plan, "referenceId", status) values (?, 'teams', ?, ?)`).run("sub_" + org, org, status);
const token = () => Response.json({ name: "auth_tokens/abc123" });
const rows = (sql: string) =>
  db
    .prepare(sql)
    .all()
    .map((r) => ({ ...r }));

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
/** Google's API as a fake: records each request and answers with `answer`. */
const fakeGoogle = (answer: (call: Call) => Response) => {
  const calls: Call[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = {
      url: url instanceof Request ? url.url : url.toString(),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return answer(call);
  }) as typeof fetch;
  return { f, calls };
};
const ok = () => Response.json({ models: [] });
const refuses = async (run: Promise<unknown>, code: string) => {
  const e = await run.then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof DictationError, "throws a DictationError");
  assert.equal(e.code, code);
  return e;
};

test("a member's key is sealed at rest, read back only by the Worker, and Settings sees only that one is saved", async () => {
  assert.deepEqual(await dictationSettings(env, "org", "alice"), { provider: "google", connected: false, via: "none" });
  const google = fakeGoogle(ok);
  await saveDictationKey(env, "alice", "google", KEY, google.f);
  assert.equal(google.calls[0]!.headers["x-goog-api-key"], KEY, "the key is checked with Google before it is kept");
  const row = db.prepare("select value_enc from user_dictation_credentials where user_id = 'alice'").get() as { value_enc: string };
  assert.ok(!row.value_enc.includes(KEY), "not stored in the clear");
  assert.deepEqual(await dictationSettings(env, "org", "alice"), { provider: "google", connected: true, via: "key" });
  assert.deepEqual(await dictationKey(env, "alice"), { provider: "google", key: KEY });
  assert.equal(await dictationKey(env, "bob"), null, "another member has none");
  // A row copied to another member does not decrypt: the member is part of what the key was sealed under.
  db.prepare("insert into user_dictation_credentials (user_id, provider, value_enc, created_at, updated_at) values ('bob', 'google', ?, 1, 1)").run(row.value_enc);
  await assert.rejects(dictationKey(env, "bob"));
  await forgetDictationKey(env, "alice");
  assert.deepEqual(await dictationSettings(env, "org", "alice"), { provider: "google", connected: false, via: "none" });
});

test("a key Google refuses, or that is not one token, is not kept", async () => {
  await refuses(
    saveDictationKey(env, "alice", "google", KEY, fakeGoogle(() => Response.json({ error: { status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }, { status: 400 })).f),
    "key_refused",
  );
  await refuses(saveDictationKey(env, "alice", "google", KEY, fakeGoogle(() => new Response("", { status: 403 })).f), "key_refused");
  const none = fakeGoogle(ok);
  await refuses(saveDictationKey(env, "alice", "google", "two words", none.f), "key_refused");
  assert.equal(none.calls.length, 0, "a malformed key is never sent anywhere");
  assert.equal(await dictationKey(env, "alice"), null);
  // Google being down is not held against the key.
  await saveDictationKey(env, "alice", "google", KEY, (async () => Promise.reject(new Error("offline"))) as never);
  assert.equal((await dictationKey(env, "alice"))?.key, KEY);
});

test("a grant is Google's one-use token for Gemini Transcribe Live 1, locked to transcription, and never the key", async () => {
  await saveDictationKey(env, "alice", "google", KEY, fakeGoogle(ok).f);
  const google = fakeGoogle(() => Response.json({ name: "auth_tokens/abc123" }));
  const before = Date.now();
  const grant = await dictationGrant(env, "org", "alice", ["es-MX", "en-US", "xx-nope", 7], google.f);
  const [call] = google.calls;
  assert.equal(call!.url, "https://generativelanguage.googleapis.com/v1beta/auth_tokens");
  assert.equal(call!.method, "POST");
  assert.equal(call!.headers["x-goog-api-key"], KEY);
  const body = call!.body as { uses: number; expireTime: string; newSessionExpireTime: string; bidiGenerateContentSetup: unknown };
  assert.equal(body.uses, 1);
  assert.deepEqual(body.bidiGenerateContentSetup, {
    model: "models/gemini-transcribe-live-1",
    generationConfig: { responseModalities: ["TEXT"] },
    inputAudioTranscription: { languageCodes: ["es-419", "en-US"] },
  });
  // A minute to start, and the model's ten minutes (and one to spare) to run.
  assert.ok(Date.parse(body.newSessionExpireTime) - before >= 60_000 && Date.parse(body.newSessionExpireTime) - before < 65_000);
  assert.ok(Date.parse(body.expireTime) - before >= 11 * 60_000 && Date.parse(body.expireTime) - before < 11 * 60_000 + 5_000);
  assert.deepEqual(
    { ...grant, startBy: 0, expiresAt: 0 },
    { provider: "google", model: "gemini-transcribe-live-1", token: "auth_tokens/abc123", apiVersion: "v1beta", startBy: 0, expiresAt: 0, languages: ["es-419", "en-US"], via: "key" },
  );
  assert.equal(grant.startBy, Date.parse(body.newSessionExpireTime));
  assert.equal(grant.expiresAt, Date.parse(body.expireTime));
  assert.ok(!JSON.stringify(grant).includes(KEY), "the grant never carries the key");
});

test("with no listed language the token carries no hints, so the model detects the language", async () => {
  await saveDictationKey(env, "alice", "google", KEY, fakeGoogle(ok).f);
  const google = fakeGoogle(() => Response.json({ name: "auth_tokens/abc" }));
  const grant = await dictationGrant(env, "org", "alice", ["tlh"], google.f);
  assert.deepEqual((google.calls[0]!.body as { bidiGenerateContentSetup: { inputAudioTranscription: unknown } }).bidiGenerateContentSetup.inputAudioTranscription, {});
  assert.deepEqual(grant.languages, []);
});

test("no key, a key Google has revoked, a rate limit and an outage each say what happened, without the key", async () => {
  await refuses(dictationGrant(env, "org", "alice", [], fakeGoogle(ok).f), "no_key");
  await saveDictationKey(env, "alice", "google", KEY, fakeGoogle(ok).f);
  const revoked = await refuses(
    dictationGrant(env, "org", "alice", [], fakeGoogle(() => Response.json({ error: { message: "API key not valid. Please pass a valid API key." } }, { status: 400 })).f),
    "key_refused",
  );
  const limited = await refuses(dictationGrant(env, "org", "alice", [], fakeGoogle(() => new Response("", { status: 429 })).f), "limit");
  const down = await refuses(dictationGrant(env, "org", "alice", [], fakeGoogle(() => new Response("upstream", { status: 503 })).f), "provider");
  const offline = await refuses(dictationGrant(env, "org", "alice", [], (async () => Promise.reject(new Error("offline " + KEY))) as never), "provider");
  const empty = await refuses(dictationGrant(env, "org", "alice", [], fakeGoogle(() => Response.json({})).f), "provider");
  for (const e of [revoked, limited, down, offline, empty]) assert.ok(!e.message.includes(KEY));
});

// ---------------------------------------------------------------- the plan's dictation

/** What the Worker logged while `run` ran. */
const logged = async (run: () => Promise<unknown>) => {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    await run();
  } finally {
    console.log = log;
  }
  return lines;
};

test("Teams includes dictation on Dorks' key; Free does not, and neither does a server without the key", async () => {
  const dorks = withDorksKey();
  subscribe("team");
  // Free: nothing changes, the member needs their own key.
  assert.deepEqual(await dictationSettings(dorks, "solo", "alice"), { provider: "google", connected: false, via: "none" });
  await refuses(dictationGrant(dorks, "solo", "alice", [], fakeGoogle(token).f, NOW), "no_key");
  // Teams, but this server has no key of its own yet: the same.
  assert.deepEqual(await dictationSettings(env, "team", "alice"), { provider: "google", connected: false, via: "none" });
  await refuses(dictationGrant(env, "team", "alice", [], fakeGoogle(token).f, NOW), "no_key");
  // Teams with the key: no key to paste.
  assert.deepEqual(await dictationSettings(dorks, "team", "alice"), { provider: "google", connected: false, via: "plan" });
  const google = fakeGoogle(token);
  const grant = await dictationGrant(dorks, "team", "alice", ["en-US"], google.f, NOW);
  assert.equal(google.calls[0]!.headers["x-goog-api-key"], DORKS_KEY, "the token is made on Dorks' key");
  assert.equal(grant.via, "plan");
  assert.equal(grant.token, "auth_tokens/abc123");
  assert.ok(!JSON.stringify(grant).includes(DORKS_KEY), "the grant never carries Dorks' key");
  // A trial and a payment Stripe is still retrying keep it; a cancelled subscription does not.
  for (const [org, status, via] of [
    ["trial", "trialing", "plan"],
    ["late", "past_due", "plan"],
    ["gone", "canceled", "none"],
  ] as const) {
    subscribe(org, status);
    assert.equal((await dictationSettings(dorks, org, "alice")).via, via, status);
  }
});

test("a member's own key wins on any plan: their token, their bill, the model's own length", async () => {
  const dorks = withDorksKey();
  subscribe("team");
  await saveDictationKey(dorks, "alice", "google", KEY, fakeGoogle(ok).f);
  assert.deepEqual(await dictationSettings(dorks, "team", "alice"), { provider: "google", connected: true, via: "key" });
  const google = fakeGoogle(token);
  const grant = await dictationGrant(dorks, "team", "alice", [], google.f, NOW);
  assert.equal(google.calls[0]!.headers["x-goog-api-key"], KEY);
  assert.equal(grant.via, "key");
  assert.equal(grant.maxSeconds, undefined, "the model's own ten minutes");
  // Their key is not Dorks' to fall back from: a key Google revoked says so instead of spending the plan's.
  await refuses(dictationGrant(dorks, "team", "alice", [], fakeGoogle(() => new Response("", { status: 403 })).f, NOW), "key_refused");
  // Without it they are back on the plan.
  await forgetDictationKey(dorks, "alice");
  assert.equal((await dictationSettings(dorks, "team", "alice")).via, "plan");
});

test("a recording on the plan has a length: the token lasts it and the minute a recording has to start", async () => {
  const dorks = withDorksKey();
  subscribe("team");
  const google = fakeGoogle(token);
  const grant = await dictationGrant(dorks, "team", "alice", [], google.f, NOW);
  const cap = LIMITS.recordingMinutes * 60;
  assert.equal(cap, 300);
  assert.equal(grant.maxSeconds, cap);
  assert.equal(grant.expiresAt, NOW + cap * 1000, "the browser accepts it by itself at the cap");
  const body = google.calls[0]!.body as { uses: number; expireTime: string };
  assert.equal(body.uses, 1);
  assert.equal(Date.parse(body.expireTime), NOW + cap * 1000 + 60_000);
});

test("a recording on the plan leaves one log line, the member and its seconds, and nothing else", async () => {
  const dorks = withDorksKey();
  subscribe("team");
  const cap = LIMITS.recordingMinutes * 60;
  // The seconds are the browser's word, rounded up and held to a recording's length; no number at all is the full length.
  const lines = await logged(async () => {
    assert.equal(await dictationRecorded(dorks, "team", "alice", 42.4), 43);
    assert.equal(await dictationRecorded(dorks, "team", "bob", 9999), cap);
    assert.equal(await dictationRecorded(dorks, "team", "bob", "soon"), cap);
    assert.equal(await dictationRecorded(dorks, "team", "bob", -5), 0);
  });
  assert.deepEqual(lines, [
    "dictation: recording org=team member=alice seconds=43",
    "dictation: recording org=team member=bob seconds=300",
    "dictation: recording org=team member=bob seconds=300",
    "dictation: recording org=team member=bob seconds=0",
  ]);
  assert.ok(!lines.join("\n").includes(DORKS_KEY));
  // Recordings that are not on Dorks' key are not Dorks' to log: a Free workspace, a server with no key, a member's own key.
  await saveDictationKey(dorks, "carol", "google", KEY, fakeGoogle(ok).f);
  const none = await logged(async () => {
    assert.equal(await dictationRecorded(dorks, "solo", "alice", 10), null);
    assert.equal(await dictationRecorded(env, "team", "alice", 10), null);
    assert.equal(await dictationRecorded(dorks, "team", "carol", 10), null);
  });
  assert.deepEqual(none, []);
  // Nothing is kept of a recording: the only tables are the member's key and the limits' counters.
  assert.deepEqual(
    rows("select name from sqlite_master where type = 'table' order by name").map((r) => r.name),
    ["rate_limits", "subscription", "user_dictation_credentials"],
  );
});

test("Dorks' own key refused or over its limit is not the member's problem to fix, and never shows", async () => {
  const dorks = withDorksKey();
  subscribe("team");
  const refused = await refuses(dictationGrant(dorks, "team", "alice", [], fakeGoogle(() => new Response("", { status: 403 })).f, NOW), "provider");
  const busy = await refuses(dictationGrant(dorks, "team", "alice", [], fakeGoogle(() => new Response("", { status: 429 })).f, NOW), "provider");
  const offline = await refuses(dictationGrant(dorks, "team", "alice", [], (async () => Promise.reject(new Error("offline " + DORKS_KEY))) as never, NOW), "provider");
  for (const e of [refused, busy, offline]) assert.ok(!e.message.includes(DORKS_KEY) && !/your (google )?api key/i.test(e.message), e.message);
});

test("a member's recordings a day on the plan have a limit", async () => {
  const dorks = withDorksKey();
  subscribe("team");
  db.prepare("insert into rate_limits (key, window_start, count) values ('dictation-day:alice', ?, ?)").run(Math.floor(Date.now() / 86_400_000), LIMITS.recordingsPerDay);
  const none = fakeGoogle(token);
  const e = await refuses(dictationGrant(dorks, "team", "alice", [], none.f), "limit");
  assert.match(e.message, /200 recordings today/);
  assert.equal(none.calls.length, 0, "no token is made");
  assert.equal((await dictationGrant(dorks, "team", "bob", [], fakeGoogle(token).f)).via, "plan", "another member has their own day");
});
