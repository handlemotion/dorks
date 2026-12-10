// Connecting GitHub to a cloud org, the whole round trip, against a running "wrangler dev --local" and the GitHub stand-in
// (scripts/fake-github.mjs, started here on 127.0.0.1:8832): install link -> GitHub's install page -> /v1/github/setup -> OAuth ->
// /v1/github/callback -> back where the member started (a site page by redirect, the desktop by its dorks://github link), then the
// org's connection (account, manage URL), its repositories, and a change made in the installation's settings, read at once with
// ?fresh=1. Needs DEV=1, DEV_PASSWORD_SIGNIN=1, DEV_PLAN=teams, ORG_SECRETS_KEK and the stand-in App:
//
//   GITHUB_APP_ID=4242  GITHUB_APP_SLUG=dorks-agents  GITHUB_APP_CLIENT_ID=Iv1.standin  GITHUB_APP_CLIENT_SECRET=<any>
//   GITHUB_APP_PRIVATE_KEY="<a throwaway RSA key, PEM>"  GITHUB_API_URL=http://127.0.0.1:8832  GITHUB_WEB_URL=http://127.0.0.1:8832
//
//   node scripts/github-connect-e2e.mjs [base URL, default http://127.0.0.1:8787]
//   Set GITHUB_E2E_STATE to the local Worker's --persist-to directory and BRIDGE_SECRET_KEY to its throwaway key to verify bridge credentials.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGithub } from "./fake-github.mjs";

const BASE = (process.argv[2] ?? "http://127.0.0.1:8787").replace(/\/$/, "");
const GH = "http://127.0.0.1:8832";
const check = (what, detail) => console.log(`ok  ${what}${detail ? " " + JSON.stringify(detail) : ""}`);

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
  const signUp = async (name) => {
    const r = await call("POST", "/api/auth/sign-up/email", { body: { email: `${name}-${crypto.randomUUID().slice(0, 8)}@smoke.test`, password: "smoke-password-123", name } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { token: r.headers.get("set-auth-token"), cookie: r.headers.get("set-cookie")?.split(";")[0] };
  };
  // A browser following redirects by hand, posting the stand-in's forms as a person would; stops at the first page off GitHub.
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

  const { token: alice, cookie: aliceCookie } = await signUp("alice");
  const { token: bob, cookie: bobCookie } = await signUp("bob");
  const team = await call("POST", "/api/auth/organization/create", { token: alice, body: { name: "Acme", slug: `acme-${crypto.randomUUID().slice(0, 8)}` } });
  const org = team.body.id;
  const before = await call("GET", `/v1/orgs/${org}/api/github`, { token: alice });
  assert.deepEqual([before.status, before.body.configured, before.body.app, before.body.installations], [200, true, "dorks-agents", []]);
  const reposBefore = await call("GET", `/v1/orgs/${org}/api/github/repos`, { token: alice });
  assert.equal(reposBefore.body.auth.state, "not_connected");
  check("before: the org has no installation, its repositories are not_connected (through the app's /api path)");

  // A member who is not in the org, and an outside return target.
  assert.equal((await call("POST", `/v1/orgs/${org}/api/github/install`, { token: bob, body: {} })).status, 404);

  // 1. From onboarding on the site: back to the page with ?github=connected.
  const returnTo = "http://localhost:4321/onboarding?app=1&state=abcdefghijklmnop1234";
  const { body: inst } = await call("POST", `/v1/orgs/${org}/api/github/install`, { token: alice, body: { returnTo } });
  assert.ok(inst.url.startsWith(`${GH}/apps/dorks-agents/installations/new?state=`), inst.url);
  const installPage = await browse(inst.url);
  assert.match(installPage.html, /Install Dorks Agents/);
  const authorize = await browse(`${GH}/apps/dorks-agents/installations`, { state: hidden(installPage.html, "state"), repo: "acme/api" });
  assert.match(authorize.html, /Authorize Dorks Agents/);
  const done = await browse(`${GH}/login/oauth/authorize`, { state: hidden(authorize.html, "state") });
  const landed = new URL(done.landed);
  assert.equal(landed.origin + landed.pathname, "http://localhost:4321/onboarding");
  assert.deepEqual(
    [landed.searchParams.get("app"), landed.searchParams.get("state"), landed.searchParams.get("github"), landed.searchParams.get("account")],
    ["1", "abcdefghijklmnop1234", "connected", "acme"],
  );
  check("onboarding: install -> setup -> authorize -> callback redirects back to the site page", { landed: done.landed });

  const conn = await call("GET", `/v1/orgs/${org}/api/github`, { token: alice });
  assert.deepEqual(conn.body.installations, [{ id: 4711, account: "acme", accountType: "Organization", suspended: false, manageUrl: `${GH}/organizations/acme/settings/installations/4711` }]);
  const repos = await call("GET", `/v1/orgs/${org}/api/github/repos`, { token: alice });
  assert.deepEqual([repos.body.auth.state, repos.body.orgs, repos.body.repos], ["ok", ["acme"], ["acme/api"]]);
  check("linked: the org's connection names acme with its settings URL; repos lists the one chosen", { repos: repos.body.repos });

  // 2. Add repositories in the installation's settings: the cached list is read again with ?fresh=1.
  const manage = await browse(conn.body.installations[0].manageUrl);
  const saved = await browse(conn.body.installations[0].manageUrl, [
    ["repo", "acme/api"],
    ["repo", "acme/web"],
  ]);
  assert.match(manage.html, /Repository access/);
  assert.deepEqual([saved.status, /Your changes are saved/.test(saved.html)], [200, true]);
  assert.deepEqual((await call("GET", `/v1/orgs/${org}/api/github/repos`, { token: alice })).body.repos, ["acme/api"], "cached for a minute");
  assert.deepEqual((await call("GET", `/v1/orgs/${org}/api/github/repos?fresh=1`, { token: alice })).body.repos, ["acme/api", "acme/web"]);
  check("manage: repositories added on GitHub; setup_action=update without state ends on a saved page; ?fresh=1 shows them");

  // 3. From the desktop app: the callback page opens dorks://github and keeps a button for it.
  const { body: inst2 } = await call("POST", `/v1/orgs/${org}/api/github/install`, { token: alice, body: { returnTo: "dorks://github?from=settings" } });
  const p2 = await browse(inst2.url);
  const a2 = await browse(`${GH}/apps/dorks-agents/installations`, { state: hidden(p2.html, "state"), repo: ["acme/api"] });
  const d2 = await browse(`${GH}/login/oauth/authorize`, { state: hidden(a2.html, "state") });
  assert.equal(d2.status, 200);
  assert.match(d2.html, /GitHub is connected/);
  assert.ok(d2.html.includes('location.href="dorks://github?from=settings&github=connected&account=acme"'), d2.html);
  assert.ok(d2.html.includes('href="dorks://github?from=settings&#38;github=connected&#38;account=acme"'), d2.html);
  check("desktop: the callback page opens dorks://github?from=settings&github=connected&account=acme");

  // 4. Return targets that are not ours are dropped: the round trip ends on the plain page.
  const { body: inst3 } = await call("POST", `/v1/orgs/${org}/github/install`, { token: alice, body: { returnTo: "https://evil.example/steal" } });
  const p3 = await browse(inst3.url);
  const a3 = await browse(`${GH}/apps/dorks-agents/installations`, { state: hidden(p3.html, "state"), repo: "acme/api" });
  const d3 = await browse(`${GH}/login/oauth/authorize`, { state: hidden(a3.html, "state") });
  assert.deepEqual([d3.status, d3.landed, /You can close this page/.test(d3.html)], [200, undefined, true]);
  check("an outside returnTo (https://evil.example) is dropped: no redirect, the plain page");
  const places = await call("GET", "/v1/orgs", { token: alice });
  const personal = places.body.find((org) => org.personal).id;
  const personalApi = `/v1/orgs/${personal}/api/github`;
  assert.equal((await call("GET", personalApi, { token: alice })).body.memberAccount, null);
  assert.equal((await call("POST", `${personalApi}/authorize`, { token: bob, body: {} })).status, 404);
  assert.equal((await call("POST", `/v1/orgs/${org}/api/github/authorize`, { token: bob, body: {} })).status, 404);
  // From a team, the member authorizes their own account: it is saved in their personal workspace.
  const { body: auth } = await call("POST", `/v1/orgs/${org}/api/github/authorize`, { token: alice, body: {} });
  const authorizeUser = await browse(auth.url);
  const challenge = hidden(authorizeUser.html, "challenge");
  assert.match(challenge, /^[A-Za-z0-9_-]{43}$/);
  const signedCode = await fetch(`${GH}/login/oauth/authorize`, {
    method: "POST",
    body: new URLSearchParams({ state: hidden(authorizeUser.html, "state"), challenge }),
    redirect: "manual",
  }).then((r) => r.headers.get("location"));
  assert.equal((await fetch(signedCode, { headers: { cookie: bobCookie } })).status, 403);
  state.userTtl = 60;
  assert.equal((await fetch(signedCode, { headers: { cookie: aliceCookie } })).status, 200);
  assert.equal((await call("GET", personalApi, { token: alice })).body.memberAccount, "ada");
  assert.equal((await call("GET", `/v1/orgs/${org}/api/github`, { token: alice })).body.memberAccount, "ada");
  check("a member's GitHub authorization, started from a team, is saved in their personal workspace and shown in both");

  // 5. An app that finishes on its own (handoff=1): the callback hands GitHub's code back unredeemed, and only the member who
  // started the install can finish it, which links the installation and makes the same authorization their own GitHub account.
  const carol = await signUp("carol");
  const carolTeam = (await call("POST", "/api/auth/organization/create", { token: carol.token, body: { name: "Carol", slug: `carol-${crypto.randomUUID().slice(0, 8)}` } })).body.id;
  const { body: inst5 } = await call("POST", `/v1/orgs/${carolTeam}/api/github/install`, { token: carol.token, body: { returnTo: "dorks://github?from=new&handoff=1" } });
  const p5 = await browse(inst5.url);
  const a5 = await browse(`${GH}/apps/dorks-agents/installations`, { state: hidden(p5.html, "state"), repo: "acme/api" });
  assert.match(hidden(a5.html, "challenge"), /^[A-Za-z0-9_-]{43}$/, "the install's authorization is PKCE-bound");
  const d5 = await browse(`${GH}/login/oauth/authorize`, { state: hidden(a5.html, "state"), challenge: hidden(a5.html, "challenge") });
  const handed = new URL(d5.html.match(/location\.href="([^"]+)"/)[1]);
  assert.deepEqual([handed.protocol, handed.host, handed.searchParams.get("from"), handed.searchParams.has("handoff")], ["dorks:", "github", "new", false]);
  assert.deepEqual((await call("GET", `/v1/orgs/${carolTeam}/api/github`, { token: carol.token })).body.installations, [], "nothing linked before the app finishes");
  const finish = { code: handed.searchParams.get("code"), state: handed.searchParams.get("state") };
  assert.equal((await call("POST", `/v1/orgs/${org}/api/github/authorize/finish`, { token: alice, body: finish })).status, 403, "another member cannot finish it");
  const finished = await call("POST", `/v1/orgs/${carolTeam}/api/github/authorize/finish`, { token: carol.token, body: finish });
  assert.deepEqual([finished.status, finished.body], [200, { account: "ada", installation: "acme" }]);
  const carolConn = await call("GET", `/v1/orgs/${carolTeam}/api/github`, { token: carol.token });
  assert.deepEqual([carolConn.body.installations.map((i) => i.account), carolConn.body.memberAccount], [["acme"], "ada"]);
  assert.equal((await call("POST", `/v1/orgs/${carolTeam}/api/github/authorize/finish`, { token: carol.token, body: finish })).status, 502, "a code is redeemed once");
  check("handoff: the app finishes the install with its own session, which links it and authorizes the installer's GitHub account");

  // 6. Sign in with GitHub is the App's own OAuth client: GitHub's account picker, PKCE, back to Better Auth's callback.
  const social = await call("POST", "/api/auth/sign-in/social", { body: { provider: "github", callbackURL: "http://localhost:4321/" } });
  const signInUrl = new URL(social.body.url);
  assert.deepEqual(
    [
      signInUrl.origin + signInUrl.pathname,
      signInUrl.searchParams.get("client_id"),
      signInUrl.searchParams.get("prompt"),
      signInUrl.searchParams.get("code_challenge_method"),
      new URL(signInUrl.searchParams.get("redirect_uri")).pathname,
    ],
    ["https://github.com/login/oauth/authorize", "Iv1.standin", "select_account", "S256", "/api/auth/callback/github"],
  );
  check("sign in with GitHub starts at the App's authorize page", { redirect_uri: signInUrl.searchParams.get("redirect_uri") });

  // Optional bridge verification with a local D1 state directory and throwaway bridge key.
  if (process.env.GITHUB_E2E_STATE && process.env.BRIDGE_SECRET_KEY) {
    const d1 = (sql) => execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", process.env.GITHUB_E2E_STATE, "--command", sql], { stdio: "ignore" });
    const d1Rows = (sql) =>
      JSON.parse(execFileSync("wrangler", ["d1", "execute", "dorks-cloud", "--local", "--persist-to", process.env.GITHUB_E2E_STATE, "--json", "--command", sql], { encoding: "utf8" }))[0].results;
    const aliceId = (await call("GET", "/api/auth/get-session", { token: alice })).body.user.id;
    // A worker by default; { nerd: true } seeds a coordinator: mode nerd, no repository, no branch.
    const seed = async (orgId, accountUserId, { nerd = false } = {}) => {
      const id = crypto.randomUUID();
      const account = typeof accountUserId === "string" ? `'${accountUserId}'` : "null";
      const [mode, repo, branch] = nerd ? ["'nerd'", "null", "null"] : ["'code'", "'acme/api'", "'agent/test'"];
      // Claude is always a member's own (src/runtime/claudeSignIn.ts): Alice's, in her workspace, also for a session run for nobody she created.
      const saved = await call("PUT", `/v1/orgs/${personal}/runtime/secrets/CLAUDE_CODE_OAUTH_TOKEN`, { token: alice, body: { value: "stand-in" } });
      assert.equal(saved.status, 200);
      d1(
        `insert into runtime_sessions (id, org_id, title, mode, repo, branch, state, created_at, last_activity_at, account_user_id, created_by) values ('${id}', '${orgId}', 'GitHub e2e', ${mode}, ${repo}, ${branch}, 'idle', 0, 0, ${account}, '${aliceId}')`,
      );
      return id;
    };
    const mac = (key, msg) => createHmac("sha256", key).update(msg).digest("hex");
    const rpc = async (id, op, { args, status = 200 } = {}) => {
      const path = `/v1/bridge/${id}/rpc`;
      const body = JSON.stringify({ op, args });
      const ts = Date.now();
      const secret = mac(process.env.BRIDGE_SECRET_KEY, `bridge|${id}`);
      const hash = createHash("sha256").update(body).digest("hex");
      const proof = mac(secret, `bridge|${ts}|POST ${path} ${hash}`);
      const response = await fetch(BASE + path, { method: "POST", body, headers: { authorization: `DorksBridge ${ts}.${proof}` } });
      const text = await response.text();
      assert.equal(response.status, status, `${op}: ${text}`);
      return JSON.parse(text).result;
    };
    d1(`insert into github_installations (installation_id, org_id, account_login, created_at) values (4711, '${personal}', 'acme', 0)`);
    const privateSession = await seed(personal);
    const sharedSession = await seed(org);
    const memberSession = await seed(org, aliceId);
    // Before configure records the member's account, a member session's token is never the bot's.
    await rpc(memberSession, "gh_token", { status: 412 });
    await rpc(privateSession, "gh_token", { status: 412 });
    const [config, parallel] = await Promise.all([rpc(privateSession, "configure"), rpc(privateSession, "configure")]);
    await rpc(privateSession, "gh_token", { args: { authorEmail: "dorks@users.noreply.github.com" }, status: 412 });
    const fresh = await rpc(privateSession, "gh_token", { args: { authorEmail: config.env.GIT_AUTHOR_EMAIL } });
    assert.ok(state.refreshes === 1 && config.ghToken === state.userToken && fresh.token === config.ghToken && parallel.ghToken === fresh.token);
    assert.ok(!JSON.stringify(config).includes(state.userRefresh));
    assert.equal((await fetch(GH + "/user", { headers: { authorization: `Bearer ${fresh.token}` } }).then((r) => r.json())).login, "ada");
    const shared = await rpc(sharedSession, "configure");
    assert.equal(shared.ghToken, "ghs_standin");
    assert.equal(shared.env.GIT_AUTHOR_EMAIL, "4712+dorks-agents[bot]@users.noreply.github.com");
    assert.equal((await rpc(sharedSession, "gh_token")).token, "ghs_standin");
    // A team session run for a member who authorized GitHub: their token and name, so its pushes and PRs are theirs.
    const member = await rpc(memberSession, "configure");
    assert.deepEqual([member.ghToken, member.env.GIT_AUTHOR_EMAIL], [state.userToken, "235+ada@users.noreply.github.com"]);
    assert.equal((await rpc(memberSession, "gh_token", { args: { authorEmail: member.env.GIT_AUTHOR_EMAIL } })).token, state.userToken);
    // One who cannot push to the repository is still themselves: GitHub refuses the push, the bot never makes it for them.
    state.userPush = false;
    const noPush = await rpc(await seed(org, aliceId), "configure");
    state.userPush = true;
    assert.deepEqual([noPush.ghToken, noPush.env.GIT_AUTHOR_EMAIL], [state.userToken, "235+ada@users.noreply.github.com"]);
    // Run for someone with no GitHub authorization in this workspace: asked to connect, never the bot.
    const bobId = (await call("GET", "/api/auth/get-session", { token: bob })).body.user.id;
    await rpc(await seed(org, bobId), "configure", { status: 412 });
    check("team sessions commit and open PRs only as the member they run for; only automations use the bot");

    // A team nerd (coordinator: no repository) runs gh as its member too, like their code workers (handlemotion/dorks#873). One
    // configured before it could have a token still gets it on refresh; one run for someone outside the team gets none, unrefused.
    const nerdSession = await seed(org, aliceId, { nerd: true });
    assert.equal((await rpc(nerdSession, "gh_token")).token, state.userToken);
    const nerd = await rpc(nerdSession, "configure");
    assert.deepEqual([nerd.repo, nerd.role, nerd.ghToken, nerd.env.GIT_AUTHOR_EMAIL], [null, "coordinator", state.userToken, "235+ada@users.noreply.github.com"]);
    assert.deepEqual(d1Rows(`select github_user_id from runtime_sessions where id = '${nerdSession}'`), [{ github_user_id: 235 }]);
    assert.equal((await rpc(nerdSession, "gh_token", { args: { authorEmail: nerd.env.GIT_AUTHOR_EMAIL } })).token, state.userToken);
    assert.equal((await rpc(await seed(org, bobId, { nerd: true }), "gh_token")).token, "");
    check("a team coordinator gets its member's GitHub token for gh, as their workers do", { role: nerd.role });

    const repo = mkdtempSync(join(tmpdir(), "dorks-attribution-"));
    try {
      const git = (...args) => execFileSync("git", args, { cwd: repo, env: { ...process.env, ...config.env }, encoding: "utf8" }).trim();
      git("init", "-q");
      git("-c", "user.name=dorks", "-c", "user.email=dorks@users.noreply.github.com", "-c", "commit.gpgSign=false", "commit", "-q", "--allow-empty", "-m", "Verify identity");
      assert.equal(git("log", "-1", "--format=%an <%ae>%n%cn <%ce>"), "Ada Lovelace <235+ada@users.noreply.github.com>\nAda Lovelace <235+ada@users.noreply.github.com>");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
    check("personal Git and gh use the same GitHub profile after refresh, and shared sessions use the installation");
  }
  console.log(`all ok (${state.asked.length} requests to the stand-in)`);
} finally {
  server.close();
}
