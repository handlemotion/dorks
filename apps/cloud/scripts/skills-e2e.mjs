// Org skills (src/runtime/skills.ts) against REAL GitHub, through the real Worker (wrangler dev --local, started here): resolve a
// public skills repository by URL, by an `npx skills add` command and by a /tree/ URL; install; the bridge's view (configure refs, the
// skill bundle, chunked in D1); update; delete; and the org's deletion clearing them. No Boat, no secrets.
//   node scripts/skills-e2e.mjs [owner/repo, default anthropics/skills]
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const REPO = process.argv[2] ?? "anthropics/skills";
const PORT = Number(process.env.E2E_PORT ?? 8793);
const BASE = `http://localhost:${PORT}`;
const ENV_FILE = ".dev.vars.skills-e2e";
const STATE = `.wrangler/skills-e2e-${randomBytes(4).toString("hex")}`;
const t0 = Date.now();
const log = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, path, { token, body } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://" },
    body: body ? JSON.stringify(body) : undefined,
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
  return { token: res.headers.get("set-auth-token"), email };
}

let wrangler;
try {
  const vars = readFileSync(".dev.vars.example", "utf8")
    .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("base64")}`)
    .replace(/^BETTER_AUTH_URL=.*$/m, `BETTER_AUTH_URL=${BASE}`)
    .replace(/^DEV_PLAN=.*$/m, "DEV_PLAN=teams")
    .replace(/^ORG_SECRETS_KEK=.*$/m, `ORG_SECRETS_KEK=${randomBytes(32).toString("base64")}`)
    .replace(/^S2_.*$/gm, "");
  writeFileSync(ENV_FILE, vars, { mode: 0o600 });
  execFileSync("wrangler", ["d1", "migrations", "apply", "dorks-cloud", "--local", "--persist-to", STATE], { stdio: "ignore" });
  wrangler = spawn("wrangler", ["dev", "--local", "--port", String(PORT), "--persist-to", STATE, "--env-file", ENV_FILE, "--test-scheduled"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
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
    if (i > 150) throw new Error("wrangler dev did not start:\n" + globalThis.wlog.slice(-2000));
    await sleep(200);
  }
  const owner = await signUp("sky");
  const member = await signUp("mo");
  const org = (await ok(call("POST", "/api/auth/organization/create", { token: owner.token, body: { name: "Skills E2E", slug: `sk-e2e-${randomBytes(4).toString("hex")}` } }), "team")).id;
  const inv = await ok(call("POST", "/api/auth/organization/invite-member", { token: owner.token, body: { email: member.email, role: "member", organizationId: org } }), "invite");
  await ok(call("POST", "/api/auth/organization/accept-invitation", { token: member.token, body: { invitationId: inv.id } }), "accept");
  const K = `/v1/orgs/${org}/api/skills`;
  log(`wrangler dev up; Dorks Teams org with an owner and a member`);

  const res = await ok(call("POST", `${K}/resolve`, { token: owner.token, body: { source: `https://github.com/${REPO}` } }), "resolve");
  assert.ok(res.skills.length > 1 && /^[0-9a-f]{40}$/.test(res.sha), JSON.stringify(res).slice(0, 300));
  const biggest = [...res.skills].sort((a, b) => b.bytes - a.bytes)[0];
  const small = [...res.skills].sort((a, b) => a.bytes - b.bytes)[0];
  log(
    `resolve ${REPO} -> ${res.skills.length} skills at ${res.sha.slice(0, 8)} (no GitHub API: smart-HTTP refs + codeload); biggest ${biggest.name} (${biggest.fileCount} files, ${(biggest.bytes / 1e6).toFixed(2)} MB)`,
  );
  const npx = await ok(call("POST", `${K}/resolve`, { token: owner.token, body: { source: `npx skills add ${REPO} --skill ${small.name}` } }), "npx resolve");
  assert.deepEqual(npx.requested, [small.name]);
  const tree = await ok(call("POST", `${K}/resolve`, { token: owner.token, body: { source: `https://github.com/${REPO}/tree/${res.sha}/${small.path}` } }), "tree resolve");
  assert.deepEqual(
    tree.skills.map((s) => s.name),
    [small.name],
  );
  log(`"npx skills add ${REPO} --skill ${small.name}" -> requested [${small.name}]; a /tree/<sha>/${small.path} URL -> just that skill`);
  assert.equal((await call("POST", K, { token: member.token, body: { source: `https://github.com/${REPO}`, skills: [small.name] } })).status, 403);
  assert.equal((await call("POST", `${K}/resolve`, { token: owner.token, body: { source: "https://github.com/handlemotion/no-such-repo-xyz" } })).status, 404);

  const installed = await ok(call("POST", K, { token: owner.token, body: { source: `https://github.com/${REPO}`, skills: [biggest.name, small.name] } }), "install");
  assert.deepEqual(installed.installed.sort(), [biggest.name, small.name].sort());
  const list = await ok(call("GET", K, { token: member.token }), "list (member)");
  assert.deepEqual(list.map((s) => s.name).sort(), [biggest.name, small.name].sort());
  const refs = await ok(call("GET", `/v1/dev/runtime/orgs/${org}/skill-bundle`, { token: owner.token }), "refs");
  const bundle = await ok(call("GET", `/v1/dev/runtime/orgs/${org}/skill-bundle?name=${encodeURIComponent(biggest.name)}`, { token: owner.token }), "bundle");
  const bytes = bundle.files.reduce((n, f) => n + Buffer.from(f.data, "base64").length, 0);
  const view = list.find((s) => s.name === biggest.name);
  assert.equal(bundle.files.length, view.fileCount);
  assert.equal(bytes, view.bytes);
  assert.equal(bundle.digest, refs.find((r) => r.name === biggest.name).digest);
  log(
    `installed both (member 403); configure refs ${JSON.stringify(refs.map((r) => [r.name, r.digest.slice(0, 8)]))}; the bundle of ${biggest.name}: ${bundle.files.length} files, ${bytes} bytes, as listed`,
  );

  assert.deepEqual(await ok(call("POST", `${K}/${encodeURIComponent(small.name)}/update`, { token: owner.token }), "update"), { updated: false });
  await ok(call("DELETE", `${K}/${encodeURIComponent(small.name)}`, { token: owner.token }), "delete");
  assert.deepEqual(
    (await ok(call("GET", K, { token: owner.token }), "list")).map((s) => s.name),
    [biggest.name],
  );
  log(`update at the same commit -> {updated: false}; delete ${small.name} -> one left`);

  await ok(call("POST", "/api/auth/organization/delete", { token: owner.token, body: { organizationId: org } }), "delete org");
  await fetch(`${BASE}/__scheduled?cron=${encodeURIComponent("* * * * *")}`);
  const left = await ok(call("GET", `/v1/dev/runtime/remnants/${org}`, { token: owner.token }), "remnants");
  assert.equal(left.skills, 0, JSON.stringify(left));
  log(`org deleted -> its skills are gone: ${JSON.stringify(left)}`);
  log("skills e2e passed");
} catch (e) {
  console.error(e);
  console.error("--- wrangler log (tail) ---\n" + (globalThis.wlog ?? "").slice(-3000));
  if (process.env.E2E_LOG) writeFileSync(process.env.E2E_LOG, globalThis.wlog ?? "");
  process.exitCode = 1;
} finally {
  wrangler?.kill();
  rmSync(ENV_FILE, { force: true });
  rmSync(STATE, { recursive: true, force: true });
}
