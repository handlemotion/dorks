// A pi dork end to end (src/runtime/brain.ts): wrangler dev --local (started here) with REAL s2 and the brain's scripted model
// (PI_BRAIN_MODEL=scripted: no model calls). A pi dork is created through the API; with no model credential it holds the message and
// answers with the connect card (src/runtime/modelCredentials.ts); a wrong key is refused and the card stays; once the member's key is
// in, the held message runs and the brain answers in the transcript with no box,
// a silent reply leaves the turn quiet, a "write it up" runs a research subagent and saves an artifact whose card shows in the
// transcript before the answer (codemode on the CodemodeSandbox object), a delegation naming a repository starts a real worker through crew.ts, the worker's report comes back to the
// brain as a notify, Stop aborts a running turn (it ends `stopped`) and the next message gets a fresh one, and a dork that slept
// answers the next message.
//
//   doppler run -p dorks-cloud -c dev -- sh -c 'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN node scripts/pi-brain-e2e.mjs'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { S2 } from "@dorks/shared/s2";
import { BridgeWriter } from "@dorks/shared/s2Writer";

const { S2_ADMIN_TOKEN, S2_BASIN } = process.env;
if (!S2_ADMIN_TOKEN || !S2_BASIN) throw new Error("S2_ADMIN_TOKEN and S2_BASIN are required");
const PORT = Number(process.env.E2E_PORT ?? 8796);
const BASE = "http://localhost:" + PORT;
const ENV_FILE = ".dev.vars.pi-brain-e2e";
const STATE = ".wrangler/pi-brain-e2e-" + randomBytes(4).toString("hex");
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const t0 = Date.now();
const log = (m) => console.log("[" + ((Date.now() - t0) / 1000).toFixed(1).padStart(6) + " s] " + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, detail) => (results.push({ name, ...detail }), log("PASS " + name + " " + JSON.stringify(detail)));

async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: "Bearer " + token } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, what + ": " + r.status + " " + JSON.stringify(r.body));
  return r.body;
};
async function signUp(name) {
  const email = name + "-" + randomBytes(4).toString("hex") + "@e2e.test";
  const res = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email, password: "e2e-password-123", name }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email };
}
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
const bridgeCall = (id, op, body = {}) => {
  const text = JSON.stringify(body);
  const path = "/v1/bridge/" + id + "/" + op;
  const ts = Date.now();
  const proof = hmac(hmac(BRIDGE_SECRET_KEY, "bridge|" + id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
  return call("POST", path, { body: text, headers: { authorization: "DorksBridge " + ts + "." + proof } });
};

const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
let wrangler;
let workerTokenId;
let teamId;
let alice;

async function main() {
  workerTokenId = "e2e-pi-" + randomBytes(4).toString("hex");
  const workerToken = await admin.issueToken(
    workerTokenId,
    {
      basins: { exact: S2_BASIN },
      streams: { prefix: "orgs/" },
      access_tokens: { prefix: "rt/" },
      ops: [
        "issue-access-token",
        "revoke-access-token",
        "list-access-tokens",
        "list-streams",
        "create-stream",
        "delete-stream",
        "get-stream-config",
        "reconfigure-stream",
        "append",
        "read",
        "check-tail",
        "fence",
        "trim",
      ],
    },
    new Date(Date.now() + 3 * 3600_000),
  );
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, "BETTER_AUTH_SECRET=" + randomBytes(32).toString("base64"))
    .replace(/^BETTER_AUTH_URL=.*$/m, "BETTER_AUTH_URL=" + BASE)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS|GITHUB_|PI_BRAIN).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    vars +
      "\nORG_SECRETS_KEK=" +
      randomBytes(32).toString("base64") +
      "\nBRIDGE_SECRET_KEY=" +
      BRIDGE_SECRET_KEY +
      "\nRUNTIME_SLEEP_MS=4000" +
      "\nS2_ACCESS_TOKEN=" +
      workerToken +
      "\nS2_BASIN=" +
      S2_BASIN +
      "\nS2_ENCRYPTION_KEK=" +
      randomBytes(32).toString("base64") +
      "\nPI_BRAIN=1\nPI_BRAIN_MODEL=scripted\nDEV=1\nDEV_SESSION_BOAT_URL=http://127.0.0.1:9\n",
    { mode: 0o600 },
  );
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error("port " + PORT + " is in use");
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB|PI_)/.test(k))), WRANGLER_SEND_METRICS: "false" },
  });
  globalThis.wlog = "";
  wrangler.stdout.on("data", (d) => (globalThis.wlog += d));
  wrangler.stderr.on("data", (d) => (globalThis.wlog += d));
  for (
    let i = 0;
    !(await fetch(BASE + "/").then(
      (r) => r.ok,
      () => false,
    ));
    i++
  ) {
    if (i > 150) throw new Error("wrangler dev did not start");
    await sleep(200);
  }
  const d1 = (sql) => JSON.parse(execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--json", "--command", sql], { encoding: "utf8" }))[0].results;
  const row = (id) => d1("select state, box_id, queued, preview, provider, mode from runtime_sessions where id = '" + id + "'")[0];
  log("wrangler dev up");

  alice = await signUp("alice");
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Pi E2E", slug: "pi-" + randomBytes(4).toString("hex") } }), "team");
  teamId = team.id;
  // The worker a pi dork starts is a Claude session on a Boat box: the team needs Claude's token, a Boat key and a base snapshot for
  // it to start. Placeholders: its box goes to a fake Boat that answers nothing (DEV_SESSION_BOAT_URL), so no sandbox is made.
  for (const [name, value] of [
    ["CLAUDE_CODE_OAUTH_TOKEN", "e2e-placeholder"],
    ["BOAT_API_KEY", "e2e-placeholder"],
    ["BOAT_SNAPSHOT", "e2e-placeholder"],
  ])
    await ok(call("PUT", "/v1/orgs/" + teamId + "/runtime/secrets/" + name, { token: alice.token, body: { value } }), name);
  const api = (p) => "/v1/orgs/" + teamId + "/api" + p;
  // The web app offers Pi in New dork when the settings say so (PI_BRAIN=1 here).
  assert.equal((await ok(call("GET", api("/settings"), { token: alice.token }), "settings")).piAvailable, true);
  const events = async (id) => {
    const r = await ok(call("GET", api("/dorks/" + id + "/events?limit=200"), { token: alice.token }), "events");
    return (Array.isArray(r) ? r : (r.events ?? [])).sort((a, b) => a.seq - b.seq).filter((e) => e.type === "assistant_message" || e.type === "turn_complete" || e.type === "user_message");
  };
  const cards = async (id) => {
    const r = await ok(call("GET", api("/dorks/" + id + "/events?limit=200"), { token: alice.token }), "events");
    return (Array.isArray(r) ? r : (r.events ?? [])).filter((e) => e.type === "input_request" || e.type === "input_response");
  };
  const allEvents = async (id) => {
    const r = await ok(call("GET", api("/dorks/" + id + "/events?limit=200"), { token: alice.token }), "events");
    return (Array.isArray(r) ? r : (r.events ?? [])).sort((a, b) => a.seq - b.seq);
  };
  const ends = async (id) => (await events(id)).filter((e) => e.type === "turn_complete");
  const said = async (id) => (await events(id)).filter((e) => e.type === "assistant_message").map((e) => e.text);
  const until = async (what, f, ms = 30_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
      const v = await f();
      if (v) return v;
    }
    throw new Error("timed out: " + what + " " + JSON.stringify(globalThis.last ?? null));
  };

  // --- refused without the flag's provider rules
  const withRepo = await call("POST", api("/dorks"), { token: alice.token, body: { provider: "pi", message: "hi", repo: "acme/widgets" } });
  assert.equal(withRepo.status, 400);

  // --- a pi dork: no box, the brain answers
  const t1 = Date.now();
  const { id } = await ok(call("POST", api("/dorks"), { token: alice.token, body: { provider: "pi", message: "hi, what are you?", title: "Pi" } }), "start pi dork");
  // --- no model yet: the dork holds the message and answers with the connect card
  await until("connect card", async () => ((globalThis.last = await cards(id)), globalThis.last.some((e) => e.type === "input_request")) && row(id).state === "idle");
  const card = (await cards(id)).find((e) => e.type === "input_request");
  assert.equal(card.title, "Connect a model");
  assert.deepEqual(
    card.fields.map((f) => [f.name, f.kind, !!f.optional]),
    [
      ["ANTHROPIC_KEY", "secret", true],
      ["XAI_KEY", "secret", true],
      ["GOOGLE_KEY", "secret", true],
    ],
  );
  assert.deepEqual(await said(id), ["I need a model to think with. Connect yours and I'll answer."]);
  assert.equal(row(id).preview, "I need a model to think with. Connect yours and I'll answer.");
  // A second message before the key: held too, and no second card.
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "hello?" } }), "second message");
  await sleep(2500);
  assert.equal((await cards(id)).filter((e) => e.type === "input_request").length, 1);
  const inputs = "/dorks/" + id + "/inputs/" + card.requestId;
  const wrong = await call("POST", api(inputs), { token: alice.token, body: { values: { ANTHROPIC_KEY: "not-a-key" } } });
  assert.equal(wrong.status, 400, JSON.stringify(wrong.body));
  const empty = await call("POST", api(inputs), { token: alice.token, body: { values: {} } });
  assert.equal(empty.status, 400, JSON.stringify(empty.body));
  check("a pi dork with no model answers with the connect card once, and refuses a wrong or empty key", {
    title: card.title,
    fields: card.fields.map((f) => f.name),
    link: card.link?.label ?? null,
    said: await said(id),
    wrong: wrong.body.error?.message ?? wrong.body,
    empty: empty.body.error?.message ?? empty.body,
  });
  const key = "sk-ant-e2e-" + randomBytes(8).toString("hex");
  const answered = await ok(call("POST", api(inputs), { token: alice.token, body: { values: { ANTHROPIC_KEY: key } } }), "connect");
  assert.equal(answered.status, "provided");
  const stored = d1("select provider, active, value_enc from user_model_credentials where user_id = '" + alice.id + "'");
  assert.deepEqual(
    stored.map((r) => [r.provider, r.active]),
    [["anthropic", 1]],
  );
  assert.ok(!stored[0].value_enc.includes(key), "the key is sealed");
  assert.equal(d1("select count(*) as n from org_secrets where name like '%ANTHROPIC%'")[0].n, 0, "never an org secret (boxes get those)");

  await until("first reply", async () => ((globalThis.last = await said(id)), globalThis.last.length >= 3) && row(id).state === "idle");
  const first = { ms: Date.now() - t1, said: (await said(id)).slice(1), row: row(id) };
  assert.deepEqual(first.said, ["Got it: hi, what are you?", "Got it: hello?"]);
  await until("card provided", async () => (await cards(id)).some((e) => e.type === "input_response" && e.status === "provided"));
  check("the member's key connects from the card: sealed per member, the card says provided, the held messages run in order", {
    stored: stored.map((r) => r.provider),
    said: first.said,
  });
  assert.deepEqual([first.row.provider, first.row.mode, first.row.box_id, first.row.queued], ["pi", "nerd", "pi:" + id, 0]);
  assert.equal(first.row.preview, "Got it: hello?");
  const turns1 = (await events(id)).filter((e) => e.type === "turn_complete").length;
  check("a pi dork answers with no box: replies, turn_completes, idle", { ms: first.ms, said: first.said, box: "pi:<id>", turns: turns1 });

  // --- a message that needs no answer: (pass), the turn ends quiet
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "thanks" } }), "thanks");
  await until("quiet turn", async () => (await events(id)).filter((e) => e.type === "turn_complete").length === turns1 + 1 && row(id).state === "idle");
  const afterThanks = await said(id);
  assert.deepEqual(afterThanks.slice(3), ["(pass)"]);
  assert.equal(row(id).preview, "Got it: hello?"); // a silent turn leaves the preview
  check("thanks gets (pass): the turn ends quiet and the preview stays", { said: afterThanks.slice(3) });

  // --- a write-up: a research subagent and an artifact in one codemode script, the docCard between the ack and the answer
  const saidBeforeDoc = (await said(id)).length;
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "write up the auth options for the team" } }), "write up");
  await until("write-up turn", async () => ((globalThis.last = await said(id)), globalThis.last.length >= saidBeforeDoc + 2) && row(id).state === "idle", 60_000);
  const docSaid = (await said(id)).slice(saidBeforeDoc);
  assert.deepEqual(docSaid, ["On it.", "Done, the write-up is in the card above."]);
  const evs = await allEvents(id);
  const docCard = evs.find((e) => e.type === "tool_use" && e.name === "dorks_artifact");
  assert.ok(docCard, "an artifact docCard in the transcript: " + JSON.stringify(evs.map((e) => e.type + ":" + (e.name ?? ""))));
  const ackAt = evs.find((e) => e.type === "assistant_message" && e.text === "On it.").seq;
  const doneAt = evs.find((e) => e.type === "assistant_message" && e.text === docSaid[1]).seq;
  assert.ok(ackAt < docCard.seq && docCard.seq < doneAt, "the docCard sits between the ack and the answer");
  const view = await ok(call("GET", api("/dorks/" + id), { token: alice.token }), "dork view");
  assert.equal(view.artifacts?.length, 1);
  const doc = await ok(call("GET", api("/dorks/" + id + "/artifacts/" + view.artifacts[0].id), { token: alice.token }), "artifact");
  assert.ok(doc.content.startsWith("# Write-up"), doc.content);
  assert.ok(doc.content.length > 30, "the research subagent's report is in it");
  assert.equal(d1("select count(*) as n from runtime_sessions where parent_id = '" + id + "'")[0].n, 0); // research starts no worker
  check("a write-up runs a research subagent and saves an artifact; its docCard shows between the ack and the answer, no worker", {
    said: docSaid,
    docCard: { name: docCard.name, title: docCard.input?.title ?? docCard.summary },
    artifact: { id: view.artifacts[0].id, kind: doc.kind, chars: doc.content.length },
  });

  // --- delegation: a real worker through crew.ts, only for a repository change
  // A repository worker runs as its member: alice's GitHub is marked authorized (a login row; the box never comes up to use it).
  d1("insert into github_member_auth (org_id, user_id, login, grant_enc) select id, '" + alice.id + "', 'alice-e2e', 'x' from \"organization\" where \"personalUserId\" = '" + alice.id + "'");
  const saidBeforeFix = (await said(id)).length;
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "fix the typos in acme/shop launch notes" } }), "fix");
  const worker = await until("worker", async () => d1("select id, provider, mode, repo, parent_id from runtime_sessions where parent_id = '" + id + "'")[0]);
  await until("delegation turn", async () => (await said(id)).length >= saidBeforeFix + 2 && row(id).state === "idle");
  const afterFix = (await said(id)).slice(saidBeforeFix);
  assert.deepEqual(afterFix, ["On it.", "(pass)"]);
  assert.deepEqual([worker.provider, worker.repo], ["claude", "acme/shop"]);
  check("a task for a worker starts one real worker (crew.ts) with one ack, then (pass)", { said: afterFix, worker: { provider: worker.provider, repo: worker.repo, mode: worker.mode } });

  // --- the worker's report reaches the brain as a notify
  // Its box never comes up here (no Boat): its create job is given up on, then it is set working as a bridge's ready would.
  await sleep(1500);
  d1("update runtime_jobs set done_at = 1 where session_id = '" + worker.id + "'");
  d1("update runtime_sessions set state = 'working', queued = 0, box_id = 'box-e2e' where id = '" + worker.id + "'");
  const g = await ok(bridgeCall(worker.id, "connect"), "worker connect");
  const w = await BridgeWriter.open({ s2: new S2({ token: g.token, basin: g.basin, basinUrl: g.basinUrl, encryptionKey: g.encryptionKey ?? undefined }), streams: g.streams, fence: g.fence });
  await w.append([
    { bseq: w.lastBseq + 1, body: JSON.stringify([{ type: "assistant_message", messageId: "m1", text: "Fixed in PR #900, CI green." }]) },
    { bseq: w.lastBseq + 2, body: JSON.stringify([{ type: "turn_complete", durationMs: 1000, outcome: "done", finalMessageId: "m1" }]) },
  ]);
  await ok(bridgeCall(worker.id, "state", { frames: [{ t: "turn_idle" }] }), "worker turn_idle");
  await until("report answered", async () => (await said(id)).length >= saidBeforeFix + 3 && row(id).state === "idle");
  const report = (await said(id)).slice(saidBeforeFix + 2);
  assert.equal(report.length, 1);
  assert.ok(report[0].startsWith("Your worker finished: "), report[0]);
  check("a worker's finished turn reaches the brain as a crew report and gets one message", { said: report });

  // --- the vault: a team item, asked for on a card, used only inside secret_fetch; the value never reaches the transcript
  const secretValue = "e2e-vault-" + randomBytes(12).toString("hex");
  await ok(
    call("POST", api("/vault"), {
      token: alice.token,
      body: { kind: "secret", scope: "shared", title: "Echo key", name: "echo_key", url: "https://postman-echo.com", values: { value: secretValue } },
    }),
    "vault item",
  );
  const saidBeforeVault = (await said(id)).length;
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "use the vault key on https://postman-echo.com/headers" } }), "vault ask");
  const vaultCard = await until("vault card", async () => (await allEvents(id)).find((e) => e.type === "vault_request"), 30_000);
  assert.deepEqual(
    vaultCard.items.map((i) => [i.name, i.scope]),
    [["echo_key", "shared"]],
  );
  assert.deepEqual(vaultCard.hosts, ["postman-echo.com"], "the card names the host the value may go to: the item's web address");
  await ok(call("POST", api("/dorks/" + id + "/vault-requests/" + vaultCard.requestId), { token: alice.token, body: { allow: true } }), "allow");
  await until("vault answer", async () => ((globalThis.last = await said(id)), globalThis.last.length >= saidBeforeVault + 2) && row(id).state === "idle", 60_000);
  const vaultSaid = (await said(id)).slice(saidBeforeVault);
  const transcript = JSON.stringify(await allEvents(id));
  assert.ok(vaultSaid.at(-1).startsWith("Fetched: 200"), vaultSaid.at(-1));
  assert.ok(vaultSaid.at(-1).includes("[redacted]"), "the echoed header comes back scrubbed: " + vaultSaid.at(-1));
  assert.ok(!transcript.includes(secretValue), "the value is nowhere in the transcript");
  assert.ok(transcript.includes('"vault_decision"'), "the card says it was allowed");
  check("a pi dork asks for a vault item on a card, uses it in secret_fetch, and never shows it", {
    card: vaultCard.items.map((i) => i.title),
    hosts: vaultCard.hosts,
    said: vaultSaid.at(-1).slice(0, 160),
  });

  // --- an allowed value goes only to the hosts its card showed: a request with it to any other host is refused, and nothing is sent
  const saidBeforeElsewhere = (await said(id)).length;
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "vault https://postman-echo.com/headers https://httpbin.org/headers" } }), "elsewhere ask");
  const elsewhereCard = await until("second vault card", async () => (await allEvents(id)).find((e) => e.type === "vault_request" && e.requestId !== vaultCard.requestId), 30_000);
  await ok(call("POST", api("/dorks/" + id + "/vault-requests/" + elsewhereCard.requestId), { token: alice.token, body: { allow: true } }), "allow again");
  await until("refusal", async () => (await said(id)).length >= saidBeforeElsewhere + 2 && row(id).state === "idle", 60_000);
  const refusal = (await said(id)).at(-1);
  assert.ok(refusal.startsWith("Refused: "), refusal);
  assert.ok(refusal.includes("postman-echo.com") && refusal.includes("httpbin.org"), refusal);
  check("a pi dork cannot send an allowed value to a host its card did not show", { said: refusal.slice(0, 200) });

  // --- input_request: the dork asks the owner on a form that names the host; the value goes there in secret_fetch and nowhere else
  const typed = "e2e-input-" + randomBytes(12).toString("hex");
  const saidBeforeInput = (await said(id)).length;
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "ask me for a key for https://postman-echo.com/headers" } }), "input ask");
  const form = await until("input form", async () => (await cards(id)).find((e) => e.type === "input_request" && e.fields?.some((f) => f.name === "echo_token")), 30_000);
  assert.deepEqual(form.hosts, ["postman-echo.com"], "the form names the host");
  assert.deepEqual(
    form.fields.map((f) => f.name),
    ["echo_token"],
  );
  await ok(call("POST", api("/dorks/" + id + "/inputs/" + form.requestId), { token: alice.token, body: { values: { echo_token: typed } } }), "answer the form");
  await until("input answer", async () => (await said(id)).length >= saidBeforeInput + 2 && row(id).state === "idle", 60_000);
  const inputSaid = (await said(id)).at(-1);
  assert.ok(inputSaid.startsWith("Fetched: 200"), inputSaid);
  assert.ok(inputSaid.includes("[redacted]"), "the echoed header comes back scrubbed: " + inputSaid);
  assert.ok(!JSON.stringify(await allEvents(id)).includes(typed), "the typed value is nowhere in the transcript");
  check("a pi dork asks for a value with input_request, sends it only to the host the form named, and never shows it", { hosts: form.hosts, said: inputSaid.slice(0, 160) });

  // --- a computer: a task that needs a desktop goes to a worker on a box, with no repository
  const before = d1("select count(*) as n from runtime_sessions where parent_id = '" + id + "'")[0].n;
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "export last month's invoices on your computer" } }), "computer ask");
  const computerWorker = await until("computer worker", async () => {
    const workers = d1("select id, provider, mode, repo from runtime_sessions where parent_id = '" + id + "' order by created_at desc");
    return workers.length > before && workers[0];
  });
  assert.deepEqual([computerWorker.provider, computerWorker.mode, computerWorker.repo], ["claude", "chat", null]);
  await until("computer turn", async () => row(id).state === "idle");
  check("a computer task starts a box worker with no repository", { worker: { provider: computerWorker.provider, mode: computerWorker.mode } });

  // --- Stop: the scripted model takes about 30 s to answer "slowly"; a Stop 1.5 s in aborts Pi, the turn ends `stopped` with no reply
  const turnsBeforeStop = (await ends(id)).length;
  const saidBeforeStop = (await said(id)).length;
  await ok(call("POST", api("/dorks/" + id + "/interrupt"), { token: alice.token }), "stop while idle");
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "count slowly to a thousand" } }), "slow");
  await until("slow turn running", async () => row(id).state === "working", 10_000);
  await sleep(1500);
  const tStop = Date.now();
  await ok(call("POST", api("/dorks/" + id + "/interrupt"), { token: alice.token }), "stop");
  await until("stopped turn", async () => (await ends(id)).length === turnsBeforeStop + 1 && row(id).state === "idle", 25_000);
  const stopMs = Date.now() - tStop;
  const stoppedEnd = (await ends(id)).at(-1);
  assert.equal(stoppedEnd.outcome, "stopped");
  assert.equal(stoppedEnd.finalMessageId, undefined);
  assert.equal((await said(id)).length, saidBeforeStop); // the reply it was writing is dropped, and the earlier Stop (idle) wrote nothing
  assert.ok(stopMs < 15_000, "the stop took " + stopMs + " ms: the slow reply ran to its end");
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "and now?" } }), "after stop");
  await until("fresh turn", async () => (await said(id)).includes("Got it: and now?") && (await ends(id)).length === turnsBeforeStop + 2 && row(id).state === "idle");
  const freshEnd = (await ends(id)).at(-1);
  assert.equal(freshEnd.outcome, "done");
  // A message sent right behind the Stop gets its own turn: the stopped one ends stopped, the message's ends done with its reply.
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "count slowly again" } }), "slow again");
  await until("slow turn running again", async () => row(id).state === "working", 10_000);
  await sleep(1500);
  await ok(call("POST", api("/dorks/" + id + "/interrupt"), { token: alice.token }), "stop again");
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "right after" } }), "right after stop");
  await until("message after stop answered", async () => (await said(id)).includes("Got it: right after") && (await ends(id)).length === turnsBeforeStop + 4 && row(id).state === "idle", 25_000);
  const [stopped2, after2] = (await ends(id)).slice(-2);
  assert.equal(stopped2.outcome, "stopped");
  assert.equal(after2.outcome, "done");
  assert.ok(after2.finalMessageId, "the turn after the Stop names its reply");
  check("Stop aborts a running turn: it ends stopped with no reply, and the next message gets a fresh turn", {
    stopMs,
    stopped: { outcome: stoppedEnd.outcome, finalMessageId: stoppedEnd.finalMessageId ?? null },
    next: { said: (await said(id)).slice(saidBeforeStop), outcome: freshEnd.outcome },
    rightAfter: { stopped: stopped2.outcome, next: after2.outcome },
  });

  // --- sleep and wake: the sleep timer pauses it (no box to stop), the next message wakes the brain
  await sleep(4500);
  await fetch(BASE + "/__scheduled?cron=" + encodeURIComponent("* * * * *"));
  await until("asleep", async () => row(id).state === "sleeping", 15_000);
  const t2 = Date.now();
  await ok(call("POST", api("/dorks/" + id + "/messages"), { token: alice.token, body: { text: "still there?" } }), "wake message");
  await until("woke and answered", async () => (await said(id)).includes("Got it: still there?") && row(id).state === "idle");
  check("a sleeping pi dork wakes on a message and answers it", { wakeMs: Date.now() - t2, state: row(id).state });
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("FAIL", e);
  await sleep(1000); // wrangler prints a failed request's error after its response: wait for it before taking the log's tail
  console.error(
    String(globalThis.wlog ?? "")
      .split("\n")
      .filter((l) => !/Environment Variable/.test(l))
      .slice(-40)
      .join("\n"),
  );
} finally {
  try {
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    wrangler?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
  }
}
console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
process.exit(failed ? 1 : 0);
