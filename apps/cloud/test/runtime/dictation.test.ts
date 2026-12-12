// Dictation on a member's own key (src/runtime/dictation.ts, docs/dictation.md): the key is sealed per member and never comes back,
// a grant is Google's one-use token locked to transcription, and Google's refusals become lines the composer can show. Runs on an
// in-memory SQLite D1 built from the real migration; Google's HTTP is a fake.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "vite-plus/test";
import { DictationError, dictationGrant, dictationKey, dictationSettings, forgetDictationKey, saveDictationKey } from "../../src/runtime/dictation.ts";

const migration = readFileSync(decodeURIComponent(new URL("../../migrations/0075_dictation.sql", import.meta.url).pathname), "utf8");
const KEY = "test-google-key-0123456789";
let db: DatabaseSync;
let env: never;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(migration);
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async <T>() => (db.prepare(sql).get(...(binds as never[])) as T | undefined) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql) }, ORG_SECRETS_KEK: randomBytes(32).toString("base64") } as never;
});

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
  assert.deepEqual(await dictationSettings(env, "alice"), { provider: "google", connected: false });
  const google = fakeGoogle(ok);
  await saveDictationKey(env, "alice", "google", KEY, google.f);
  assert.equal(google.calls[0]!.headers["x-goog-api-key"], KEY, "the key is checked with Google before it is kept");
  const row = db.prepare("select value_enc from user_dictation_credentials where user_id = 'alice'").get() as { value_enc: string };
  assert.ok(!row.value_enc.includes(KEY), "not stored in the clear");
  assert.deepEqual(await dictationSettings(env, "alice"), { provider: "google", connected: true });
  assert.deepEqual(await dictationKey(env, "alice"), { provider: "google", key: KEY });
  assert.equal(await dictationKey(env, "bob"), null, "another member has none");
  // A row copied to another member does not decrypt: the member is part of what the key was sealed under.
  db.prepare("insert into user_dictation_credentials (user_id, provider, value_enc, created_at, updated_at) values ('bob', 'google', ?, 1, 1)").run(row.value_enc);
  await assert.rejects(dictationKey(env, "bob"));
  await forgetDictationKey(env, "alice");
  assert.deepEqual(await dictationSettings(env, "alice"), { provider: "google", connected: false });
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
  const grant = await dictationGrant(env, "alice", ["es-MX", "en-US", "xx-nope", 7], google.f);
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
    { provider: "google", model: "gemini-transcribe-live-1", token: "auth_tokens/abc123", apiVersion: "v1beta", startBy: 0, expiresAt: 0, languages: ["es-419", "en-US"] },
  );
  assert.equal(grant.startBy, Date.parse(body.newSessionExpireTime));
  assert.equal(grant.expiresAt, Date.parse(body.expireTime));
  assert.ok(!JSON.stringify(grant).includes(KEY), "the grant never carries the key");
});

test("with no listed language the token carries no hints, so the model detects the language", async () => {
  await saveDictationKey(env, "alice", "google", KEY, fakeGoogle(ok).f);
  const google = fakeGoogle(() => Response.json({ name: "auth_tokens/abc" }));
  const grant = await dictationGrant(env, "alice", ["tlh"], google.f);
  assert.deepEqual((google.calls[0]!.body as { bidiGenerateContentSetup: { inputAudioTranscription: unknown } }).bidiGenerateContentSetup.inputAudioTranscription, {});
  assert.deepEqual(grant.languages, []);
});

test("no key, a key Google has revoked, a rate limit and an outage each say what happened, without the key", async () => {
  await refuses(dictationGrant(env, "alice", [], fakeGoogle(ok).f), "no_key");
  await saveDictationKey(env, "alice", "google", KEY, fakeGoogle(ok).f);
  const revoked = await refuses(
    dictationGrant(env, "alice", [], fakeGoogle(() => Response.json({ error: { message: "API key not valid. Please pass a valid API key." } }, { status: 400 })).f),
    "key_refused",
  );
  const limited = await refuses(dictationGrant(env, "alice", [], fakeGoogle(() => new Response("", { status: 429 })).f), "limit");
  const down = await refuses(dictationGrant(env, "alice", [], fakeGoogle(() => new Response("upstream", { status: 503 })).f), "provider");
  const offline = await refuses(dictationGrant(env, "alice", [], (async () => Promise.reject(new Error("offline " + KEY))) as never), "provider");
  const empty = await refuses(dictationGrant(env, "alice", [], fakeGoogle(() => Response.json({})).f), "provider");
  for (const e of [revoked, limited, down, offline, empty]) assert.ok(!e.message.includes(KEY));
});
