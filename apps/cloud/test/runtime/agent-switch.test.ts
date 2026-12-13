// Moving a dork's model (src/runtime/api.ts modelChoiceFor, src/runtime/agentSwitch.ts): on the same runtime the next turn runs on the
// pick; to another runtime the session forgets the old agent's session and carries a handoff, and the picker's "Switches to …" lasts
// until the new runtime takes a message. On an in-memory SQLite D1 with every migration applied.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
const { applyModelChoice, dorkView, modelChoiceFor } = await import("../../src/runtime/api.ts");
const { handoffText, runtimeLabel, switchRuntime, SwitchError } = await import("../../src/runtime/agentSwitch.ts");
const { applyFrames } = await import("../../src/runtime/bridge.ts");
const { getSession } = await import("../../src/runtime/lifecycle.ts");

const dir = decodeURIComponent(new URL("../../migrations/", import.meta.url).pathname);
let db: DatabaseSync;
let env: never;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort())
    db.exec(readFileSync(dir + f, "utf8"));
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  env = { DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) } } as never;
  db.prepare(
    `insert into runtime_sessions (id, org_id, title, state, provider, mode, model, effort, agent_model, agent_session_id, model_choices, instructions, account_user_id, created_at, last_activity_at)
     values ('d1', 'org1', 'Wren', 'idle', 'claude', 'nerd', 'opus', 'high', 'claude-opus-5-5', 'claude-session-1', ?, 'Answer in French.', 'u1', 0, 0)`,
  ).run(
    JSON.stringify([
      { model: "opus", name: "Opus 5.5", efforts: ["low", "medium", "high", "max"] },
      { model: "fable", name: "Fable 5.2", efforts: ["low", "medium", "high"] },
    ]),
  );
});

// The session's row with the columns these tests read (the agent's session id is the bridge's, not part of the view's row type).
const row = async () => (await getSession(env, "d1")) as never as Parameters<typeof dorkView>[0] & { agent_session_id: string | null };

test("the same runtime: the pick is the session's model, its session is kept, and no switch is pending", async () => {
  const next = await modelChoiceFor(env, await row(), { model: "fable", effort: "medium" });
  assert.equal(await applyModelChoice(env, await row(), next), true);
  const r = await row();
  assert.equal(r.provider, "claude");
  assert.equal(r.model, "fable");
  assert.equal(r.effort, "medium");
  assert.equal(r.agent_session_id, "claude-session-1"); // resumed, on the new model, from the next turn
  assert.equal(dorkView(r).switchPending, undefined);
});

test("another runtime: the session moves there with a fresh session and a handoff, pending until the new runtime takes a message", async () => {
  // A team Gemini API key connects Antigravity for everyone on it.
  db.prepare("insert into org_secrets (org_id, name, value_enc, updated_at) values ('org1', 'GEMINI_API_KEY', 'x', 0)").run();
  const moved = await switchRuntime(env, await row(), "antigravity", { model: "gemini-4-neon-high" });
  assert.deepEqual(moved, { provider: "antigravity", model: "gemini-4-neon-high", effort: null, fast: 0 });
  const r = await row();
  assert.equal(r.provider, "antigravity");
  assert.equal(r.model, "gemini-4-neon-high");
  // The Claude session cannot be opened by agy: forgotten, with what Claude reported.
  assert.equal(r.agent_session_id, null);
  assert.equal(r.agent_model, null);
  assert.equal(r.model_choices, null);
  assert.match(r.handoff ?? "", /Until now you ran on Claude Code \(Opus 5\.5\)\. The owner moved you to Antigravity/);
  assert.match(r.handoff ?? "", /Answer in French\./);
  assert.equal(dorkView(r).switchPending, true);

  // The bridge takes the next message on the new runtime: the switch is done; the handoff stays for a fresh session there.
  await applyFrames(env, (await getSession(env, "d1"))!, [{ t: "ack", id: "m1" }] as never);
  const after = await row();
  assert.equal(dorkView(after).switchPending, undefined);
  assert.ok(after.handoff);
});

test("another runtime that is not connected, or one a dork cannot run on, is refused and changes nothing", async () => {
  await assert.rejects(switchRuntime(env, await row(), "antigravity", { model: "gemini-4-neon-high" }), (e) => e instanceof SwitchError && e.status === 412);
  await assert.rejects(switchRuntime(env, await row(), "opencode", {}), (e) => e instanceof SwitchError && e.status === 400);
  await assert.rejects(switchRuntime(env, await row(), "pi", {}), SwitchError);
  const r = await row();
  assert.equal(r.provider, "claude");
  assert.equal(r.agent_session_id, "claude-session-1");
});

test("a local dork moves without Dorks' sign-ins: its CLIs use their own logins", async () => {
  db.prepare("update runtime_sessions set location = 'local' where id = 'd1'").run();
  await switchRuntime(env, await row(), "antigravity", { model: "gemini-4-carbon-medium" });
  assert.equal((await row()).provider, "antigravity");
});

test("the handoff names both runtimes, keeps the standing instructions and the recent conversation, clipped", () => {
  const text = handoffText({
    from: runtimeLabel("claude", "claude-opus-5-5"),
    to: runtimeLabel("antigravity", "gemini-4-neon-high"),
    instructions: "Keep answers short.",
    lines: [
      { who: "owner", text: "Ship the login fix" },
      { who: "dork", text: "x".repeat(2000) },
    ],
  });
  assert.match(text, /^## Handoff\nUntil now you ran on Claude Code \(Opus 5\.5\)/);
  assert.match(text, /Keep answers short\./);
  assert.match(text, /- Owner: Ship the login fix/);
  assert.ok(text.length < 1200);
});
