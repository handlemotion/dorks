// Dictation (src/runtime/dictation.ts, docs/dictation.md): a Teams workspace's members dictate on Dorks' key. A grant is Google's
// one-use token locked to transcription, a recording has a length and a member's day a number of them, and each recording leaves one
// log line. Nothing is counted or stored. Runs on an in-memory SQLite D1; Google's HTTP is a fake.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "vite-plus/test";
import { PLAN_CONFIG } from "../../src/entitlements.ts";
import { d1, OTHER_TABLES } from "./dictation-d1.ts";
import { DictationError, dictationGrant, dictationRecorded, dictationSettings } from "../../src/runtime/dictation.ts";

/** Dorks' own key (the Worker secret DICTATION_GOOGLE_API_KEY). */
const DORKS_KEY = "dorks-google-key-9876543210";
const LIMITS = PLAN_CONFIG.teams.dictation;
const NOW = Date.UTC(2026, 11, 12, 12);
let db: DatabaseSync;
let env: never;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec(OTHER_TABLES);
  env = envOf(db);
});

const envOf = (db: DatabaseSync) => ({ DB: d1(db) }) as never;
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
const refuses = async (run: Promise<unknown>, code: string) => {
  const e = await run.then(
    () => null,
    (x: unknown) => x,
  );
  assert.ok(e instanceof DictationError, "throws a DictationError");
  assert.equal(e.code, code);
  return e;
};

test("a grant is Google's one-use token for Gemini Transcribe Live 1, locked to transcription, and never the key", async () => {
  subscribe("team");
  const google = fakeGoogle(() => Response.json({ name: "auth_tokens/abc123" }));
  const before = Date.now();
  const grant = await dictationGrant(withDorksKey(), "team", "alice", ["es-MX", "en-US", "xx-nope", 7], google.f);
  const [call] = google.calls;
  assert.equal(call!.url, "https://generativelanguage.googleapis.com/v1beta/auth_tokens");
  assert.equal(call!.method, "POST");
  assert.equal(call!.headers["x-goog-api-key"], DORKS_KEY);
  const body = call!.body as { uses: number; expireTime: string; newSessionExpireTime: string; bidiGenerateContentSetup: unknown };
  assert.equal(body.uses, 1);
  assert.deepEqual(body.bidiGenerateContentSetup, {
    model: "models/gemini-transcribe-live-1",
    generationConfig: { responseModalities: ["TEXT"] },
    inputAudioTranscription: { languageCodes: ["es-419", "en-US"] },
  });
  // A minute to start, and the plan's five minutes (and that minute) to run.
  assert.ok(Date.parse(body.newSessionExpireTime) - before >= 60_000 && Date.parse(body.newSessionExpireTime) - before < 65_000);
  assert.ok(Date.parse(body.expireTime) - before >= 6 * 60_000 && Date.parse(body.expireTime) - before < 6 * 60_000 + 5_000);
  assert.deepEqual(
    { ...grant, startBy: 0, expiresAt: 0 },
    {
      provider: "google",
      model: "gemini-transcribe-live-1",
      token: "auth_tokens/abc123",
      apiVersion: "v1beta",
      startBy: 0,
      expiresAt: 0,
      languages: ["es-419", "en-US"],
      via: "plan",
      maxSeconds: 300,
    },
  );
  assert.equal(grant.startBy, Date.parse(body.newSessionExpireTime));
  assert.ok(!JSON.stringify(grant).includes(DORKS_KEY), "the grant never carries the key");
});

test("with no listed language the token carries no hints, so the model detects the language", async () => {
  subscribe("team");
  const google = fakeGoogle(() => Response.json({ name: "auth_tokens/abc" }));
  const grant = await dictationGrant(withDorksKey(), "team", "alice", ["tlh"], google.f);
  assert.deepEqual((google.calls[0]!.body as { bidiGenerateContentSetup: { inputAudioTranscription: unknown } }).bidiGenerateContentSetup.inputAudioTranscription, {});
  assert.deepEqual(grant.languages, []);
});

// ---------------------------------------------------------------- ElevenLabs

const ELEVEN_KEY = "dorks-elevenlabs-key-0123456789";
const SPEAKS = ["elevenlabs", "google"];
/** A server with both keys, as production is while apps from before ElevenLabs are around. */
const withBothKeys = () => ({ ...(env as object), DICTATION_GOOGLE_API_KEY: DORKS_KEY, DICTATION_ELEVENLABS_API_KEY: ELEVEN_KEY }) as never;

test("an app that can stream to ElevenLabs gets a single-use token and the whole stream address, never the key", async () => {
  subscribe("team");
  const eleven = fakeGoogle(() => Response.json({ token: "sutkn_1" }));
  const grant = await dictationGrant(withBothKeys(), "team", "alice", ["es-MX"], eleven.f, NOW, SPEAKS);
  const [call] = eleven.calls;
  // ElevenLabs ends the session itself, a minute after the plan's five.
  assert.equal(call!.url, "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=360");
  assert.equal(call!.method, "POST");
  assert.equal(call!.headers["xi-api-key"], ELEVEN_KEY);
  assert.deepEqual(grant, {
    provider: "elevenlabs",
    model: "scribe_v3_live",
    token: "sutkn_1",
    url: "wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&commit_strategy=vad&token=sutkn_1",
    startBy: NOW + 60_000,
    expiresAt: NOW + 300_000,
    languages: [],
    maxSeconds: 300,
    via: "plan",
  });
  assert.deepEqual(await dictationSettings(withBothKeys(), "team"), { provider: "elevenlabs", via: "plan" });
});

test("an app from before ElevenLabs stays on Google, and is told to update once Google's key is gone", async () => {
  subscribe("team");
  assert.equal((await dictationGrant(withBothKeys(), "team", "alice", [], fakeGoogle(token).f, NOW)).provider, "google");
  const none = fakeGoogle(token);
  const e = await refuses(dictationGrant({ ...(env as object), DICTATION_ELEVENLABS_API_KEY: ELEVEN_KEY } as never, "team", "alice", [], none.f, NOW), "provider");
  assert.match(e.message, /Update Dorks/);
  assert.equal(none.calls.length, 0);
});

test("until the server has ElevenLabs' key, an app that knows both runs on Google", async () => {
  subscribe("team");
  assert.equal((await dictationGrant(withDorksKey(), "team", "alice", [], fakeGoogle(token).f, NOW, SPEAKS)).provider, "google");
});

test("ElevenLabs refusing the key, busy or down is a line that never shows the key", async () => {
  subscribe("team");
  for (const answer of [() => new Response("", { status: 401 }), () => new Response("", { status: 429 }), () => new Response("", { status: 500 }), () => Response.json({})]) {
    const e = await refuses(dictationGrant(withBothKeys(), "team", "alice", [], fakeGoogle(answer).f, NOW, SPEAKS), "provider");
    assert.ok(!e.message.includes(ELEVEN_KEY) && !/api key/i.test(e.message), e.message);
  }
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
  // Free: not included.
  assert.deepEqual(await dictationSettings(dorks, "solo"), { provider: "google", via: "none" });
  await refuses(dictationGrant(dorks, "solo", "alice", [], fakeGoogle(token).f, NOW), "not_included");
  // Teams, but this server has no key of its own yet: the same.
  assert.deepEqual(await dictationSettings(env, "team"), { provider: "elevenlabs", via: "none" });
  await refuses(dictationGrant(env, "team", "alice", [], fakeGoogle(token).f, NOW), "not_included");
  // Teams with the key.
  assert.deepEqual(await dictationSettings(dorks, "team"), { provider: "google", via: "plan" });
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
    assert.equal((await dictationSettings(dorks, org)).via, via, status);
  }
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
  // Recordings that are not on Dorks' key are not Dorks' to log: a Free workspace, a server with no key.
  const none = await logged(async () => {
    assert.equal(await dictationRecorded(dorks, "solo", "alice", 10), null);
    assert.equal(await dictationRecorded(env, "team", "alice", 10), null);
  });
  assert.deepEqual(none, []);
  // Nothing is kept of a recording: the only tables are the plan's and the limits' counters.
  assert.deepEqual(
    rows("select name from sqlite_master where type = 'table' order by name").map((r) => r.name),
    ["rate_limits", "subscription"],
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
