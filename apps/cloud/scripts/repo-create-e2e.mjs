// repo_create (src/github/repoCreate.ts, crew.ts repoCreate) through a running "wrangler dev --local" and the GitHub stand-in
// (scripts/fake-github.mjs): a team's coordinator is asked to create a repository as its member. The member authorizes their GitHub
// account (the user token), the installation is linked, a coordinator session is seeded, and the bridge's `crew` op runs repo_create:
// first without `confirmed` (nothing created), then confirmed (the member's token creates it, it is added to a "selected" installation,
// and seeded), then with the App lacking Administration (permission_missing, with what the owner approves). Same Worker settings as
// scripts/github-connect-e2e.mjs, plus GITHUB_E2E_STATE (its --persist-to directory) and BRIDGE_SECRET_KEY.
//
//   node scripts/repo-create-e2e.mjs [base URL, default http://127.0.0.1:8787]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { fakeGithub } from "./fake-github.mjs";

const BASE = (process.argv[2] ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const GH = "http://127.0.0.1:8832";
const STATE = process.env.GITHUB_E2E_STATE;
assert.ok(STATE && process.env.BRIDGE_SECRET_KEY, "set GITHUB_E2E_STATE and BRIDGE_SECRET_KEY");
const check = (what, detail) => console.log(`ok  ${what}${detail ? " " + JSON.stringify(detail) : ""}`);
const d1 = (sql) => execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", STATE, "--command", sql], { stdio: "ignore" });

const { server, state } = fakeGithub({ cloud: BASE });
await new Promise((r) => server.listen(8832, "127.0.0.1", r));
try {
  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(BASE + path, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}), "expo-origin": "dorks://" },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, body: await res.json().catch(() => null) };
  };
  const browse = async (url, form) => {
    for (let hop = 0; hop < 10; hop++) {
      const res = await fetch(url, form ? { method: "POST", body: new URLSearchParams(form), redirect: "manual" } : { redirect: "manual" });
      form = undefined;
      const loc = res.headers.get("location");
      if (res.status === 302 && loc) {
        if (!loc.startsWith(BASE) && !loc.startsWith(GH)) return { landed: loc };
        url = loc;
        continue;
      }
      return { status: res.status, url, html: await res.text() };
    }
    throw new Error("too many redirects");
  };
  const hidden = (html, name) => html.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1]?.replaceAll("&#61;", "=") ?? "";

  const su = await call("POST", "/api/auth/sign-up/email", { body: { email: `alice-${crypto.randomUUID().slice(0, 8)}@smoke.test`, password: "smoke-password-123", name: "alice" } });
  assert.equal(su.status, 200, JSON.stringify(su.body));
  const alice = su.headers.get("set-auth-token");
  const aliceCookie = su.headers.get("set-cookie")?.split(";")[0];
  const aliceId = (await call("GET", "/api/auth/get-session", { token: alice })).body.user.id;
  const org = (await call("POST", "/api/auth/organization/create", { token: alice, body: { name: "Acme", slug: `acme-${crypto.randomUUID().slice(0, 8)}` } })).body.id;

  // The App installed on acme (only acme/api), then the member's own GitHub authorization (their user token).
  const { body: inst } = await call("POST", `/v1/orgs/${org}/api/github/install`, { token: alice, body: {} });
  const page = await browse(inst.url);
  const ask = await browse(`${GH}/apps/dorks-agents/installations`, { state: hidden(page.html, "state"), repo: "acme/api" });
  await browse(`${GH}/login/oauth/authorize`, { state: hidden(ask.html, "state") });
  const { body: auth } = await call("POST", `/v1/orgs/${org}/api/github/authorize`, { token: alice, body: {} });
  const authorizePage = await browse(auth.url);
  const code = await fetch(`${GH}/login/oauth/authorize`, {
    method: "POST",
    body: new URLSearchParams({ state: hidden(authorizePage.html, "state"), challenge: hidden(authorizePage.html, "challenge") }),
    redirect: "manual",
  }).then((r) => r.headers.get("location"));
  assert.equal((await fetch(code, { headers: { cookie: aliceCookie } })).status, 200);
  d1(`insert into github_installations (installation_id, org_id, account_login, account_type, created_at) values (4712, '${org}', 'ada', 'User', 0)`);
  check("the App is installed on acme and ada, and the member authorized their GitHub account", { member: (await call("GET", `/v1/orgs/${org}/api/github`, { token: alice })).body.memberAccount });

  const id = crypto.randomUUID();
  d1(
    `insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, created_at, last_activity_at, account_user_id, created_by) values ('${id}', '${org}', 'Coordinator', 'nerd', null, null, 'idle', 0, 0, '${aliceId}', '${aliceId}')`,
  );
  const crew = async (args, status = 200) => {
    const path = `/v1/bridge/${id}/rpc`;
    const text = JSON.stringify({ op: "crew", args: { tool: "repo_create", args } });
    const ts = Date.now();
    const secret = createHmac("sha256", process.env.BRIDGE_SECRET_KEY).update(`bridge|${id}`).digest("hex");
    const proof = createHmac("sha256", secret)
      .update(`bridge|${ts}|POST ${path} ${createHash("sha256").update(text).digest("hex")}`)
      .digest("hex");
    const res = await fetch(BASE + path, { method: "POST", body: text, headers: { authorization: `DorksBridge ${ts}.${proof}` } });
    const out = await res.text();
    assert.equal(res.status, status, out);
    return JSON.parse(out).result;
  };

  // 1. Asked first: nothing is created without confirmed.
  const plan = await crew({ name: "shop", owner: "acme" });
  assert.deepEqual([plan.status, plan.repo, plan.private], ["needs_confirmation", "acme/shop", true]);
  assert.deepEqual(state.created, []);
  check("without confirmed: the card text names acme/shop, private; GitHub saw no create", { message: plan.message });

  // 2. Confirmed, on an installation of selected repositories: created with the member's token, added to the installation, seeded.
  state.selection = "selected";
  const made = await crew({ name: "shop", owner: "acme", description: "A shop", confirmed: true });
  assert.deepEqual([made.status, made.repo, made.private, made.app, made.seeded], ["created", "acme/shop", true, "yes", ["README.md", ".gitignore"]]);
  assert.deepEqual(
    state.created.map((r) => [r.full_name, r.private, r.auto_init]),
    [["acme/shop", true, true]],
  );
  assert.ok(state.repos.includes("acme/shop") && "acme/shop:.gitignore" in state.contents);
  check("confirmed: created as the member, added to the selected installation, README and .gitignore seeded", { made });

  // 3. A personal repository (the member's own login) goes to /user/repos.
  const mine = await crew({ name: "notes", private: false, confirmed: true });
  assert.deepEqual([mine.status, mine.repo, mine.private], ["created", "ada/notes", false]);
  assert.ok(state.asked.includes("POST /user/repos") && state.asked.includes("POST /orgs/acme/repos"));
  const again = await crew({ name: "shop", owner: "acme", confirmed: true });
  assert.equal(again.status, "exists");
  check("the member's own login uses /user/repos; an existing name is reported", { mine: mine.repo, again: again.status });

  // 4. Without Administration on the App, GitHub refuses and the owner is told what to approve.
  state.administration = false;
  const refused = await crew({ name: "later", owner: "acme", confirmed: true });
  assert.equal(refused.status, "permission_missing");
  assert.match(refused.message, /Administration/);
  assert.equal(state.created.length, 2);
  check("without the Administration permission: permission_missing with the steps for the owner", { message: refused.message });
} finally {
  server.close();
}
console.log("all ok");
