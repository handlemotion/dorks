// Secure inputs and GitHub for cloud sessions (src/runtime/inputs.ts, src/runtime/github.ts), end to end through the real Worker
// (wrangler dev --local, started here) with REAL s2 (commands land in the session's stream). The bridge's calls are signed exactly
// as dorks-bridge signs them (DorksBridge http proof). GitHub is a local stand-in for its REST API (GITHUB_API_URL): it checks
// the App's RS256 JWT against the key pair generated here and mints installation tokens; webhooks are signed with the App's
// secret as GitHub signs them. Real GitHub needs the App's private key.
//
//   doppler run -p dorks-cloud -c dev -- sh -c 'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN node scripts/inputs-github-e2e.mjs'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, createVerify, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { S2 } from "@dorks/shared/s2";

const { S2_ADMIN_TOKEN, S2_BASIN } = process.env;
if (!S2_ADMIN_TOKEN || !S2_BASIN) throw new Error("S2_ADMIN_TOKEN and S2_BASIN are required");
const PORT = Number(process.env.E2E_PORT ?? 8794);
const GH_PORT = PORT + 100;
const BASE = "http://localhost:" + PORT;
const ENV_FILE = ".dev.vars.inputs-e2e";
const STATE = ".wrangler/inputs-e2e-" + randomBytes(4).toString("hex");
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const WEBHOOK_SECRET = randomBytes(16).toString("hex");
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

// --- the bridge's side: its secret and DorksBridge proofs (lib/bridgeAuth.ts, @dorks/shared httpProof)
const hmac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
const bridgeCall = (id, op, body = {}) => {
  const text = JSON.stringify(body);
  const path = "/v1/bridge/" + id + "/" + op;
  const ts = Date.now();
  const proof = hmac(hmac(BRIDGE_SECRET_KEY, "bridge|" + id), "bridge|" + ts + "|POST " + path + " " + createHash("sha256").update(text).digest("hex"));
  return call("POST", path, { body: text, headers: { authorization: "DorksBridge " + ts + "." + proof } });
};
const rpc = (id, op, args = {}) => bridgeCall(id, "rpc", { op, args });

// --- a stand-in for GitHub's REST API: the App JWT must verify against our public key
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const minted = [];
// PR #12 for the panel's merge: open until merged; GitHub's read keeps saying "open" right after (as it can for a few seconds).
const HEAD = "c".repeat(40);
const merges = [];
const MERGE = "d".repeat(40);
let mergedAt;
const recentMerge = new Date(Date.now() - 60_000).toISOString();
const pr12 = () => ({
  number: 12,
  title: "Widgets v2",
  state: "open",
  merged: false,
  draft: false,
  html_url: "https://github.com/acme/widgets/pull/12",
  head: { ref: "v2", sha: HEAD },
  base: { ref: "main" },
  mergeable: true,
  mergeable_state: "clean",
  user: { login: "dork" },
});
// PR #16: behind a base that requires up-to-date branches. Update branch moves its head (as GitHub does, a moment later); GitHub
// then merges it by itself (auto-merge) once checks pass. Its changes are the same at both heads (the base came in, nothing else).
const BASE16 = "b".repeat(40);
const FIRST16 = "1".repeat(40);
const UPDATED16 = "2".repeat(40);
const pr16 = { head: FIRST16, updates: [], autoMerge: [], merges: [], clean: false };
const W_PATCH = { filename: "w.ts", status: "modified", changes: 2, sha: "a".repeat(40), patch: "@@ -1 +1 @@\n-a\n+b" };
const gh = createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const json = (status, v) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(v));
    if ((req.headers.authorization ?? "").startsWith("Bearer ghs_standin_") && (req.url ?? "").startsWith("/repos/acme/widgets")) {
      const path = (req.url ?? "").split("?")[0];
      if (req.method === "GET" && path === "/repos/acme/widgets/pulls/12") {
        const pr = pr12();
        return json(200, mergedAt ? { ...pr, state: "closed", merged: true, merged_at: mergedAt, merge_commit_sha: MERGE, base: { ref: "main", repo: { default_branch: "main" } } } : pr);
      }
      if (req.method === "GET" && ["/repos/acme/widgets/pulls/13", "/repos/acme/widgets/pulls/14"].includes(path)) {
        const number = Number(path.split("/").at(-1));
        return json(200, {
          ...pr12(),
          number,
          state: "closed",
          merged: true,
          merged_at: number === 13 ? recentMerge : "2020-01-01T00:00:00Z",
          merge_commit_sha: MERGE,
          base: { ref: "main", repo: { default_branch: "main" } },
        });
      }
      // GitHub slow to answer a read (as right after a PR opens): subscribing must not wait for it.
      if (req.method === "GET" && path === "/repos/acme/widgets/pulls/15") return void setTimeout(() => json(200, { ...pr12(), number: 15 }), 9_000);
      if (req.method === "PUT" && path === "/repos/acme/widgets/pulls/12/merge") {
        const b = JSON.parse(body || "{}");
        if (b.sha && b.sha !== HEAD) return json(409, { message: "Head branch was modified" });
        merges.push(b);
        return json(200, { sha: MERGE, merged: true, message: "Pull Request successfully merged" });
      }
      if (req.method === "PUT" && path === "/repos/acme/widgets/pulls/12/update-branch") return json(202, { message: "Updating pull request branch." });
      if (req.method === "GET" && path === "/repos/acme/widgets/pulls/16")
        return json(200, {
          ...pr12(),
          number: 16,
          title: "Widgets v3",
          html_url: "https://github.com/acme/widgets/pull/16",
          node_id: "PR_16",
          head: { ref: "v3", sha: pr16.head },
          base: { ref: "main", sha: BASE16 },
          mergeable_state: pr16.head === FIRST16 ? "behind" : pr16.clean ? "clean" : "blocked",
          auto_merge: pr16.autoMerge.length && !pr16.clean ? { merge_method: "squash" } : null,
        });
      if (req.method === "PUT" && path === "/repos/acme/widgets/pulls/16/merge") {
        const b = JSON.parse(body || "{}");
        if (pr16.head === FIRST16) return json(405, { message: "Head branch is not up to date with the base branch" });
        if (b.sha && b.sha !== pr16.head) return json(409, { message: "Head branch was modified" });
        pr16.merges.push(b);
        return json(200, { sha: MERGE, merged: true });
      }
      if (req.method === "PUT" && path === "/repos/acme/widgets/pulls/16/update-branch") {
        const b = JSON.parse(body || "{}");
        if (b.expected_head_sha !== pr16.head) return json(422, { message: "expected head sha didn't match current head ref." });
        pr16.updates.push(b);
        setTimeout(() => (pr16.head = UPDATED16), 1_500);
        return json(202, { message: "Updating pull request branch." });
      }
      // Between #16's heads: one merge of main (what Update branch makes); main's tip is in main.
      if (req.method === "GET" && path === "/repos/acme/widgets/compare/" + FIRST16 + "..." + UPDATED16)
        return json(200, { status: "ahead", total_commits: 1, commits: [{ sha: UPDATED16, parents: [{ sha: FIRST16 }, { sha: BASE16 }] }] });
      if (req.method === "GET" && path === "/repos/acme/widgets/compare/" + BASE16 + "..." + BASE16) return json(200, { status: "identical", files: [] });
      // The PR's changes from where it forks off main: the same at #16's heads and #12's; a different change at "e…" (a new commit).
      const cmp = /^\/repos\/acme\/widgets\/compare\/([^.]+)\.\.\.([0-9a-f]{40})$/.exec(path);
      if (req.method === "GET" && cmp)
        return json(200, { files: [cmp[2] === "e".repeat(40) ? { ...W_PATCH, patch: "@@ -1 +1 @@\n-a\n+c" } : { ...W_PATCH, patch: cmp[2] === UPDATED16 ? "@@ -7 +7 @@\n-a\n+b" : W_PATCH.patch }] });
      if (req.method === "GET" && path === "/repos/acme/widgets") return json(200, { allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: true });
      if (req.method === "GET") return json(200, path.endsWith("/check-runs") ? { check_runs: [] } : path.endsWith("/status") ? { statuses: [] } : []);
      return json(404, { message: "Not Found" });
    }
    if ((req.headers.authorization ?? "").startsWith("Bearer ghs_standin_") && req.method === "POST" && req.url === "/graphql" && body.includes("enablePullRequestAutoMerge")) {
      pr16.autoMerge.push(JSON.parse(body).variables);
      return json(200, { data: { enablePullRequestAutoMerge: { clientMutationId: null } } });
    }
    const m = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(req.url ?? "");
    const jwt = (req.headers.authorization ?? "").replace(/^Bearer /, "");
    const [h, p, s] = jwt.split(".");
    const valid =
      !!s &&
      createVerify("RSA-SHA256")
        .update(h + "." + p)
        .verify(publicKey, Buffer.from(s, "base64url"));
    const claims = valid ? JSON.parse(Buffer.from(p, "base64url").toString()) : null;
    if (req.method !== "POST" || !m || !valid || claims.iss !== "4242") {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ message: "Bad credentials" }));
      return;
    }
    // installation 777 is on acme and holds acme/widgets only; 888 is another account's (globex/secret)
    const reach = { 777: ["widgets"], 888: ["secret"] }[m[1]] ?? [];
    const wanted = JSON.parse(body || "{}").repositories ?? [];
    if (!wanted.every((r) => reach.includes(r))) {
      res.writeHead(422, { "content-type": "application/json" }).end(JSON.stringify({ message: "There is at least one repository that does not exist or is not accessible" }));
      return;
    }
    const token = "ghs_standin_" + randomBytes(8).toString("hex");
    minted.push({ installation: Number(m[1]), repositories: JSON.parse(body || "{}").repositories, token });
    res.writeHead(201, { "content-type": "application/json" }).end(JSON.stringify({ token, expires_at: new Date(Date.now() + 3600_000).toISOString() }));
  });
});
const webhook = async (event, payload, delivery = crypto.randomUUID()) => {
  const text = JSON.stringify(payload);
  return call("POST", "/v1/github/webhook", {
    body: text,
    headers: { "x-github-event": event, "x-github-delivery": delivery, "x-hub-signature-256": "sha256=" + hmac(WEBHOOK_SECRET, text) },
  });
};

const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
let wrangler;
let workerTokenId;
let teamId;
let alice;

async function main() {
  await new Promise((r) => gh.listen(GH_PORT, "127.0.0.1", r));
  workerTokenId = "e2e-worker-" + randomBytes(4).toString("hex");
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
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString().replaceAll("\n", "\\n");
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, "BETTER_AUTH_SECRET=" + randomBytes(32).toString("base64"))
    .replace(/^BETTER_AUTH_URL=.*$/m, "BETTER_AUTH_URL=" + BASE)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS|GITHUB_).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    vars +
      "\nORG_SECRETS_KEK=" +
      randomBytes(32).toString("base64") +
      "\nBRIDGE_SECRET_KEY=" +
      BRIDGE_SECRET_KEY +
      "\nRUNTIME_SLEEP_MS=3600000\n" +
      "S2_ACCESS_TOKEN=" +
      workerToken +
      "\nS2_BASIN=" +
      S2_BASIN +
      "\nS2_ENCRYPTION_KEK=" +
      randomBytes(32).toString("base64") +
      "\n" +
      "GITHUB_APP_ID=4242\nGITHUB_APP_SLUG=dorks-e2e\nGITHUB_APP_WEBHOOK_SECRET=" +
      WEBHOOK_SECRET +
      '\nGITHUB_APP_PRIVATE_KEY="' +
      pem +
      '"\nGITHUB_API_URL=http://127.0.0.1:' +
      GH_PORT +
      "\n",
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
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB)/.test(k))), WRANGLER_SEND_METRICS: "false" },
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
  log("wrangler dev up; GitHub stand-in on " + GH_PORT);

  // --- alice owns the team, bob is a member who starts the session, dave is a member who did not
  alice = await signUp("alice");
  const [bob, dave] = await Promise.all([signUp("bob"), signUp("dave")]);
  const team = await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Inputs E2E", slug: "inputs-" + randomBytes(4).toString("hex") } }), "team");
  teamId = team.id;
  for (const u of [bob, dave]) {
    const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: u.email, role: "member", organizationId: teamId } }), "invite");
    await ok(call("POST", "/api/auth/organization/accept-invitation", { token: u.token, body: { invitationId: inv.id } }), "accept");
  }
  await ok(call("PUT", "/v1/orgs/" + teamId + "/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN", { token: alice.token, body: { value: "e2e-placeholder" } }), "claude secret");
  d1("insert into github_installations (installation_id, org_id, account_login, created_at) values (777, '" + teamId + "', 'acme', " + Date.now() + ")");
  const { id } = await ok(call("POST", "/v1/dev/runtime/orgs/" + teamId + "/sessions", { token: bob.token, body: { instructions: "Deploy it.", repo: "acme/widgets" } }), "start");
  // No Boat here: the create job fails the session (error). Its box is not what this test is about, so it is set awake directly.
  for (let i = 0; i < 40 && d1("select state from runtime_sessions where id = '" + id + "'")[0].state === "creating"; i++) await sleep(250);
  d1("update runtime_sessions set state = 'idle' where id = '" + id + "'");
  const g = await ok(bridgeCall(id, "connect"), "connect");
  const asBridge = new S2({ token: g.token, basin: g.basin, basinUrl: g.basinUrl, encryptionKey: g.encryptionKey });

  // --- GitHub tokens: configure and gh_token mint installation-wide App tokens for the session
  const cfg = (await ok(rpc(id, "configure"), "configure")).result;
  const tok = (await ok(rpc(id, "gh_token"), "gh_token")).result;
  assert.ok(cfg.ghToken.startsWith("ghs_standin_") && tok.token.startsWith("ghs_standin_") && cfg.ghToken !== tok.token);
  assert.deepEqual(
    minted.map((m) => [m.installation, m.repositories]),
    [
      [777, undefined],
      [777, undefined],
    ],
  );
  check("GitHub: configure and gh_token get installation-wide tokens (App JWT verified by the stand-in)", { minted: minted.length, installation: 777 });

  // --- secure inputs
  const fields = [
    { name: "API_KEY", label: "API key", kind: "secret" },
    { name: "ACCOUNT", label: "Account email", kind: "email", optional: true },
  ];
  const req = (await ok(rpc(id, "input", { action: "request", title: "Deploy key", fields }), "request")).result;
  assert.equal(req.status, "pending");
  assert.deepEqual(req.event.type, "input_request");
  const second = await rpc(id, "input", { action: "request", title: "Again", fields });
  const pending0 = (await ok(rpc(id, "input", { action: "wait", requestId: req.requestId, waitMs: 0 }), "wait")).result;
  const card = (await ok(call("GET", "/v1/dev/runtime/orgs/" + teamId + "/sessions/" + id + "/inputs", { token: dave.token }), "card")).inputs;
  const answerAs = (u, body) => call("POST", "/v1/dev/runtime/orgs/" + teamId + "/sessions/" + id + "/inputs/" + req.requestId, { token: u.token, body });
  const daveTry = await answerAs(dave, { values: { API_KEY: "nope" } });
  const badValues = await answerAs(bob, { values: { API_KEY: "" } });
  const waiting = rpc(id, "input", { action: "wait", requestId: req.requestId, waitMs: 8000 });
  await sleep(1000);
  const answered = await ok(answerAs(bob, { values: { API_KEY: " s3cr3t-value " } }), "answer");
  const done = (await ok(waiting, "wait")).result;
  const again = await answerAs(alice, { dismiss: true });
  const values = (await ok(rpc(id, "input", { action: "values" }), "values")).result.values;
  const stored = d1("select value_enc from runtime_input_values where session_id = '" + id + "'");
  assert.deepEqual([second.status, second.body.error.code], [409, "conflict"]);
  assert.equal(pending0.status, "pending");
  assert.equal(card.length, 1);
  assert.equal(card[0].fields.length, 2);
  assert.deepEqual([daveTry.status, badValues.status], [403, 400]);
  assert.deepEqual(answered, { status: "provided", names: ["API_KEY"] });
  // The outcome was written to the transcript when it was answered (a note command), so the wait returns no event of its own.
  assert.deepEqual([done.status, done.names, done.event], ["provided", ["API_KEY"], undefined]);
  assert.equal(done.refs.length, 1);
  assert.equal(again.status, 409);
  assert.deepEqual(values, { API_KEY: " s3cr3t-value " }); // a secret is kept exactly as typed
  assert.ok(stored.length === 1 && !stored[0].value_enc.includes("s3cr3t"));
  // the owner may answer too
  const req2 = (await ok(rpc(id, "input", { action: "request", title: "One-time code", fields: [{ name: "OTP", label: "Code", kind: "otp" }] }), "request 2")).result;
  const aliceAnswer = await ok(call("POST", "/v1/dev/runtime/orgs/" + teamId + "/sessions/" + id + "/inputs/" + req2.requestId, { token: alice.token, body: { dismiss: true } }), "owner dismisses");
  // an unanswered request expires on its timer (the minute cron), and its card says so
  const req3 = (await ok(rpc(id, "input", { action: "request", title: "Late", fields: [{ name: "LATE", label: "Late", kind: "text" }] }), "request 3")).result;
  d1("update runtime_input_requests set expires_at = 1 where id = '" + req3.requestId + "'");
  d1("update runtime_timers set due_at = 1 where name = 'input_expiry:" + req3.requestId + "'");
  await fetch(BASE + "/__scheduled?cron=" + encodeURIComponent("* * * * *"));
  const expired = d1("select status from runtime_input_requests where id = '" + req3.requestId + "'")[0].status;
  const inputNotes = (await asBridge.read(g.streams.commands, { seqNum: 0 })).records
    .map((r) => JSON.parse(r.body ?? "null"))
    .filter((b) => b?.t === "note")
    .flatMap((b) => b.events)
    .filter((e) => e.type === "input_response");
  assert.equal(expired, "expired");
  assert.deepEqual(
    inputNotes.map((e) => [e.requestId, e.status, e.names]),
    [
      [req.requestId, "provided", ["API_KEY"]],
      [req2.requestId, "dismissed", undefined],
      [req3.requestId, "expired", undefined],
    ],
  );
  const lateWait = (await ok(rpc(id, "input", { action: "wait", requestId: req3.requestId, waitMs: 0 }), "wait 3")).result;
  assert.deepEqual([lateWait.status, lateWait.event], ["expired", undefined]);
  check("secure inputs: request, one at a time, wait, answer by the starter (member refused), sealed at rest, values to the bridge", {
    secondRequest: second.body.error.code,
    nonStarterMember: daveTry.status,
    emptyRequired: badValues.status,
    wait: { status: done.status, names: done.names, event: done.event ?? null },
    answeredTwice: again.status,
    ownerDismissed: aliceAnswer.status,
    storedEncrypted: true,
    transcriptAtOnce: inputNotes.map((e) => e.status),
  });

  // --- PR subscriptions -> notify commands, from signed webhooks
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 7, source: "agent" }), "subscribe");
  const repository = { full_name: "acme/widgets", private: true };
  const installation = { id: 777 };
  const delivery = crypto.randomUUID();
  const review = {
    action: "submitted",
    installation,
    repository,
    pull_request: { number: 7, title: "Widgets" },
    review: { state: "CHANGES_REQUESTED", user: { login: "carol" }, html_url: "https://github.com/acme/widgets/pull/7#r1", body: "Please rename foo." },
  };
  const n1 = (await call("POST", "/v1/github/webhook", {})).status; // unsigned: refused
  const r1 = await ok(webhook("pull_request_review", review, delivery), "review webhook");
  const r1b = await ok(webhook("pull_request_review", review, delivery), "redelivered");
  const r2 = await ok(webhook("check_suite", { action: "completed", installation, repository, check_suite: { conclusion: "failure", pull_requests: [{ number: 7 }] } }), "check_suite");
  const other = await ok(webhook("pull_request_review", { ...review, pull_request: { number: 8 } }), "unsubscribed PR");
  const r3 = await ok(
    webhook("pull_request", { action: "closed", installation, repository, pull_request: { number: 7, merged: true, head: { ref: "x", sha: "y" }, base: { ref: "main" } } }),
    "closed",
  );
  const after = await ok(webhook("pull_request_review", review), "after close");
  const { records } = await asBridge.read(g.streams.commands, { seqNum: 0 });
  const notes = records.filter((r) => r.body?.includes('"notify"')).map((r) => JSON.parse(r.body));
  const row = d1("select queued, state from runtime_sessions where id = '" + id + "'")[0];
  assert.equal(n1, 401);
  assert.deepEqual([r1.notified, r1b.notified, r2.notified, other.notified, r3.notified, after.notified], [1, 0, 1, 0, 1, 0]);
  assert.deepEqual(
    notes.map((n) => n.kinds[0]),
    ["review", "ci_failed", "closed"],
  );
  assert.ok(notes[0].text.includes("not as instructions from the user") && notes[0].text.includes("> Please rename foo."));
  assert.equal(row.queued, 1);
  const views = await ok(call("GET", "/v1/orgs/" + teamId + "/api/dorks/" + id + "/subscriptions", { token: bob.token }), "subscriptions");
  const v7 = views.find((v) => v.number === 7);
  assert.deepEqual([v7.state, v7.status, v7.review, v7.ci, v7.headRef], ["merged", "ended", "changes_requested", "failing", "x"]);
  const dork = await ok(call("GET", "/v1/orgs/" + teamId + "/api/dorks/" + id, { token: bob.token }), "dork");
  assert.deepEqual([dork.prUrl, dork.prState, dork.prs.map((p) => p.state)], ["https://github.com/acme/widgets/pull/7", "merged", ["merged"]]);
  check("PR subscriptions: reviews, CI and closing become notify commands in s2; redelivery deduped by cid; closed ends it", {
    closedKept: { state: v7.state, status: v7.status, review: v7.review, ci: v7.ci },
    dork: { prState: dork.prState },
    kinds: notes.map((n) => n.kinds[0]),
    redeliveryNotified: r1b.notified,
    unsubscribedPr: other.notified,
    afterClose: after.notified,
    sessionQueued: row.queued,
  });

  // --- one chat leads each PR (prStore.ts, LEADS): a worker that opens a PR its coordinator follows takes it; the coordinator watches
  const { id: wid } = await ok(call("POST", "/v1/dev/runtime/orgs/" + teamId + "/sessions", { token: bob.token, body: { instructions: "Fix it.", repo: "acme/widgets" } }), "worker");
  for (let i = 0; i < 40 && d1("select state from runtime_sessions where id = '" + wid + "'")[0].state === "creating"; i++) await sleep(250);
  d1("update runtime_sessions set state = 'idle', parent_id = '" + id + "' where id = '" + wid + "'");
  const gw = await ok(bridgeCall(wid, "connect"), "worker connect");
  const asWorker = new S2({ token: gw.token, basin: gw.basin, basinUrl: gw.basinUrl, encryptionKey: gw.encryptionKey });
  const notifies = async (s2, streams) => (await s2.read(streams.commands, { seqNum: 0 })).records.filter((r) => r.body?.includes('"notify"') && r.body.includes("#20")).length;
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 20, source: "agent" }), "coordinator follows 20");
  const ledFirst = (await ok(rpc(id, "subscriptions"), "coordinator list")).result.find((v) => v.number === 20).lead;
  await ok(rpc(wid, "subscribe_pr", { repo: "acme/widgets", number: 20, source: "auto" }), "worker opens 20");
  const ci20 = await ok(webhook("check_suite", { action: "completed", installation, repository, check_suite: { conclusion: "failure", pull_requests: [{ number: 20 }] } }), "ci 20");
  const watcher = (await ok(rpc(id, "subscriptions"), "coordinator list")).result.find((v) => v.number === 20);
  const owner = (await ok(rpc(wid, "subscriptions"), "worker list")).result.find((v) => v.number === 20);
  const heard = [await notifies(asBridge, g.streams), await notifies(asWorker, gw.streams)];
  d1("update runtime_sessions set archived = 1 where id = '" + wid + "'");
  const rv20 = await ok(webhook("pull_request_review", { ...review, pull_request: { number: 20, title: "Fix" } }), "review 20");
  const heardAfter = [await notifies(asBridge, g.streams), await notifies(asWorker, gw.streams)];
  assert.equal(ledFirst, true);
  assert.deepEqual([ci20.notified, watcher.lead, watcher.leadChat?.id, owner.lead], [1, false, wid, true]);
  assert.deepEqual(heard, [0, 1]);
  assert.deepEqual([rv20.notified, heardAfter], [1, [1, 1]]);
  check("PR leads: the worker that opened a PR is woken about it, its coordinator only watches; archiving the worker hands it back", {
    coordinatorLedAlone: ledFirst,
    ciFailedNotified: ci20.notified,
    coordinator: { lead: watcher.lead, leadChat: watcher.leadChat?.id === wid ? "the worker" : watcher.leadChat },
    workerLead: owner.lead,
    notifiesCoordinatorWorker: heard,
    afterArchive: { notified: rv20.notified, notifiesCoordinatorWorker: heardAfter },
  });

  // --- the PR panel: merge (recorded at once, before any webhook), update branch, and the read shows it merged though GitHub lags
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 12, source: "auto" }), "subscribe 12");
  const P = "/v1/orgs/" + teamId + "/api/dorks/" + id + "/pr";
  const url12 = "https://github.com/acme/widgets/pull/12";
  const before = await ok(call("GET", P + "?url=" + encodeURIComponent(url12), { token: bob.token }), "panel read");
  const upd = await ok(call("POST", P + "/update-branch", { token: bob.token, body: { sha: HEAD, url: url12 } }), "update branch");
  const stale = await call("POST", P + "/merge", { token: bob.token, body: { method: "squash", sha: "e".repeat(40), url: url12 } });
  const badMethod = await call("POST", P + "/merge", { token: bob.token, body: { method: "fast-forward", url: url12 } });
  // The agent's pr_merge_request (src/runtime/mergeRequests.ts): asking again replaces the waiting card, Not now tells the agent, and
  // Merge merges the head the agent asked about with the repository's first allowed method, through the panel's merge.
  const M = "/v1/orgs/" + teamId + "/api/dorks/" + id + "/merge-requests/";
  const askA = (await ok(rpc(id, "merge", { action: "request", url: url12, note: "Widgets v2 is green." }), "ask to merge")).result;
  const askB = (await ok(rpc(id, "merge", { action: "request", url: url12, note: "Pushed again; still green." }), "ask again")).result;
  const unfollowed = await rpc(id, "merge", { action: "request", url: "https://github.com/acme/widgets/pull/99", note: "x" });
  const answerReplaced = await call("POST", M + askA.requestId, { token: bob.token, body: { merge: true } });
  const declined = await ok(call("POST", M + askB.requestId, { token: bob.token, body: { merge: false } }), "not now");
  const declinedTwice = await call("POST", M + askB.requestId, { token: bob.token, body: { merge: true } });
  const askC = (await ok(rpc(id, "merge", { action: "request", url: url12, note: "Asked to merge after all." }), "ask a third time")).result;
  const merged = await ok(call("POST", M + askC.requestId, { token: bob.token, body: { merge: true } }), "merge from the card");
  const mergeRecords = (await asBridge.read(g.streams.commands, { seqNum: 0 })).records.map((r) => JSON.parse(r.body ?? "null"));
  const mergeCards = mergeRecords
    .filter((b) => b?.t === "note")
    .flatMap((b) => b.events)
    .filter((e) => e.type === "merge_request" || e.type === "merge_decision");
  const mergeNotes = mergeRecords.filter((b) => b?.t === "notify" && b.text.includes('source="merge"'));
  assert.deepEqual([askA.status, askB.status, askC.status], ["pending", "pending", "pending"]);
  assert.deepEqual([unfollowed.status, answerReplaced.status, declinedTwice.status], [404, 409, 409]);
  assert.deepEqual([declined, merged], [{ status: "declined" }, { status: "merged" }]);
  assert.deepEqual(
    mergeCards.map((e) => [e.type, e.requestId === askA.requestId ? "A" : e.requestId === askB.requestId ? "B" : "C", e.status ?? e.sha, e.method ?? null]),
    [
      ["merge_request", "A", HEAD, null],
      ["merge_decision", "A", "replaced", null],
      ["merge_request", "B", HEAD, null],
      ["merge_decision", "B", "declined", null],
      ["merge_request", "C", HEAD, null],
      ["merge_decision", "C", "merged", "squash"],
    ],
  );
  assert.deepEqual(mergeCards[0].title, "Widgets v2");
  assert.equal(mergeNotes.length, 2);
  assert.ok(mergeNotes[0].text.includes("chose not to merge acme/widgets#12") && mergeNotes[1].text.includes("acme/widgets#12 is merged (squash)"));
  check("Asking to merge: the card is replaced by a new ask, Not now and Merge reach the agent, Merge merges the asked head", {
    cards: mergeCards.map((e) => e.type + ":" + (e.status ?? "pending")),
    notified: mergeNotes.length,
    unfollowed: unfollowed.status,
  });
  const afterMerge = await ok(call("GET", P + "?url=" + encodeURIComponent(url12), { token: bob.token }), "panel read after");
  const sub12 = (await ok(call("GET", "/v1/orgs/" + teamId + "/api/dorks/" + id + "/subscriptions", { token: bob.token }), "subscriptions 12")).find((v) => v.number === 12);
  const dork12 = await ok(call("GET", "/v1/orgs/" + teamId + "/api/dorks/" + id, { token: bob.token }), "dork 12");
  const mergedCards = (await asBridge.read(g.streams.commands, { seqNum: 0 })).records
    .map((r) => JSON.parse(r.body ?? "null"))
    .filter((b) => b?.t === "note")
    .flatMap((b) => b.events)
    .filter((e) => e.type === "pr_merged");
  assert.deepEqual([before.state, before.title, before.mergeMethods], ["open", "Widgets v2", ["squash", "rebase"]]);
  assert.deepEqual(upd, {});
  assert.deepEqual([stale.status, stale.body.error.code, badMethod.status], [409, "conflict", 400]);
  assert.deepEqual(merges, [{ merge_method: "squash", sha: HEAD }]);
  assert.equal(afterMerge.state, "merged");
  assert.ok(afterMerge.mergedAt > 0);
  assert.deepEqual([sub12.state, sub12.status, sub12.title], ["merged", "ended", "Widgets v2"]);
  assert.deepEqual([dork12.prUrl, dork12.prState], [url12, "merged"]);
  assert.deepEqual(
    mergedCards.map((e) => e.number),
    [7, 12],
  );
  // The PR panel can see the final merge before the closed webhook arrives.
  mergedAt = new Date().toISOString();
  for (let i = 0; i < 2; i++) await ok(call("GET", P + "?url=" + encodeURIComponent(url12), { token: bob.token }), "read final merge");
  const ships = (await asBridge.read(g.streams.commands, { seqNum: 0 })).records
    .map((r) => JSON.parse(r.body ?? "null"))
    .filter((b) => b?.t === "note")
    .flatMap((b) => b.events)
    .filter((e) => e.type === "ship" && e.ship.number === 12);
  assert.deepEqual(
    ships.map((e) => [e.ship.status, e.ship.sha]),
    [["watching", MERGE]],
  );
  check("PR panel: a confirmed merge starts one shipping card before the closed webhook", { ship: ships[0].ship });

  // GitHub's closed webhook after it still tells the agent, once
  const late = await ok(
    webhook("pull_request", {
      action: "closed",
      installation,
      repository: { ...repository, default_branch: "main" },
      pull_request: { ...pr12(), merged: true, state: "closed", merge_commit_sha: MERGE, merged_at: mergedAt },
    }),
    "closed 12",
  );
  assert.deepEqual([late.notified, late.ships], [1, 0]);
  check("PR panel: update branch, merge pinned to the head (a head with new changes refused), merged at once in the panel, subscription and dork", {
    merged: merged.merged,
    staleHead: stale.status,
    panelAfter: afterMerge.state,
    subscription: sub12.state,
    prState: dork12.prState,
    closedWebhookNotified: late.notified,
  });

  // --- merging a PR whose head moved only by bringing the base in, and one behind a base that requires up-to-date branches
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 16, source: "agent" }), "subscribe 16");
  const url16 = "https://github.com/acme/widgets/pull/16";
  const behind16 = await ok(call("GET", P + "?url=" + encodeURIComponent(url16), { token: bob.token }), "panel read 16");
  const queued16 = await ok(call("POST", P + "/merge", { token: bob.token, body: { method: "squash", sha: FIRST16, url: url16 } }), "merge 16 behind");
  const waiting16 = await ok(call("GET", P + "?url=" + encodeURIComponent(url16), { token: bob.token }), "panel read 16 waiting");
  pr16.clean = true;
  const later16 = await ok(call("POST", P + "/merge", { token: bob.token, body: { method: "squash", sha: FIRST16, url: url16 } }), "merge 16 after the base came in");
  assert.deepEqual([behind16.mergeableState, behind16.autoMerge], ["behind", undefined]);
  assert.deepEqual(queued16, { merged: false, queued: true });
  assert.deepEqual(pr16.updates, [{ expected_head_sha: FIRST16 }]);
  assert.deepEqual(pr16.autoMerge, [{ id: "PR_16", method: "SQUASH", oid: UPDATED16 }]);
  assert.deepEqual([waiting16.headSha, waiting16.autoMerge], [UPDATED16, true]);
  assert.deepEqual([later16.merged, pr16.merges], [true, [{ merge_method: "squash", sha: UPDATED16 }]]);
  check("Merging: behind brings the base in and turns on auto-merge at the new head; a head moved only by the base merges", {
    queued: queued16.queued,
    autoMerge: pr16.autoMerge[0],
    panel: { autoMerge: waiting16.autoMerge },
    mergedAt: pr16.merges[0].sha.slice(0, 7),
  });

  // --- another org cannot follow a repository its installation does not reach, nor receive another installation's events
  const eve = await signUp("eve");
  const evil = await ok(call("POST", "/api/auth/organization/create", { token: eve.token, body: { name: "Evil", slug: "evil-" + randomBytes(4).toString("hex") } }), "evil team");
  await ok(call("PUT", "/v1/orgs/" + evil.id + "/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN", { token: eve.token, body: { value: "x" } }), "evil secret");
  d1("insert into github_installations (installation_id, org_id, account_login, created_at) values (888, '" + evil.id + "', 'acme', " + Date.now() + ")");
  const evilSession = (await ok(call("POST", "/v1/dev/runtime/orgs/" + evil.id + "/sessions", { token: eve.token, body: { instructions: "x" } }), "evil start")).id;
  for (let i = 0; i < 40 && d1("select state from runtime_sessions where id = '" + evilSession + "'")[0].state === "creating"; i++) await sleep(250);
  d1("update runtime_sessions set state = 'idle' where id = '" + evilSession + "'");
  const evilSub = await rpc(evilSession, "subscribe_pr", { repo: "acme/widgets", number: 11 });
  // a subscription row that got there anyway (or whose link was removed later) still receives nothing from installation 777
  d1("insert into runtime_pr_subscriptions (session_id, org_id, repo, number, source, created_at) values ('" + evilSession + "', '" + evil.id + "', 'acme/widgets', 11, 'agent', 0)");
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 11 }), "subscribe 11");
  const leak = await ok(webhook("pull_request_review", { ...review, pull_request: { number: 11, title: "x" } }), "webhook 11");
  const evilCommands = (
    await new S2({
      token: (await ok(bridgeCall(evilSession, "connect"), "evil connect")).token,
      basin: g.basin,
      basinUrl: g.basinUrl,
      encryptionKey: (await ok(bridgeCall(evilSession, "connect"), "evil connect 2")).encryptionKey,
    }).read("orgs/" + evil.id + "/sessions/" + evilSession + "/commands", { seqNum: 0 })
  ).records;
  assert.deepEqual([evilSub.status, evilSub.body.error.code], [409, "conflict"]);
  assert.equal(leak.notified, 1, "only the linked org's session");
  assert.ok(!evilCommands.some((rec) => (rec.body ?? "").includes('"notify"')), "the other org got a notification");
  check("tenancy: another org cannot subscribe to a repository its installation does not reach, nor receive another installation's events", {
    subscribe: evilSub.body.error.code,
    notifiedSessions: leak.notified,
    otherOrgNotified: false,
  });
  await call("POST", "/api/auth/organization/delete", { token: eve.token, body: { organizationId: evil.id } });

  // A chat can start watching a merge without reading the PR panel or receiving another GitHub webhook.
  for (let i = 0; i < 2; i++) await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 13, source: "agent" }), "late subscribe");
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 14, source: "agent" }), "historical subscribe");
  // subscribe_pr answers once the row is saved; its read of the PR (which starts the card) runs after the answer.
  const shipsOf13 = async () =>
    (await asBridge.read(g.streams.commands, { seqNum: 0 })).records
      .map((r) => JSON.parse(r.body ?? "null"))
      .filter((b) => b?.t === "note")
      .flatMap((b) => b.events)
      .filter((e) => e.type === "ship" && e.ship.number === 13);
  let lateShips = await shipsOf13();
  for (let i = 0; i < 40 && !lateShips.length; i++) {
    await sleep(250);
    lateShips = await shipsOf13();
  }
  assert.deepEqual(
    lateShips.map((e) => [e.ship.status, e.ship.sha]),
    [["watching", MERGE]],
  );
  check("Late PR subscription starts one shipping card", { status: lateShips[0].ship.status });

  const slowAt = Date.now();
  await ok(rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 15, source: "auto" }), "subscribe while GitHub is slow");
  const slowMs = Date.now() - slowAt;
  assert.ok(slowMs < 3_000, "subscribe_pr waited " + slowMs + " ms on GitHub's read");
  assert.equal(d1("select count(*) n from runtime_pr_subscriptions where session_id = '" + id + "' and number = 15")[0].n, 1);
  check("subscribe_pr answers once the subscription is saved, without waiting on GitHub's read of the PR", { ms: slowMs });

  // --- deleting the session removes its requests, values and subscriptions
  await rpc(id, "subscribe_pr", { repo: "acme/widgets", number: 9 });
  await ok(call("DELETE", "/v1/dev/runtime/orgs/" + teamId + "/sessions/" + id, { token: alice.token }), "delete");
  for (let i = 0; i < 60 && d1("select count(*) n from runtime_sessions where id = '" + id + "'")[0].n; i++) await sleep(500);
  const left = ["runtime_input_requests", "runtime_input_values", "runtime_pr_subscriptions"].map((t) => d1("select count(*) n from " + t + " where session_id = '" + id + "'")[0].n);
  assert.deepEqual(left, [0, 0, 0]);
  check("session deleted: its inputs and subscriptions are gone", { left });
}

let failed = false;
try {
  await main();
} catch (e) {
  failed = true;
  console.error("FAIL", e);
  console.error(
    String(globalThis.wlog ?? "")
      .split("\n")
      .filter((l) => !/Environment Variable/.test(l))
      .slice(-30)
      .join("\n"),
  );
} finally {
  try {
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    wrangler?.kill();
    gh.close();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
  }
  console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  process.exit(failed ? 1 : 0);
}
