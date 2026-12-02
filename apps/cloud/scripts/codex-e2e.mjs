// Codex for a cloud org (src/runtime/codex.ts) through a REAL cloud session (scripts/lib/cloud-e2e.mjs: real s2, Boat and
// handlemotion/dorks's bridge, no Claude token): the app's Settings › AI accounts calls under /v1/orgs/:orgId/api/* (settings,
// /codex/sign-in, /sign-in/finish, DELETE /codex/sign-in) start Codex's own ChatGPT sign-in in a REAL Boat sandbox from the team's
// base snapshot; a person approves in a browser and pastes the address it ended on into CODEX_CALLBACK_FILE (the link is written to
// CODEX_LINK_FILE and printed; a sign-in nobody finished in time is started again, up to CODEX_ATTEMPTS times). Codex's saved sign-in
// is sealed as the org secret CODEX_AUTH_JSON, the plan's models listed and the sandbox deleted. Then a Codex session (provider
// codex, a model and effort from that list) answers a turn through the bridge with configure's access token (never the refresh
// token), the codex_token rpc refreshes the sign-in against OpenAI, the session answers again, and sign-out clears it.
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs \
//      CODEX_LINK_FILE=/tmp/codex-link CODEX_CALLBACK_FILE=/tmp/codex-callback node scripts/codex-e2e.mjs'
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { runE2E, sleep } from "./lib/cloud-e2e.mjs";

const LINK_FILE = process.env.CODEX_LINK_FILE ?? "/tmp/codex-link";
const CALLBACK_FILE = process.env.CODEX_CALLBACK_FILE ?? "/tmp/codex-callback";
const ATTEMPTS = Number(process.env.CODEX_ATTEMPTS ?? 4);

await runE2E(
  "codex",
  async (h) => {
    const { call, ok, check, log, waitFor, alice, bob } = h;
    rmSync(CALLBACK_FILE, { force: true });
    const settings = (user = alice) => ok(call("GET", h.api("/settings"), { token: user.token }), "settings");
    const proof = (secret, method, path, body) => {
      const ts = String(Date.now());
      const digest = `${method} ${path} ${createHash("sha256").update(body).digest("hex")}`;
      return `DorksBridge ${ts}.${createHmac("sha256", secret).update(`bridge|${ts}|${digest}`).digest("hex")}`;
    };
    const rpc = (id, op, args = {}) => {
      const path = `/v1/bridge/${id}/rpc`;
      const body = JSON.stringify({ op, args });
      return call("POST", path, { body, headers: { authorization: proof(h.secretOf(id), "POST", path, body) } });
    };

    const before = await settings(bob);
    assert.deepEqual([before.codexAccount, before.codexSignIn, before.codexModels], [null, { state: "signed_out", remote: true }, []]);
    check("settings before: signed out (remote sign-in)", { codexSignIn: before.codexSignIn });

    const memberTry = await call("POST", h.api("/codex/sign-in"), { token: bob.token, body: {} });
    assert.equal(memberTry.status, 403);
    const memberOut = await call("DELETE", h.api("/codex/sign-in"), { token: bob.token });
    assert.equal(memberOut.status, 403);
    const early = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "codex" } });
    assert.deepEqual([early.status, early.body?.error?.code], [412, "onboarding_incomplete"]);
    const opencode = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "opencode" } });
    assert.equal(opencode.status, 400);
    check("a member cannot sign in or out; no Codex session before the sign-in; opencode not in cloud yet", { member: memberTry.status, early: early.body.error.message });

    // The Sign in button: a Boat sandbox runs Codex's sign-in and hands back OpenAI's page. Started again when nobody finished it.
    let pasted = null;
    let started;
    for (let attempt = 1; !pasted && attempt <= ATTEMPTS; attempt++) {
      const t = Date.now();
      started = (await ok(call("POST", h.api("/codex/sign-in"), { token: alice.token, body: {} }), "sign-in")).codexSignIn;
      assert.equal(started.state, "signing_in", JSON.stringify(started));
      const page = new URL(started.url);
      assert.equal(page.origin, "https://auth.openai.com");
      const redirect = new URL(page.searchParams.get("redirect_uri"));
      assert.deepEqual([redirect.hostname, redirect.port, redirect.pathname], ["127.0.0.1", "1455", "/auth/callback"]);
      if (attempt === 1) {
        const again = (await ok(call("POST", h.api("/codex/sign-in"), { token: alice.token, body: {} }), "sign-in again")).codexSignIn;
        assert.equal(again.url, started.url, "a second press returns the sign-in already waiting");
        const viewed = (await settings(bob)).codexSignIn;
        assert.deepEqual([viewed.state, viewed.url, viewed.remote], ["signing_in", started.url, true]);
        check("sign-in: Codex's ChatGPT link from a real Boat sandbox", {
          seconds: (Date.now() - t) / 1000,
          redirect: redirect.origin + redirect.pathname,
          client: page.searchParams.get("client_id"),
        });
        const wrong = await call("POST", h.api("/codex/sign-in/finish"), { token: alice.token, body: { url: `http://127.0.0.1:1456/auth/callback?code=x&state=${page.searchParams.get("state")}` } });
        assert.deepEqual([wrong.status, wrong.body?.error?.code], [400, "invalid"]);
        const evil = await call("POST", h.api("/codex/sign-in/finish"), { token: alice.token, body: { url: `http://evil.example:1455/auth/callback?code=x&state=${page.searchParams.get("state")}` } });
        assert.equal(evil.status, 400);
        check("finish refuses an address that is not this sign-in's listener", { wrongPort: wrong.body.error.message, otherHost: evil.status });
      } else check(`sign-in started again (attempt ${attempt})`, {});
      writeFileSync(LINK_FILE, started.url + "\n", { mode: 0o600 });
      log(`OPEN THIS LINK, approve, then paste the address the browser ends on into ${CALLBACK_FILE}:\n${started.url}`);
      pasted = await waitFor("the pasted address", () => (existsSync(CALLBACK_FILE) && readFileSync(CALLBACK_FILE, "utf8").trim()) || null, 14 * 60_000).catch(() => null);
      if (!pasted) await ok(call("DELETE", h.api("/codex/sign-in"), { token: alice.token }), "drop the stale sign-in");
    }
    assert.ok(pasted, "nobody pasted the address");
    const finished = await ok(call("POST", h.api("/codex/sign-in/finish"), { token: alice.token, body: { url: pasted } }), "finish");
    assert.equal(finished.codexSignIn, null);
    const signedInAt = Date.now();
    const after = await settings(bob);
    assert.ok(after.codexAccount, "signed in");
    assert.equal(after.codexSignIn, null);
    assert.ok(after.codexModels.length > 0, "the plan's models listed");
    const secrets = (await ok(call("GET", `/v1/orgs/${h.org}/runtime/secrets`, { token: alice.token }), "secrets")).secrets.map((s) => s.name);
    assert.ok(secrets.includes("CODEX_AUTH_JSON"));
    const vars = await ok(call("GET", h.api("/secrets"), { token: alice.token }), "variables");
    assert.ok(!JSON.stringify(vars).includes("CODEX_AUTH_JSON"), "the sign-in is a setting, not a variable");
    check("signed in: Codex's sign-in sealed as an org secret, the plan's models listed", {
      plan: after.codexAccount.plan,
      email: !!after.codexAccount.email,
      models: after.codexModels.map((m) => `${m.model}[${m.efforts.join(",")}]`),
    });

    // A Codex session: a model from the plan (a mini one when there is one) at its lowest effort, a real Boat sandbox, the bridge runs Codex.
    const pick = after.codexModels.find((m) => /mini/i.test(m.model)) ?? after.codexModels[0];
    const effort = pick.efforts.find((e) => e === "low") ?? pick.efforts[0];
    for (const [model, eff] of [
      ["not-a-plan-model", undefined],
      [pick.model, "turbo"],
    ]) {
      const bad = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "codex", model, effort: eff } });
      assert.equal(bad.status, 400, `${model} ${eff}`);
    }
    const nonce = Math.random().toString(36).slice(2, 8).toUpperCase();
    const s = await h.startSession(`Reply with exactly the text CODEX-${nonce} and nothing else. Do not run any tools.`, alice, {
      provider: "codex",
      model: pick.model,
      ...(effort ? { effort } : {}),
    });
    const row = await h.row(s.id);
    assert.deepEqual([row.provider, row.model, row.effort], ["codex", pick.model, effort ?? "high"]);
    assert.equal((await ok(call("GET", h.api(`/dorks/${s.id}`), { token: bob.token }), "dork")).provider, "codex");

    const cfg = (await ok(rpc(s.id, "configure"), "configure")).result;
    assert.equal(cfg.provider, "codex");
    assert.deepEqual(cfg.codexModel, { model: pick.model, effort: effort ?? "high" });
    assert.ok(cfg.codexAuth?.accessToken && cfg.codexAuth.accountId, "configure carries an access token");
    assert.equal(cfg.env.CODEX_AUTH_JSON, undefined, "never the saved sign-in");
    assert.ok(!JSON.stringify(cfg).includes("refresh_token"), "never the refresh token");
    check("configure: codexModel and a ChatGPT access token, no refresh token", { codexModel: cfg.codexModel, planType: cfg.codexAuth.planType });

    h.startBridge(s.id);
    const answer = await waitFor("Codex's answer", () => s.assistantText().find((t) => t.includes(`CODEX-${nonce}`)), 6 * 60_000);
    check("a Codex agent answered a turn in a cloud session", { model: pick.model, effort, answer: answer.slice(0, 80) });

    // The bridge's codex_token: a box whose token was refused gets a fresh one (a real refresh against OpenAI once the sign-in is a
    // minute old); another box asking right after gets that same one, not a second refresh.
    await sleep(Math.max(0, 61_000 - (Date.now() - signedInAt)));
    const fresh = await ok(rpc(s.id, "codex_token"), "codex_token");
    assert.ok(fresh.result.accessToken && fresh.result.accountId === cfg.codexAuth.accountId);
    const again = await ok(rpc(s.id, "codex_token"), "codex_token again");
    assert.equal(again.result.accessToken, fresh.result.accessToken, "one refresh for boxes asking together");
    check("codex_token: the sign-in refreshed through the Worker", { refreshed: fresh.result.accessToken !== cfg.codexAuth.accessToken, sameAccount: true });
    const stillSignedIn = await settings(bob);
    assert.ok(stillSignedIn.codexAccount, "still signed in after the refresh");

    const nonce2 = Math.random().toString(36).slice(2, 8).toUpperCase();
    await h.say(s.id, `Now reply with exactly CODEX-${nonce2} and nothing else.`);
    const answer2 = await waitFor("Codex's second answer", () => s.assistantText().find((t) => t.includes(`CODEX-${nonce2}`)), 4 * 60_000);
    check("the session answered a second turn", { answer: answer2.slice(0, 80) });
    const models = (await settings()).codexModels.length;
    check("models after the session", { count: models });

    // Sign out: the secret goes, Settings shows signed out again, and a new Codex session is refused.
    await ok(call("DELETE", h.api("/codex/sign-in"), { token: alice.token }), "sign out");
    const out = await settings();
    assert.deepEqual([out.codexAccount, out.codexSignIn?.state], [null, "signed_out"]);
    const late = await call("POST", h.api("/dorks"), { token: alice.token, body: { message: "hi", provider: "codex" } });
    assert.equal(late.status, 412);
    check("sign out clears the org's ChatGPT sign-in", {});
    await sleep(500);
  },
  { claude: false },
);
