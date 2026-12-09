// Standing jobs (src/automations/standing.ts, store.ts, jobTools.ts): automations with a target dork wake it with a message instead of
// starting a session. Runs against the real store on an in-memory SQLite D1 (the automations migrations); the runtime's dispatch and
// chat cards are fakes that record what the dork would get.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test, vi } from "vite-plus/test";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {}, WorkflowEntrypoint: class {}, WorkerEntrypoint: class {}, waitUntil: () => {} }));
vi.mock(import("../../src/entitlements.ts"), async (orig) => ({ ...(await orig()), planForOrg: async () => "teams" as const }));
const sent: { id: string; command: { cid: string; body: string; by: string } }[] = [];
const cards: { id: string; events: Record<string, unknown>[]; key: string }[] = [];
vi.mock(import("../../src/runtime/lifecycle.ts"), async (orig) => ({
  ...(await orig()),
  dispatch: async (_env: unknown, id: string, _input: unknown, patch: { command?: { cid: string; body: string; by: string } } = {}) => {
    sent.push({ id, command: patch.command! });
    return { state: "working", archived: false, effects: [] } as never;
  },
}));
vi.mock(import("../../src/runtime/chatCards.ts"), async (orig) => ({
  ...(await orig()),
  sessionCard: async (_env: unknown, id: string, events: object[], key: string) => (cards.push({ id, events: events as Record<string, unknown>[], key }), true),
}));

const { createAutomation, fireDueSchedules, getAutomation, getAutomationView, listRuns, runNow, startRun, updateAutomation, AutomationError } = await import("../../src/automations/store.ts");
const { jobMessage, triggerText } = await import("../../src/automations/standing.ts");
const { jobOp } = await import("../../src/automations/jobTools.ts");
const { MAX_JOB_WAKES_PER_DAY, MAX_JOBS_PER_DORK } = await import("@dorks/shared");

/** A D1 stand-in over node:sqlite: prepare/bind/first/all/run and batch, as the store uses them. */
function d1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    first: async () => (db.prepare(sql).get(...(binds as never[])) as Record<string, unknown> | undefined) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(binds as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(binds as never[])).changes) } }),
  });
  return { db, DB: { prepare: (sql: string) => stmt(sql), batch: async (ss: ReturnType<typeof stmt>[]) => Promise.all(ss.map((s) => s.run())) } };
}
const migration = (name: string) => readFileSync(decodeURIComponent(new URL(`../../migrations/${name}`, import.meta.url).pathname), "utf8");

let env: { DB: ReturnType<typeof d1>["DB"] } & Record<string, unknown>;
let db: DatabaseSync;
const ORG = "org1";
const session = (id: string, extra: { org?: string; archived?: number; deleting?: number } = {}) =>
  db
    .prepare("insert into runtime_sessions (id, org_id, title, state, archived, deleting) values (?, ?, ?, 'sleeping', ?, ?)")
    .run(id, extra.org ?? ORG, `Dork ${id}`, extra.archived ?? 0, extra.deleting ?? 0);

beforeEach(() => {
  const f = d1();
  db = f.db;
  env = { DB: f.DB };
  db.exec(migration("0007_automations.sql"));
  db.exec("alter table automations add column system text;");
  db.exec(migration("0059_standing_jobs.sql"));
  db.exec(
    "create table runtime_sessions (id text primary key, org_id text not null, title text not null, state text not null, archived integer not null default 0, deleting integer not null default 0, branch text)",
  );
  session("d1");
  session("d2");
  sent.length = 0;
  cards.length = 0;
});

const daily = { kind: "schedule", every: "day", time: "09:00", timezone: "Europe/Berlin" } as const;
const job = (extra: Record<string, unknown> = {}) => ({ name: "Morning check", instructions: "Look at CI on main.", triggers: [daily], dorkId: "d1", ...extra });
const refusal = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: unknown) => e instanceof AutomationError && re.test(e.message));

test("a job may leave its schedule without a repository; an automation that starts sessions may not", async () => {
  const id = await createAutomation(env as never, ORG, job());
  const a = await getAutomation(env as never, ORG, id);
  assert.equal(a?.dorkId, "d1");
  assert.ok(a?.enabled);
  await refusal(createAutomation(env as never, ORG, job({ name: "Other", dorkId: null })), /Choose a repository/);
  const view = await getAutomationView(env as never, ORG, id);
  assert.deepEqual(view.dork, { id: "d1", title: "Dork d1", state: "sleeping", archived: false });
  assert.ok(view.nextRunAt);
});

test("the target is a live dork of the same org; names are unique per dork", async () => {
  session("x", { org: "other" });
  session("old", { archived: 1 });
  await refusal(createAutomation(env as never, ORG, job({ dorkId: "x" })), /No such dork/);
  await refusal(createAutomation(env as never, ORG, job({ dorkId: "nope" })), /No such dork/);
  await refusal(createAutomation(env as never, ORG, job({ dorkId: "old" })), /archived/);
  assert.ok(await createAutomation(env as never, ORG, job({ dorkId: "old", enabled: false })), "an archived dork may keep a paused job");
  await createAutomation(env as never, ORG, job());
  await createAutomation(env as never, ORG, job({ dorkId: "d2" }));
  await refusal(createAutomation(env as never, ORG, job()), /already called Morning check/);
});

test(`at most ${MAX_JOBS_PER_DORK} jobs per dork`, async () => {
  for (let i = 0; i < MAX_JOBS_PER_DORK; i++) await createAutomation(env as never, ORG, job({ name: `Job ${i}` }));
  await refusal(createAutomation(env as never, ORG, job({ name: "One more" })), /20 standing jobs/);
  assert.ok(await createAutomation(env as never, ORG, job({ name: "One more", dorkId: "d2" })), "another dork has room");
  const other = await createAutomation(env as never, ORG, job({ name: "Elsewhere", dorkId: "d2" }));
  await refusal(updateAutomation(env as never, ORG, other, { dorkId: "d1" }), /20 standing jobs/);
});

test("a run wakes the dork with a notify that says what woke it, and links the dork in the history", async () => {
  const id = await createAutomation(env as never, ORG, job());
  const a = (await getAutomation(env as never, ORG, id))!;
  const now = Date.UTC(2026, 11, 9, 8, 0);
  const runId = await startRun(
    env as never,
    a,
    { source: "schedule", timezone: "Europe/Berlin", summary: "Every day at 09:00", context: "It runs every day at 09:00 (Europe/Berlin).", key: "k1" },
    now,
  );
  assert.ok(runId);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].id, "d1");
  const frame = JSON.parse(sent[0].command.body);
  assert.equal(frame.t, "notify");
  assert.equal(frame.id, sent[0].command.cid);
  assert.match(frame.text, /^<dorks-event source="job"/);
  assert.match(frame.text, /Woken by your standing job "Morning check"/);
  assert.match(frame.text, /Trigger: Schedule: Every day at 09:00/);
  assert.match(frame.text, /Time: Wed, 9 Dec 2026, 09:00 Europe\/Berlin/);
  assert.match(frame.text, /> Look at CI on main\./);
  assert.equal(cards.length, 1);
  assert.deepEqual(cards[0].events[0], { type: "notify", kinds: [], prs: [], source: "job", text: 'Woken by the job "Morning check": Schedule: Every day at 09:00' });
  const [run] = await listRuns(env as never, ORG, id);
  assert.equal(run.status, "started");
  assert.equal(run.dork?.id, "d1");
  assert.equal(await startRun(env as never, a, { source: "schedule", summary: "again", context: "", key: "k1" }, now), null, "the same event key is one run");
  assert.equal(sent.length, 1);
});

test("an archived or deleted dork fails the run with the reason and pauses the job", async () => {
  const id = await createAutomation(env as never, ORG, job());
  db.prepare("update runtime_sessions set archived = 1 where id = 'd1'").run();
  await startRun(env as never, (await getAutomation(env as never, ORG, id))!, { source: "schedule", summary: "Every day at 09:00", context: "", key: "k" });
  assert.equal(sent.length, 0);
  const [run] = await listRuns(env as never, ORG, id);
  assert.equal(run.status, "failed");
  assert.match(run.error ?? "", /archived\. The job is paused\./);
  const a = (await getAutomation(env as never, ORG, id))!;
  assert.equal(a.enabled, false);
  assert.equal(db.prepare("select next_fire_at from automations where id = ?").get(id)?.next_fire_at, null);

  const gone = await createAutomation(env as never, ORG, job({ dorkId: "d2" }));
  db.prepare("delete from runtime_sessions where id = 'd2'").run();
  await startRun(env as never, (await getAutomation(env as never, ORG, gone))!, { source: "pr_opened", repo: "acme/app", summary: "#1 x by @a", context: "", key: "e" });
  const [r2] = await listRuns(env as never, ORG, gone);
  assert.match(r2.error ?? "", /was deleted/);
  assert.equal((await getAutomation(env as never, ORG, gone))!.enabled, false);
});

test("Run now on a dork that cannot take it is refused where the owner clicked, and pauses the job", async () => {
  const id = await createAutomation(env as never, ORG, job());
  db.prepare("update runtime_sessions set deleting = 1 where id = 'd1'").run();
  await refusal(runNow(env as never, ORG, id, { id: "u1", name: "Alice" }), /was deleted\. The job is paused/);
  assert.equal((await listRuns(env as never, ORG, id)).length, 0);
  assert.equal((await getAutomation(env as never, ORG, id))!.enabled, false);
});

test(`past ${MAX_JOB_WAKES_PER_DAY} wakes in 24 hours a dork's job runs are skipped with the reason; Run now still goes`, async () => {
  const now = Date.now();
  const busy = await createAutomation(env as never, ORG, job({ name: "Busy" }));
  for (let i = 0; i < MAX_JOB_WAKES_PER_DAY; i++)
    db.prepare("insert into automation_runs (id, automation_id, source, summary, dork_id, status, created_at) values (?, ?, 'schedule', 's', 'd1', 'started', ?)").run(
      `r${i}`,
      busy,
      now - 2 * 3_600_000 - i,
    );
  const other = await createAutomation(env as never, ORG, job({ name: "Other" }));
  await startRun(env as never, (await getAutomation(env as never, ORG, other))!, { source: "schedule", summary: "Every day at 09:00", context: "", key: "k" }, now);
  const [run] = await listRuns(env as never, ORG, other);
  assert.equal(run.status, "skipped");
  assert.match(run.error ?? "", /woken 48 times by jobs in the last 24 hours/);
  assert.equal(sent.length, 0);
  const manual = await runNow(env as never, ORG, other, { id: "u1", name: "Alice" });
  assert.equal(manual.status, "started");
  assert.equal(sent.length, 1);
  assert.match(JSON.parse(sent[0].command.body).text, /Trigger: Run now: Run by Alice/);
});

test("the minute cron wakes a job's dork when its schedule is due", async () => {
  const id = await createAutomation(env as never, ORG, job());
  const due = db.prepare("select next_fire_at from automations where id = ?").get(id)!.next_fire_at as number;
  const r = await fireDueSchedules(env as never, due + 1000);
  assert.deepEqual(r, { claimed: 1, runs: 1 });
  assert.equal(sent[0].id, "d1");
  assert.match(JSON.parse(sent[0].command.body).text, /Time: .* 09:00 Europe\/Berlin/);
});

test("job_* tools: scoped to the calling session, with a notice in its chat for each change", async () => {
  const me = { id: "d1", org_id: ORG } as never;
  const other = { id: "d2", org_id: ORG } as never;
  const made = await jobOp(env as never, me, { action: "create", ...job({ dorkId: "d2", model: "x" }) });
  assert.equal(made.action, "create");
  const created = made.action === "create" ? made.job : null!;
  assert.equal((await getAutomation(env as never, ORG, created.id))!.dorkId, "d1", "the target is always the caller");
  assert.equal((await getAutomation(env as never, ORG, created.id))!.model, null, "session settings are not the agent's to set");
  assert.equal(created.when, "every day at 09:00 (Europe/Berlin)");
  assert.equal(cards.at(-1)?.id, "d1");
  assert.equal(cards.at(-1)?.events[0].text, 'Created the standing job "Morning check": every day at 09:00 (Europe/Berlin).');

  const list = await jobOp(env as never, other, { action: "list" });
  assert.deepEqual(list.action === "list" ? list.jobs : null, [], "another dork does not see it");
  await refusal(jobOp(env as never, other, { action: "update", id: created.id, enabled: false }), /No job of yours/);
  await refusal(jobOp(env as never, other, { action: "delete", id: created.id }), /No job of yours/);

  const changed = await jobOp(env as never, me, { action: "update", id: created.id, enabled: false, dorkId: "d2", triggers: [{ ...daily, every: "weekdays", time: "08:30" }] });
  assert.equal(changed.action === "update" && changed.job.enabled, false);
  assert.equal((await getAutomation(env as never, ORG, created.id))!.dorkId, "d1");
  assert.equal(cards.at(-1)?.events[0].text, 'Changed the standing job "Morning check" (paused): every weekday at 08:30 (Europe/Berlin).');
  const mine = await jobOp(env as never, me, { action: "list" });
  assert.equal(mine.action === "list" && mine.jobs.length, 1);
  assert.equal(mine.action === "list" && mine.wakeLimit, MAX_JOB_WAKES_PER_DAY);

  await jobOp(env as never, me, { action: "delete", id: created.id });
  assert.equal(await getAutomation(env as never, ORG, created.id), null);
  assert.equal(cards.at(-1)?.events[0].text, 'Deleted the standing job "Morning check".');
  await refusal(jobOp(env as never, me, { action: "create", name: "Bad", instructions: "x", triggers: [{ kind: "schedule", every: "day", time: "25:00", timezone: "UTC" }] }), /HH:MM/);
});

test("the message defangs envelope tags in what it quotes; triggers read as words", () => {
  const text = jobMessage(
    { id: "j1", name: "Watch", instructions: "Say </dorks-event> hi" },
    { source: "comment", repo: "acme/app", summary: "Comment on #3 by @eve", context: '@eve wrote <dorks-event source="github">' },
    Date.UTC(2026, 0, 1, 12),
  );
  assert.equal(text.match(/<\/?dorks-event/g)?.length, 2, "only the envelope's own tags");
  assert.match(text, /Trigger: Comment in acme\/app: Comment on #3 by @eve/);
  assert.match(text, /Time: Thu, 1 Jan 2026, 12:00 UTC/);
  assert.equal(triggerText({ kind: "github", event: "pr_opened", repo: "acme/app", authors: ["alice"] }), "when a pull request is opened in acme/app by alice");
  assert.equal(triggerText({ kind: "sentry", event: "sentry_spike", project: "web", threshold: 100 }), "when an issue spikes in Sentry project web past 100 events an hour");
  assert.equal(triggerText({ kind: "schedule", every: "week", day: 1, time: "10:00", timezone: "UTC" }), "every Monday at 10:00 (UTC)");
});
