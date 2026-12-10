// A member's own model credential for their dorks (src/runtime/modelCredentials.ts): the connect card, a key typed into it, and
// OpenRouter's PKCE sign-in. Runs on an in-memory SQLite D1 built from the real migrations; the brain, the transcript card and the
// providers' HTTP are fakes.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const woken: string[] = [];
vi.mock(import("../../src/runtime/brainRef.ts"), async (orig) => ({ ...(await orig()), brainOf: () => ({ resume: async (id: string) => void woken.push(id) }) as never }));
const dispatched: string[] = [];
vi.mock(import("../../src/runtime/lifecycle.ts"), async (orig) => ({ ...(await orig()), dispatch: async (_env: unknown, id: string) => (dispatched.push(id), null) }));
const noted: unknown[] = [];
vi.mock(import("../../src/runtime/chatCards.ts"), () => ({ sessionCard: async (_env: unknown, _id: string, events: object[]) => (noted.push(...events), true) }));

const { activeCredential, connectCard, finishOpenRouter, modelCredentialAnswered, saveModelCredential } = await import("../../src/runtime/modelCredentials.ts");
const { answerInput, InputError } = await import("../../src/runtime/inputs.ts");

const migration = (name: string) => readFileSync(decodeURIComponent(new URL(`../../migrations/${name}`, import.meta.url).pathname), "utf8");
let db: DatabaseSync;
let env: never;
const ALICE = "alice";
const session = { id: "dork1", org_id: "team1", account_user_id: ALICE, created_by: ALICE, provider: "pi", deleting: 0 };

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  const DB = { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) };
  env = { DB, ORG_SECRETS_KEK: randomBytes(32).toString("base64"), BETTER_AUTH_URL: "https://api.dorks.test" } as never;
  db.exec("create table runtime_sessions (id text primary key, org_id text, account_user_id text, created_by text, provider text, deleting integer not null default 0)");
  db.exec(migration("0009_runtime_inputs_github.sql"));
  db.exec("alter table runtime_input_requests add column custody text; alter table runtime_input_requests add column custody_ref text; alter table runtime_input_requests add column noted_at integer");
  db.exec("create table if not exists runtime_timers (session_id text not null, name text not null, due_at integer not null, primary key (session_id, name))");
  db.exec(migration("0063_model_credentials.sql"));
  db.prepare("insert into runtime_sessions (id, org_id, account_user_id, created_by, provider) values (?, ?, ?, ?, ?)").run(session.id, session.org_id, ALICE, ALICE, "pi");
  woken.length = 0;
  dispatched.length = 0;
  noted.length = 0;
});

const card = async () =>
  (await connectCard(env, session as never)) as { requestId: string; title: string; fields: { name: string; kind: string; optional?: boolean; url?: string }[]; link?: { label: string; url: string } };
const status = (requestId: string) => (db.prepare("select status from runtime_input_requests where id = ?").get(requestId) as { status: string }).status;

test("the connect card: one masked, optional field per key provider and OpenRouter's PKCE sign-in, once per dork", async () => {
  const c = await card();
  assert.equal(c.title, "Connect a model");
  assert.deepEqual(
    c.fields.map((f) => [f.name, f.kind, f.optional]),
    [
      ["ANTHROPIC_KEY", "secret", true],
      ["XAI_KEY", "secret", true],
      ["GOOGLE_KEY", "secret", true],
    ],
  );
  assert.ok(c.fields.every((f) => f.url?.startsWith("https://")));
  const u = new URL(c.link!.url);
  assert.equal(u.origin + u.pathname, "https://openrouter.ai/auth");
  const state = db.prepare("select * from model_oauth_states").get() as { state: string; verifier: string; request_id: string; user_id: string };
  assert.equal(u.searchParams.get("callback_url"), "https://api.dorks.test/oauth/openrouter/callback/" + state.state);
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.equal(u.searchParams.get("code_challenge"), createHash("sha256").update(state.verifier).digest("base64url"));
  assert.deepEqual([state.request_id, state.user_id], [c.requestId, ALICE]);
  assert.equal(await connectCard(env, session as never), null, "a card already waits");
});

test("no sign-in link without a public https origin (local dev)", async () => {
  (env as { BETTER_AUTH_URL: string }).BETTER_AUTH_URL = "http://localhost:8787";
  assert.equal((await card()).link, undefined);
});

test("a key from the card: checked, sealed for the member, made active, and the dork woken; never for someone else's dork", async () => {
  const c = await card();
  const ok = async () => new Response("{}", { status: 200 });
  await assert.rejects(modelCredentialAnswered(env, session as never, new Map([["ANTHROPIC_KEY", "sk-ant-x"]]), "bob", ok), (e: unknown) => e instanceof InputError && e.code === "forbidden");
  await assert.rejects(modelCredentialAnswered(env, session as never, new Map([["ANTHROPIC_KEY", "sk-proj-x"]]), ALICE, ok), /starts with sk-ant-/);
  await assert.rejects(modelCredentialAnswered(env, session as never, new Map(), ALICE, ok), /Paste one key/);
  const seen: string[] = [];
  const refused = async (url: string | URL | Request, init?: RequestInit) => (seen.push((url as string) + " " + JSON.stringify(init?.headers)), new Response("{}", { status: 401 }));
  await assert.rejects(modelCredentialAnswered(env, session as never, new Map([["XAI_KEY", "xai-bad"]]), ALICE, refused as typeof fetch), /xAI did not accept/);
  assert.match(seen[0]!, /^https:\/\/api\.x\.ai\/v1\/models .*Bearer xai-bad/);
  assert.equal(await activeCredential(env, ALICE), null);

  await modelCredentialAnswered(env, session as never, new Map([["ANTHROPIC_KEY", "sk-ant-good"]]), ALICE, ok);
  assert.deepEqual(await activeCredential(env, ALICE), { provider: "anthropic", key: "sk-ant-good" });
  const row = db.prepare("select value_enc from user_model_credentials").get() as { value_enc: string };
  assert.ok(!row.value_enc.includes("sk-ant-good"));
  assert.deepEqual(woken, [session.id]);
  assert.deepEqual(dispatched, [session.id], "the session is woken and its turn started before the held messages run");
  assert.equal(status(c.requestId), "pending", "answerInput settles it; this only takes the value");
});

test("through answerInput: the card is provided and the key kept; a refused key leaves the form open", async () => {
  const c = await card();
  await assert.rejects(answerInput(env, session as never, c.requestId, { values: { GOOGLE_KEY: "", ANTHROPIC_KEY: "nope" } }, ALICE), /sk-ant-/);
  assert.equal(status(c.requestId), "pending");
  (env as { PI_BRAIN_MODEL?: string }).PI_BRAIN_MODEL = "scripted"; // no network check
  const r = await answerInput(env, session as never, c.requestId, { values: { ANTHROPIC_KEY: "sk-ant-ok" } }, ALICE);
  assert.equal(r.status, "provided");
  assert.equal(status(c.requestId), "provided");
  assert.equal((db.prepare("select count(*) as n from runtime_input_values").get() as { n: number }).n, 0, "nothing stored for a bridge");
  assert.deepEqual(noted, [{ type: "input_response", requestId: c.requestId, status: "provided", names: [] }]);
});

test("OpenRouter's callback: the code and verifier become the member's key, the card is provided, and the state works once", async () => {
  await saveModelCredential(env, ALICE, "anthropic", "sk-ant-old");
  const c = await card();
  const { state, verifier } = db.prepare("select state, verifier from model_oauth_states").get() as { state: string; verifier: string };
  let body: Record<string, string> = {};
  const or = async (url: string | URL | Request, init?: RequestInit) => {
    assert.equal(url as string, "https://openrouter.ai/api/v1/auth/keys");
    body = JSON.parse(init?.body as string);
    return Response.json({ key: "sk-or-v1-abc", user_id: "u" });
  };
  const r = await finishOpenRouter(env, state, "code123", or as typeof fetch);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(body, { code: "code123", code_verifier: verifier, code_challenge_method: "S256" });
  assert.deepEqual(await activeCredential(env, ALICE), { provider: "openrouter", key: "sk-or-v1-abc" }, "the newest connection is the one the dork uses");
  assert.equal(status(c.requestId), "provided");
  assert.deepEqual(woken, [session.id]);
  assert.equal((await finishOpenRouter(env, state, "code123", or as typeof fetch)).ok, false, "single use");
});

test("an expired or unknown state, or no key from OpenRouter, connects nothing", async () => {
  await card();
  const { state } = db.prepare("select state from model_oauth_states").get() as { state: string };
  const none = async () => new Response("{}", { status: 400 });
  assert.equal((await finishOpenRouter(env, "nope", "c", none as typeof fetch)).ok, false);
  assert.equal((await finishOpenRouter(env, state, "c", none as typeof fetch)).ok, false);
  assert.equal(await activeCredential(env, ALICE), null);
  await card(); // the request is still pending: no new card
  db.exec("delete from runtime_input_requests");
  await card();
  const fresh = (db.prepare("select state from model_oauth_states").get() as { state: string }).state;
  db.prepare("update model_oauth_states set expires_at = 0").run();
  assert.match((await finishOpenRouter(env, fresh, "c", none as typeof fetch)).message, /expired/);
});
