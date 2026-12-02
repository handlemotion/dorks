// The app's remaining UI routes for a cloud org (src/runtime/appRoutes.ts) through a REAL cloud session (scripts/lib/cloud-e2e.mjs:
// real s2, Boat, Claude and handlemotion/dorks's bridge): /api/github/repos (the org's Dorks GitHub App installation, with GitHub
// a local stand-in for its REST API as in inputs-github-e2e.mjs: the real App's key is a production secret), /api/snapshot (the
// team's base snapshot), /api/usage (Claude's windows from the org's real token, and the org's real Boat account's /limits) and a
// session's PR subscriptions. HOLD=1 keeps the session up afterwards for the web app (LIVE_OUT_FILE, LIVE_STOP_FILE).
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/app-routes-e2e.mjs'
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";

const GH_PORT = Number(process.env.E2E_GH_PORT ?? 8831);
const INSTALLATION = 4711;
const REPOS = ["acme/api", "acme/web", "acme/docs"];
const asked = [];
const github = createServer((req, res) => {
  asked.push(`${req.method} ${req.url}`);
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const json = (status, v) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(v)));
    if (req.method === "POST" && req.url === `/app/installations/${INSTALLATION}/access_tokens`) {
      if (!req.headers.authorization?.startsWith("Bearer ey")) return json(401, { message: "Bad credentials" });
      const want = JSON.parse(body || "{}").repositories;
      if (want && !want.every((n) => REPOS.includes(`acme/${n}`)))
        return json(422, { message: "There is at least one repository that does not exist or is not accessible to the parent installation." });
      return json(201, { token: "ghs_e2e", expires_at: new Date(Date.now() + 3600_000).toISOString() });
    }
    if (req.method === "GET" && req.url === "/repos/acme/web/pulls/12") {
      if (req.headers.authorization !== "Bearer ghs_e2e") return json(401, { message: "Bad credentials" });
      return json(200, {
        title: "Faster builds",
        body: "Caches the toolchain.",
        state: "open",
        draft: false,
        user: { login: "octo" },
        head: { ref: "agent/fast", sha: "abc123" },
        base: { ref: "main" },
        html_url: "https://github.com/acme/web/pull/12",
        additions: 12,
        deletions: 3,
        changed_files: 2,
        mergeable: true,
        mergeable_state: "clean",
        created_at: "2026-11-26T10:00:00Z",
      });
    }
    if (req.method === "GET" && req.url?.startsWith("/repos/acme/web/pulls/12/files"))
      return json(200, [{ filename: "build.sh", status: "modified", additions: 12, deletions: 3, patch: "@@ -1 +1 @@\n-old\n+new" }]);
    if (req.method === "GET" && req.url?.startsWith("/installation/repositories")) {
      if (req.headers.authorization !== "token ghs_e2e") return json(401, { message: "Bad credentials" });
      return json(200, { total_count: REPOS.length, repositories: REPOS.map((full_name) => ({ full_name })) });
    }
    json(404, { message: "Not Found" });
  });
});
await new Promise((r) => github.listen(GH_PORT, "127.0.0.1", r));
const pem = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString().replaceAll("\n", "\\n");
const vars = `GITHUB_APP_ID=4242\nGITHUB_APP_PRIVATE_KEY="${pem}"\nGITHUB_API_URL=http://127.0.0.1:${GH_PORT}\n`;

await runE2E(
  "approutes",
  async (h) => {
    const { call, ok, check, alice, bob, mallory, api } = h;

    const before = await ok(call("GET", api("/github/repos"), { token: bob.token }), "repos");
    assert.deepEqual([before.auth.state, before.repos], ["not_connected", []]);
    h.d1(`insert into github_installations (installation_id, org_id, account_login, account_type, created_at) values (${INSTALLATION}, '${h.org}', 'acme', 'Organization', ${Date.now()})`);
    const repos = await ok(call("GET", api("/github/repos"), { token: bob.token }), "repos");
    assert.deepEqual([repos.auth.state, repos.orgs, repos.repos], ["ok", ["acme"], [...REPOS].sort()]);
    check("/api/github/repos: not_connected, then the installation's repositories (App JWT -> installation token -> list)", { before: before.auth.state, after: repos });

    const snap = await ok(call("GET", api("/snapshot"), { token: bob.token }), "snapshot");
    assert.deepEqual([snap.state, snap.snapshot, snap.canBuild], ["ready", process.env.BOAT_SNAPSHOT, false]);
    const build = await ok(call("POST", api("/snapshot/build"), { token: alice.token, body: {} }), "snapshot build");
    assert.equal(build.state, "ready");
    check("/api/snapshot: the team's base snapshot, ready; Prepare Boat has nothing to build", { state: snap.state, snapshot: snap.snapshot, cannotBuildReason: snap.cannotBuildReason });

    const usage = await ok(call("GET", api("/usage"), { token: bob.token }), "usage");
    assert.ok(usage.claude?.weekly && typeof usage.claude.weekly.used === "number", JSON.stringify(usage));
    assert.ok(usage.cloud && Object.keys(usage.cloud).length, JSON.stringify(usage));
    check("/api/usage: Claude's windows (the org's token) and the team's Boat account (GET /limits with its key)", { claudeWeekly: usage.claude.weekly.used, cloud: usage.cloud });

    const s = await h.startSession("Reply with exactly one word: ready");
    h.startBridge(s.id);
    await h.waitFor("the first answer", () => s.assistantText().some((t) => /ready/i.test(t)), 180_000);
    const S = api(`/dorks/${s.id}/subscriptions`);
    assert.deepEqual(await ok(call("GET", S, { token: bob.token }), "subs"), []);
    await ok(call("POST", S, { token: bob.token, body: { repo: "acme/web", number: 12 } }), "subscribe");
    const outside = await call("POST", S, { token: bob.token, body: { repo: "acme/secret", number: 1 } });
    const subs = await ok(call("GET", S, { token: bob.token }), "subs");
    assert.equal(outside.status, 409);
    assert.deepEqual(
      subs.map((x) => [x.repo, x.number, x.source, x.status, x.state, x.url]),
      [["acme/web", 12, "user", "active", "open", "https://github.com/acme/web/pull/12"]],
    );
    await ok(call("POST", `${S}/resume`, { token: bob.token, body: { repo: "acme/web", number: 12 } }), "resume");
    const prView = await ok(call("GET", api(`/dorks/${s.id}/pr?url=${encodeURIComponent("https://github.com/acme/web/pull/12")}`), { token: bob.token }), "pr");
    assert.deepEqual([prView.title, prView.state, prView.headRef, prView.changedFiles, prView.files.map((f) => f.path)], ["Faster builds", "open", "agent/fast", 2, ["build.sh"]]);
    const headline = await ok(call("GET", api(`/dorks/${s.id}/pr`), { token: bob.token }), "headline pr");
    assert.equal(headline.number, 12, "without url: the PR the session follows");
    const notFollowed = (await call("GET", api(`/dorks/${s.id}/pr?url=${encodeURIComponent("https://github.com/acme/web/pull/13")}`), { token: bob.token })).status;
    assert.equal(notFollowed, 404);
    const me = await ok(call("GET", api("/me"), { token: bob.token }), "me");
    assert.deepEqual([me.kind, me.name, me.role, me.org, me.plan], ["member", "bob", "member", h.org, "teams"]);
    check("PR panel (/api/dorks/:id/pr) for a followed PR through the installation, 404 for one it does not follow; /api/me", {
      pr: { title: prView.title, files: prView.files.length, unavailable: prView.unavailable ?? [] },
      notFollowed,
      me,
    });
    const refused = { outsider: (await call("GET", S, { token: mallory.token })).status, noBody: (await call("POST", S, { token: bob.token, body: {} })).status };
    assert.deepEqual(refused, { outsider: 404, noBody: 400 });
    check("session PR subscriptions: subscribe (the installation must reach the repo), list as SubscriptionView, refusals", { subs, outsideInstallation: outside.status, refused });

    if (process.env.HOLD === "1") {
      writeFileSync(
        process.env.LIVE_OUT_FILE ?? "/tmp/live-out.json",
        JSON.stringify({ sessionId: s.id, runtime: { url: h.BASE, token: bob.token, userId: bob.id, orgId: h.org }, alice: alice.token }),
      );
      h.log("holding for the web app");
      while (!existsSync(process.env.LIVE_STOP_FILE ?? "/tmp/live-stop")) await sleep(1000);
    }
    await ok(call("DELETE", S, { token: bob.token, body: { repo: "acme/web", number: 12 } }), "unsubscribe");
    assert.deepEqual(await ok(call("GET", S, { token: bob.token }), "subs"), []);
    check("unsubscribed", { github: asked.length });
    github.close();
  },
  { vars },
);
