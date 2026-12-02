// Antigravity for a cloud org (src/runtime/antigravity.ts) through a REAL cloud session (scripts/lib/cloud-e2e.mjs: real s2, Boat and
// handlemotion/dorks's bridge, no Claude token): the app's Settings › AI accounts calls under /v1/orgs/:orgId/api/* (settings,
// /antigravity/sign-in, /sign-in/finish) start agy's own Google sign-in in a REAL Boat sandbox from the team's base snapshot; a
// person approves in a browser and pastes the address it ended on into AGY_CALLBACK_FILE (the link is written to AGY_LINK_FILE
// and printed); the token is sealed as the org secret ANTIGRAVITY_OAUTH_TOKEN, the account's models listed and the sandbox deleted.
// Then an Antigravity session (provider antigravity, a model from that list) answers a turn through the bridge, and sign-out clears it.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs \
//      AGY_LINK_FILE=/tmp/agy-link AGY_CALLBACK_FILE=/tmp/agy-callback node scripts/antigravity-e2e.mjs'
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";

const LINK_FILE = process.env.AGY_LINK_FILE ?? "/tmp/agy-link";
const CALLBACK_FILE = process.env.AGY_CALLBACK_FILE ?? "/tmp/agy-callback";

await runE2E(
  "antigravity",
  async (h) => {
    const { call, ok, check, log, waitFor, alice, bob } = h;
    rmSync(CALLBACK_FILE, { force: true });
    const settings = (user = alice) => ok(call("GET", h.api("/settings"), { token: user.token }), "settings");

    const before = await settings(bob);
    assert.deepEqual([before.antigravityToken, before.antigravityReady, before.antigravitySignIn, before.antigravityModels], [false, false, { state: "signed_out", remote: true }, []]);
    check("settings before: signed out (remote sign-in)", { antigravitySignIn: before.antigravitySignIn });

    const memberTry = await call("POST", h.api("/antigravity/sign-in"), { token: bob.token, body: {} });
    assert.equal(memberTry.status, 403);
    const early = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "antigravity" } });
    assert.deepEqual([early.status, early.body?.error?.code], [412, "onboarding_incomplete"]);
    const codex = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "codex" } });
    assert.equal(codex.status, 400);
    check("a member cannot sign in; no Antigravity session before the sign-in; codex not in cloud yet", { member: memberTry.status, early: early.body.error.message, codex: codex.body.error.message });

    // The Sign in button: a Boat sandbox runs agy's sign-in and hands back Google's consent page.
    const t = Date.now();
    const started = (await ok(call("POST", h.api("/antigravity/sign-in"), { token: alice.token, body: {} }), "sign-in")).antigravitySignIn;
    assert.equal(started.state, "signing_in", JSON.stringify(started));
    const consent = new URL(started.url);
    assert.equal(consent.origin, "https://accounts.google.com");
    const redirect = new URL(consent.searchParams.get("redirect_uri"));
    assert.equal(redirect.hostname, "localhost");
    const again = (await ok(call("POST", h.api("/antigravity/sign-in"), { token: alice.token, body: {} }), "sign-in again")).antigravitySignIn;
    assert.equal(again.url, started.url, "a second press returns the sign-in already waiting");
    const viewed = (await settings(bob)).antigravitySignIn;
    assert.deepEqual([viewed.state, viewed.url, viewed.remote], ["signing_in", started.url, true]);
    check("sign-in: agy's Google link from a real Boat sandbox", {
      seconds: (Date.now() - t) / 1000,
      redirect: redirect.origin + redirect.pathname,
      scopes: consent.searchParams.get("scope").split(" ").length,
    });

    const wrong = await call("POST", h.api("/antigravity/sign-in/finish"), { token: alice.token, body: { url: `http://localhost:${Number(redirect.port) + 1}${redirect.pathname}?code=x` } });
    assert.deepEqual([wrong.status, wrong.body?.error?.code], [400, "invalid"]);
    const evil = await call("POST", h.api("/antigravity/sign-in/finish"), { token: alice.token, body: { url: `http://evil.example:${redirect.port}${redirect.pathname}?code=x` } });
    assert.equal(evil.status, 400);
    check("finish refuses an address that is not this sign-in's listener", { wrongPort: wrong.body.error.message, otherHost: evil.status });

    writeFileSync(LINK_FILE, started.url + "\n", { mode: 0o600 });
    log(`OPEN THIS LINK, approve, then paste the address the browser ends on into ${CALLBACK_FILE}:\n${started.url}`);
    const pasted = await waitFor("the pasted address", () => (existsSync(CALLBACK_FILE) && readFileSync(CALLBACK_FILE, "utf8").trim()) || null, 14 * 60_000);
    const finished = await ok(call("POST", h.api("/antigravity/sign-in/finish"), { token: alice.token, body: { url: pasted } }), "finish");
    assert.equal(finished.antigravitySignIn, null);
    const after = await settings(bob);
    assert.deepEqual([after.antigravityToken, after.antigravityReady, after.antigravitySignIn], [true, true, null]);
    assert.ok(after.antigravityModels.length > 0, "agy models listed for the account");
    const secrets = (await ok(call("GET", `/v1/orgs/${h.org}/runtime/secrets`, { token: alice.token }), "secrets")).secrets.map((s) => s.name);
    assert.ok(secrets.includes("ANTIGRAVITY_OAUTH_TOKEN"));
    const vars = await ok(call("GET", h.api("/secrets"), { token: alice.token }), "variables");
    assert.ok(!vars.includes("ANTIGRAVITY_OAUTH_TOKEN"), "the sign-in is a setting, not a variable");
    check("signed in: token sealed as an org secret, models listed", { models: after.antigravityModels.map((m) => m.model) });

    // An Antigravity session: a model from the list (a flash one when there is one), a real Boat sandbox, the bridge runs agy.
    const model = (after.antigravityModels.find((m) => /flash/i.test(m.model)) ?? after.antigravityModels[0]).model;
    const badModel = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "antigravity", model: "not-a-listed-model" } });
    assert.equal(badModel.status, 400);
    const nonce = Math.random().toString(36).slice(2, 8).toUpperCase();
    const s = await h.startSession(`Reply with exactly the text AGY-${nonce} and nothing else. Do not run any tools.`, alice, { provider: "antigravity", model });
    const row = await h.row(s.id);
    assert.equal(row.provider ?? "antigravity", "antigravity");
    const listed = (await ok(call("GET", h.api(`/dorks/${s.id}`), { token: bob.token }), "dork")).provider;
    assert.equal(listed, "antigravity");
    h.startBridge(s.id);
    const answer = await waitFor("Antigravity's answer", () => s.assistantText().find((t) => t.includes(`AGY-${nonce}`)), 6 * 60_000);
    check("an Antigravity agent answered a turn in a cloud session", { model, answer: answer.slice(0, 80) });
    const known = (await settings()).antigravityModels.length;
    check("models after the session", { count: known });

    // Sign out: the secret goes, Settings shows signed out again.
    await ok(call("PUT", h.api("/settings"), { token: alice.token, body: { antigravityToken: "" } }), "sign out");
    const out = await settings();
    assert.deepEqual([out.antigravityToken, out.antigravityReady, out.antigravitySignIn.state], [false, false, "signed_out"]);
    check("sign out clears the org's Antigravity sign-in", {});
    await sleep(500);
  },
  { claude: false },
);
