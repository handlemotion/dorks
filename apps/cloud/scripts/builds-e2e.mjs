// Builds for cloud orgs (src/runtime/builds.ts, buildRuns.ts, buildAgent.ts) end to end against REAL Boat, REAL s2, REAL Claude and the
// REAL bridge (handlemotion/dorks infra/bridge, S2Transport), through the real Worker (wrangler dev --local, started here), on a Dorks
// Teams org (its own Boat key). It checks: roles (a member lists, an admin edits); a trial run (setup output in the D1 log, no secret
// given to a trial); an image run (a Boat saved snapshot from the base, a build-time secret given to the setup and redacted in the
// log); a session started on the build (POST /api/dorks with buildId) whose real sandbox has what the setup made; the bridge's
// configure carrying the build's variables to the agent; the agent drafting a change through the bridge's `build` op (machine_get,
// machine_draft, machine_submit), an admin approving it, the agent told, and the approved spec built; a cancel deleting the run's
// sandbox; deleting the build deleting its image at Boat; the org's deletion leaving nothing. A few cents. Never prints a secret.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs E2E_PORT=8795 node scripts/builds-e2e.mjs'
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SessionReader } from "../src/realtime/reader.ts";
import { S2 } from "../src/realtime/s2.ts";

const { S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_ORG = "", BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI } = process.env;
for (const [k, v] of Object.entries({ S2_ADMIN_TOKEN, S2_BASIN, BOAT_API_KEY, BOAT_SNAPSHOT, CLAUDE_CODE_OAUTH_TOKEN, BRIDGE_CLI })) if (!v) throw new Error(`${k} is required`);
const PORT = Number(process.env.E2E_PORT ?? 8795);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.builds-e2e";
const STATE = `.wrangler/builds-e2e-${randomBytes(4).toString("hex")}`;
const BRIDGE_SECRET_KEY = randomBytes(32).toString("base64");
const MODEL = process.env.E2E_MODEL ?? "sonnet";
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, detail) => (results.push({ name, ...detail }), log(`PASS ${name} ${JSON.stringify(detail)}`));

async function call(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const ok = async (p, what) => {
  const r = await p;
  assert.ok(r.status >= 200 && r.status < 300, `${what}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
async function signUp(name) {
  const email = `${name}-${randomBytes(4).toString("hex")}@e2e.test`;
  const res = await fetch(BASE + "/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", "expo-origin": "dorks://" },
    body: JSON.stringify({ email, password: "e2e-password-123", name }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  return { token: res.headers.get("set-auth-token"), id: (await res.json()).user.id, email };
}
const waitFor = async (what, fn, ms = 120_000, every = 1000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(every)) {
    const v = await fn();
    if (v) return v;
  }
  throw new Error(`timed out waiting for ${what}`);
};

const boatHeaders = { authorization: `Bearer ${BOAT_API_KEY}`, "content-type": "application/json", ...(BOAT_ORG ? { "x-boat-org": BOAT_ORG } : {}) };
const boat = async (method, path, body) => {
  // Boat asks a delete to name its target again (X-Ascii-Confirm-Delete).
  const confirm = method === "DELETE" ? { "x-ascii-confirm-delete": decodeURIComponent(path.split("/").pop()) } : {};
  const res = await fetch(`https://boat.dev/api/v1${path}`, { method, headers: { ...boatHeaders, ...confirm }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};
const sandboxState = async (id) => {
  const r = await boat("GET", `/sandboxes/${id}`);
  return r.status === 404 ? 404 : (r.body?.sandbox?.state ?? `HTTP ${r.status}`);
};
const boatSandboxes = new Set();
const boatImages = new Set();

const admin = new S2({ token: S2_ADMIN_TOKEN, basin: S2_BASIN });
let wrangler;
let workerTokenId;
let teamId;
let alice;
const bridges = [];
const bridgeLogs = [];
const home = mkdtempSync(join(tmpdir(), "builds-e2e-home-"));
const bstate = mkdtempSync(join(tmpdir(), "builds-e2e-state-"));
const secretOf = (id) => createHmac("sha256", BRIDGE_SECRET_KEY).update(`bridge|${id}`).digest("hex");

function startBridge(id) {
  const child = spawn(process.execPath, [resolve(BRIDGE_CLI)], {
    env: {
      PATH: process.env.PATH,
      HOME: home,
      DORK_ID: id,
      BRIDGE_SECRET: secretOf(id),
      DORKS_TRANSPORT: "s2",
      DORKS_WORKER_URL: BASE,
      DORKS_STATE_DIR: bstate,
      DORKS_SOCK_DIR: bstate,
      DORKS_WORKDIR: join(home, "work"),
      DORKS_CLAUDE_ARGS: `--model ${MODEL}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => bridgeLogs.push(`[bridge] ${d}`));
  child.stderr.on("data", (d) => bridgeLogs.push(`[bridge] ${d}`));
  bridges.push(child);
  return child;
}

async function main() {
  workerTokenId = `e2e-worker-${randomBytes(4).toString("hex")}`;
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
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^(BOAT_|S2_|ORG_SECRETS_KEK|BRIDGE_SECRET_KEY|RUNTIME_SLEEP_MS).*$/gm, "");
  writeFileSync(
    ENV_FILE,
    `${vars}\nORG_SECRETS_KEK=${randomBytes(32).toString("base64")}\nBRIDGE_SECRET_KEY=${BRIDGE_SECRET_KEY}\nRUNTIME_SLEEP_MS=3600000\n` +
      `S2_ACCESS_TOKEN=${workerToken}\nS2_BASIN=${S2_BASIN}\nS2_ENCRYPTION_KEK=${randomBytes(32).toString("base64")}\n`,
    { mode: 0o600 },
  );
  if (
    await fetch(BASE + "/").then(
      () => true,
      () => false,
    )
  )
    throw new Error(`port ${PORT} is in use`);
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BOAT_|S2_|CLAUDE|GITHUB)/.test(k))), WRANGLER_SEND_METRICS: "false" },
  });
  globalThis.wlog = "";
  wrangler.stdout.on("data", (d) => (globalThis.wlog += d));
  wrangler.stderr.on("data", (d) => (globalThis.wlog += d));
  await waitFor(
    "wrangler dev",
    () =>
      fetch(BASE + "/").then(
        (r) => r.ok,
        () => false,
      ),
    60_000,
    300,
  );
  log(`wrangler dev up on ${BASE} (real s2, real Boat, real Claude ${MODEL})`);

  // --- a Dorks Teams org: alice owner, bob member ---
  alice = await signUp("alice");
  const bob = await signUp("bob");
  teamId = (await ok(call("POST", "/api/auth/organization/create", { token: alice.token, body: { name: "Builds E2E", slug: `builds-${randomBytes(4).toString("hex")}` } }), "team")).id;
  const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: alice.token, body: { email: bob.email, role: "member", organizationId: teamId } }), "invite");
  await ok(call("POST", "/api/auth/organization/accept-invitation", { token: bob.token, body: { invitationId: inv.id } }), "accept");
  for (const [name, value] of Object.entries({ BOAT_API_KEY, BOAT_SNAPSHOT, ...(BOAT_ORG ? { BOAT_ORG } : {}), CLAUDE_CODE_OAUTH_TOKEN }))
    await ok(call("PUT", `/v1/orgs/${teamId}/runtime/secrets/${name}`, { token: alice.token, body: { value } }), `secret ${name}`);
  const B = `/v1/orgs/${teamId}/api/builds`;

  // --- a build: a tiny setup, a plain build-time variable, a build-time secret, a runtime-only variable ---
  const secret = `bt-${randomBytes(10).toString("hex")}`;
  const greeting = `hello-${randomBytes(3).toString("hex")}`;
  const setupScript = [
    "set -e",
    'echo "setup as $(whoami) in $(pwd)"',
    'echo "$GREETING" > /home/user/build-marker',
    "mkdir -p /home/user/.local/bin && printf '#!/bin/sh\\necho build-tool-ok\\n' > /home/user/.local/bin/build-tool && chmod +x /home/user/.local/bin/build-tool",
    'echo "secret seen: ${BUILD_SECRET:-none}"',
  ].join("\n");
  const memberCreate = (await call("POST", B, { token: bob.token, body: { name: "Web", setupScript } })).status;
  const { id: buildId } = await ok(call("POST", B, { token: alice.token, body: { name: "Web", setupScript, machineType: "default" } }), "create build");
  await ok(call("PUT", `${B}/${buildId}/vars/GREETING`, { token: alice.token, body: { value: greeting, buildTime: true } }), "var GREETING");
  await ok(call("PUT", `${B}/${buildId}/vars/BUILD_SECRET`, { token: alice.token, body: { value: secret, secret: true, buildTime: true } }), "var BUILD_SECRET");
  await ok(call("PUT", `${B}/${buildId}/vars/RUNTIME_ONLY`, { token: alice.token, body: { value: "runtime-value-42" } }), "var RUNTIME_ONLY");
  const memberVar = (await call("PUT", `${B}/${buildId}/vars/X`, { token: bob.token, body: { value: "x" } })).status;
  const memberRun = (await call("POST", `${B}/${buildId}/runs`, { token: bob.token, body: { kind: "trial" } })).status;
  const listed = await ok(call("GET", B, { token: bob.token }), "member lists");
  const v0 = listed[0];
  assert.deepEqual([memberCreate, memberVar, memberRun], [403, 403, 403]);
  assert.equal(listed.length, 1);
  assert.deepEqual(
    v0.vars.map((v) => [v.name, v.secret, v.buildTime, v.value ?? null]),
    [
      ["BUILD_SECRET", true, true, null],
      ["GREETING", false, true, greeting],
      ["RUNTIME_ONLY", false, false, "runtime-value-42"],
    ],
  );
  assert.equal(JSON.stringify(listed).includes(secret), false);
  const noImage = await call("POST", `/v1/orgs/${teamId}/api/dorks`, { token: bob.token, body: { message: "hi", buildId } });
  assert.equal(noImage.status, 412);
  check("roles and the BuildView: member lists (secret by name only), member cannot edit or run; a session on an unbuilt build is refused", {
    member: { create: memberCreate, setVar: memberVar, run: memberRun, list: listed.length },
    vars: v0.vars.map((v) => `${v.name}${v.secret ? " (secret)" : ""}${v.buildTime ? " build-time" : ""}`),
    approved: v0.approved,
    image: v0.image,
    sessionOnUnbuilt: [noImage.status, noImage.body.error.message],
  });

  const runTo = async (runId, ms = 15 * 60_000) =>
    waitFor(
      `run ${runId.slice(0, 8)}`,
      async () => {
        const runs = await ok(call("GET", `${B}/${buildId}/runs`, { token: bob.token }), "runs");
        const r = runs.find((x) => x.id === runId);
        return r && !["queued", "running"].includes(r.status) ? r : null;
      },
      ms,
      3000,
    );
  // A build's run sandboxes, by their label at Boat (dorks-run = sha256 of org and build; the API never shows sandbox ids).
  const sandboxOf = async (of = buildId) => {
    const label = createHash("sha256").update(`build-run\n${teamId}\n${of}`).digest("hex");
    const r = await boat("GET", `/sandboxes?${new URLSearchParams({ label: `dorks-run=${label}`, limit: "200" })}`);
    return (r.body?.sandboxes ?? []).filter((s) => s.labels?.["dorks-run"] === label && s.state !== "cancelled").map((s) => s.id);
  };

  // --- a trial run: the setup in a throwaway sandbox from the base; no secret for a trial ---
  const trial = await ok(call("POST", `${B}/${buildId}/runs`, { token: alice.token, body: { kind: "trial" } }), "trial");
  const conflict = (await call("POST", `${B}/${buildId}/runs`, { token: alice.token, body: { kind: "image" } })).status;
  for (const id of await sandboxOf()) boatSandboxes.add(id);
  const trialDone = await runTo(trial.id);
  const trialLog = await ok(call("GET", `${B}/${buildId}/runs/${trial.id}/log`, { token: bob.token }), "trial log");
  assert.equal(trialDone.status, "succeeded", JSON.stringify(trialDone));
  assert.equal(conflict, 409);
  assert.match(trialLog.text, /secret seen: none/);
  assert.match(trialLog.text, /== done/);
  assert.equal((await ok(call("GET", `${B}/${buildId}`, { token: bob.token }), "build")).image, null);
  check("trial run: setup ran in a Boat sandbox from the base snapshot, log in D1, no secret given, nothing saved", {
    status: trialDone.status,
    seconds: Math.round((trialDone.finishedAt - trialDone.createdAt) / 1000),
    secondRunWhileRunning: conflict,
    log: trialLog.text.trim().split("\n"),
  });

  // --- the image run: saved snapshot; the build-time secret reaches the setup and is redacted in the log ---
  const image = await ok(call("POST", `${B}/${buildId}/runs`, { token: alice.token, body: { kind: "image" } }), "image run");
  const steps = new Set();
  const imageDone = await waitFor(
    "the image run",
    async () => {
      const b = await ok(call("GET", `${B}/${buildId}`, { token: bob.token }), "build");
      if (b.activeRun?.step) steps.add(b.activeRun.step);
      for (const id of await sandboxOf()) boatSandboxes.add(id);
      return b.activeRun ? null : b.lastRun;
    },
    20 * 60_000,
    2000,
  );
  const imageLog = await ok(call("GET", `${B}/${buildId}/runs/${image.id}/log`, { token: bob.token }), "image log");
  const built = await ok(call("GET", `${B}/${buildId}`, { token: bob.token }), "build");
  assert.equal(imageDone.status, "succeeded", JSON.stringify(imageDone));
  assert.ok(built.image?.name, "the build has an image");
  boatImages.add(built.image.name);
  assert.equal(imageLog.text.includes(secret), false, "the secret is redacted");
  assert.match(imageLog.text, /secret seen: \[redacted\]/);
  const snap = await boat("GET", `/saved-snapshots/${built.image.name}`);
  assert.equal(snap.body?.snapshot?.status, "ready");
  check("image run: a Boat saved snapshot layered on the base; the build-time secret was given and redacted in the log", {
    status: imageDone.status,
    stepsSeen: [...steps],
    seconds: Math.round((imageDone.finishedAt - imageDone.createdAt) / 1000),
    image: { ...built.image, boat: snap.body.snapshot.status },
    logLine: imageLog.text.split("\n").find((l) => l.startsWith("secret seen")),
    runSandboxesLeft: await Promise.all([...boatSandboxes].map(sandboxState)),
  });

  // --- default, then a session on the build: its real sandbox starts from the image ---
  await ok(call("PUT", `${B}/${buildId}/default`, { token: alice.token, body: {} }), "default");
  const { id: sessionId } = await ok(
    call("POST", `/v1/orgs/${teamId}/api/dorks`, { token: bob.token, body: { message: "Run the shell command: printenv GREETING RUNTIME_ONLY  and reply with its output only.", buildId } }),
    "session on the build",
  );
  const row = async () => (await ok(call("GET", `/v1/dev/runtime/orgs/${teamId}/sessions/${sessionId}`, { token: alice.token }), "session")).session;
  const boxId = String(await waitFor("the session's box", async () => (await row()).box_id, 5 * 60_000));
  boatSandboxes.add(boxId);
  await waitFor("the box ready", async () => ["ready", "idle", "running"].includes(await sandboxState(boxId)), 5 * 60_000, 3000);
  const inBox = await boat("POST", `/sandboxes/${boxId}/commands`, {
    command: "cat /home/user/build-marker; /home/user/.local/bin/build-tool; ls /tmp/dorks-build 2>&1 | head -1",
    timeoutSeconds: 60,
  });
  const sandboxInfo = (await boat("GET", `/sandboxes/${boxId}`)).body?.sandbox ?? {};
  const view = await ok(call("GET", `/v1/orgs/${teamId}/api/dorks/${sessionId}`, { token: bob.token }), "dork");
  const out = String(inBox.body?.stdout ?? "");
  assert.equal(view.buildId, buildId);
  assert.ok(out.includes(greeting), `marker in the box: ${out}`);
  assert.ok(out.includes("build-tool-ok"), out);
  check("a session started on the build (POST /api/dorks {buildId}) runs in a real Boat sandbox from the build's image", {
    session: sessionId.slice(0, 8),
    box: boxId,
    boxFrom: sandboxInfo.from ?? sandboxInfo.snapshot ?? sandboxInfo.source ?? "(not shown by Boat)",
    inTheBox: out.trim().split("\n"),
    dorkView: { buildId: view.buildId === buildId },
  });

  // --- the real bridge for that session: configure carries the build's variables; the agent drafts through the build op ---
  const stop = new AbortController();
  const items = [];
  const reader = new SessionReader({ grant: () => ok(call("POST", `/v1/realtime/orgs/${teamId}/sessions/${sessionId}/read-token`, { token: bob.token }), "read token") });
  const readDone = (async () => {
    for await (const item of reader.items(stop.signal)) items.push(item);
  })();
  const events = () => items.filter((i) => i.kind === "event").flatMap((i) => JSON.parse(i.body));
  const assistantText = () =>
    events()
      .filter((e) => e.type === "assistant_message")
      .map((e) => e.text.trim());
  startBridge(sessionId);
  await waitFor("the first answer", () => assistantText().some((t) => t.includes(greeting)), 240_000);
  const firstAnswer = assistantText().find((t) => t.includes(greeting));
  assert.ok(firstAnswer.includes("runtime-value-42"), firstAnswer);
  check("configure gave the agent the build's variables (a build-time one and a runtime-only one)", { answer: firstAnswer });
  await waitFor("idle", async () => (await row()).state === "idle", 120_000);

  const drafted = `drafted-${randomBytes(3).toString("hex")}`;
  await ok(
    call("POST", `/v1/orgs/${teamId}/api/dorks/${sessionId}/messages`, {
      token: bob.token,
      body: {
        text:
          "This box starts from a build. Use your dorks machine tools (search for them if they are deferred): first machine_get, then machine_draft " +
          `with setupScript set to exactly the current setup script plus one new last line: echo ${drafted}  ; then machine_submit with the note "adds a line". ` +
          "Do not run a trial. Reply with the single word submitted when done.",
      },
    }),
    "draft prompt",
  );
  const pending = await waitFor(
    "the submitted draft",
    async () => (await ok(call("GET", `${B}/${buildId}`, { token: alice.token }), "build")).drafts.find((d) => d.status === "submitted"),
    300_000,
    3000,
  );
  const tools = events()
    .filter((e) => e.type === "tool_use" || e.type === "tool_call")
    .map((e) => e.name ?? e.tool)
    .filter((n) => /machine_/.test(n ?? ""));
  assert.ok(pending.spec.setupScript.trim().endsWith(`echo ${drafted}`), pending.spec.setupScript);
  assert.equal(pending.dorkId, sessionId);
  const bobApprove = (await call("POST", `${B}/${buildId}/drafts/${pending.id}/approve`, { token: bob.token, body: { reviewed: pending.updatedAt } })).status;
  const staleApprove = (await call("POST", `${B}/${buildId}/drafts/${pending.id}/approve`, { token: alice.token, body: { reviewed: pending.updatedAt - 1 } })).status;
  const approved = await ok(call("POST", `${B}/${buildId}/drafts/${pending.id}/approve`, { token: alice.token, body: { reviewed: pending.updatedAt } }), "approve");
  assert.deepEqual([bobApprove, staleApprove], [403, 409]);
  assert.equal(approved.run?.kind, "image");
  const told = await waitFor(
    "the agent told of the approval",
    () => {
      const cmds = items.filter((i) => i.kind === "command").map((i) => i.body);
      return cmds.find((b) => b.includes("approved your machine draft"));
    },
    60_000,
  );
  const rebuilt = await runTo(approved.run.id, 20 * 60_000);
  const rebuiltLog = await ok(call("GET", `${B}/${buildId}/runs/${approved.run.id}/log`, { token: bob.token }), "rebuilt log");
  const after = await ok(call("GET", `${B}/${buildId}`, { token: bob.token }), "build");
  assert.equal(rebuilt.status, "succeeded", JSON.stringify(rebuilt));
  assert.ok(rebuiltLog.text.includes(drafted));
  assert.equal(after.image.stale, false);
  assert.equal(after.setupScript, pending.spec.setupScript);
  check("the agent drafted through the bridge's build op; member 403, a stale review 409; the admin approved, the agent was told, the approved spec was imaged", {
    agentTools: [...new Set(tools)],
    draft: { status: pending.status, note: pending.note, lastLine: pending.spec.setupScript.trim().split("\n").at(-1) },
    approve: { member: bobApprove, staleReview: staleApprove, run: approved.run.kind, missing: approved.missing },
    toldTheAgent: JSON.parse(told).t,
    rebuild: { status: rebuilt.status, logHasDraftedLine: true, rev: after.rev, imageStale: after.image.stale },
  });
  stop.abort();
  for (const b of bridges) b.kill("SIGKILL");
  await Promise.allSettled([readDone]);

  // --- a cancel: the run's sandbox goes ---
  const { id: slowId } = await ok(call("POST", B, { token: alice.token, body: { name: "Slow", setupScript: "echo started; sleep 600" } }), "slow build");
  const slow = await ok(call("POST", `${B}/${slowId}/runs`, { token: alice.token, body: { kind: "trial" } }), "slow trial");
  await waitFor("the slow setup to start", async () => (await ok(call("GET", `${B}/${slowId}/runs/${slow.id}/log`, { token: alice.token }), "slow log")).text.includes("started"), 5 * 60_000, 2000);
  const slowBoxes = await sandboxOf(slowId);
  for (const id of slowBoxes) boatSandboxes.add(id);
  await ok(call("POST", `${B}/${slowId}/runs/${slow.id}/cancel`, { token: alice.token }), "cancel");
  const gone = await waitFor(
    "the cancelled run's sandbox gone",
    async () => {
      const states = await Promise.all(slowBoxes.map(sandboxState));
      return states.every((s) => s === 404 || s === "cancelled" || s === "deleted") ? states : null;
    },
    120_000,
    2000,
  );
  const cancelled = (await ok(call("GET", `${B}/${slowId}/runs`, { token: alice.token }), "slow runs"))[0];
  assert.equal(cancelled.status, "cancelled");
  check("cancel: the run is cancelled and its Boat sandbox deleted", { status: cancelled.status, sandboxes: slowBoxes.length, boat: gone });

  // --- delete the build: its image is deleted at Boat; sessions on it keep their box ---
  await ok(call("DELETE", `${B}/${buildId}`, { token: alice.token }), "delete build");
  const imageGone = await waitFor("the image gone at Boat", async () => ((await boat("GET", `/saved-snapshots/${built.image.name}`)).status === 404 ? 404 : null), 120_000, 2000);
  boatImages.delete(built.image.name);
  const listAfter = await ok(call("GET", B, { token: bob.token }), "list");
  check("build deleted: its saved snapshot is gone at Boat", { image: built.image.name, boat: imageGone, builds: listAfter.map((b) => b.name) });

  // --- the org's deletion: sessions, builds, runs and images all go ---
  await ok(call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }), "delete team");
  const remnants = await waitFor(
    "the org's runtime gone",
    async () => {
      await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
      const r = await ok(call("GET", `/v1/dev/runtime/remnants/${teamId}`, { token: alice.token }), "remnants");
      return r.sessions === 0 && r.builds === 0 && r.buildRuns === 0 && r.buildImages === 0 && r.deletion === 0 ? r : null;
    },
    180_000,
    3000,
  );
  const boxes = await Promise.all([...boatSandboxes].map(async (id) => [id, await sandboxState(id)]));
  teamId = null;
  check("team deleted: nothing left of its runtime or builds", { remnants, sandboxes: Object.fromEntries(boxes) });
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
      .slice(-60)
      .join("\n"),
  );
  console.error(bridgeLogs.join("").split("\n").slice(-40).join("\n"));
} finally {
  try {
    for (const b of bridges) b.kill("SIGKILL");
    for (const id of boatSandboxes) await boat("DELETE", `/sandboxes/${id}`).catch(() => {});
    for (const name of boatImages) await boat("DELETE", `/saved-snapshots/${name}`).catch(() => {});
    if (teamId && alice) await call("POST", "/api/auth/organization/delete", { token: alice.token, body: { organizationId: teamId } }).catch(() => {});
    if (workerTokenId) await admin.revokeToken(workerTokenId).catch(() => {});
  } finally {
    wrangler?.kill();
    rmSync(ENV_FILE, { force: true });
    rmSync(STATE, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
    rmSync(bstate, { recursive: true, force: true });
  }
  if (process.env.E2E_LOG) writeFileSync(process.env.E2E_LOG, String(globalThis.wlog ?? "") + "\n--- bridge ---\n" + bridgeLogs.join(""));
  console.log(JSON.stringify({ ok: !failed, seconds: (Date.now() - t0) / 1000, results }, null, 2));
  process.exit(failed ? 1 : 0);
}
