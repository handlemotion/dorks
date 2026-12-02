// Shared variables (Customize > Variables, apps/server's /api/secrets) for a cloud org, through a REAL cloud session
// (scripts/lib/cloud-e2e.mjs: real s2, Boat, Claude and bridge): who may list and set them, the runtime's own secrets kept out,
// the org feed's `settings` invalidation, and the agent in a real sandbox session seeing the value in its environment (it replies
// with its SHA-256, so the value itself never reaches the transcript).
//
//   doppler run -p dorks -c dev_live -- doppler run -p dorks-cloud -c dev -- sh -c \
//     'S2_ADMIN_TOKEN=$S2_ACCESS_TOKEN BOAT_SNAPSHOT=my-dorks-base BRIDGE_CLI=../../infra/bridge/dist/cli.mjs node scripts/variables-e2e.mjs'
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { runE2E } from "./lib/cloud-e2e.mjs";

await runE2E("variables", async (h) => {
  const { call, ok, check, alice, bob, mallory, api } = h;
  const value = `v-${randomBytes(12).toString("hex")}`;

  const refused = {
    memberList: (await call("GET", api("/secrets"), { token: bob.token })).status,
    memberSet: (await call("PUT", api("/secrets/E2E_SHARED_VAR"), { token: bob.token, body: { value } })).status,
    outsiderList: (await call("GET", api("/secrets"), { token: mallory.token })).status,
    runtimeSecret: (await call("PUT", api("/secrets/CLAUDE_CODE_OAUTH_TOKEN"), { token: alice.token, body: { value: "x" } })).status,
    runtimeSecretDelete: (await call("DELETE", api("/secrets/BOAT_API_KEY"), { token: alice.token })).status,
    badName: (await call("PUT", api("/secrets/lower"), { token: alice.token, body: { value } })).status,
  };
  assert.deepEqual(refused, { memberList: 403, memberSet: 403, outsiderList: 404, runtimeSecret: 400, runtimeSecretDelete: 400, badName: 400 });
  const feedBefore = h.feed.length;
  assert.deepEqual(await ok(call("PUT", api("/secrets/E2E_SHARED_VAR"), { token: alice.token, body: { value } }), "set"), {});
  const list = await ok(call("GET", api("/secrets"), { token: alice.token }), "list");
  assert.deepEqual(list, ["E2E_SHARED_VAR"], "only variables; the Boat key, snapshot and Claude token are settings");
  await h.waitFor("the settings invalidation", () => h.feed.slice(feedBefore).some((f) => f.t === "settings"), 15_000);
  check("variables API: owner sets, members and outsiders refused, runtime secrets kept out, feed says settings", { refused, list });

  const s = await h.startSession('Run this Bash command exactly: printf %s "$E2E_SHARED_VAR" | sha256sum   and reply with only the 64-hex-character hash it printed.');
  h.startBridge(s.id);
  const hash = h.sha256(value);
  await h.waitFor("the hash", () => s.assistantText().some((t) => t.includes(hash)), 240_000);
  const leaked = s.items.some((i) => (i.body ?? "").includes(value));
  assert.equal(leaked, false);
  check("real session: the agent's environment has the variable (sha256 matches), the value is not in the transcript", { answer: s.assistantText().at(-1).slice(0, 80), valueInTranscript: leaked });

  assert.deepEqual(await ok(call("DELETE", api("/secrets/E2E_SHARED_VAR"), { token: alice.token }), "delete"), {});
  assert.deepEqual(await ok(call("DELETE", api("/secrets/E2E_SHARED_VAR"), { token: alice.token }), "delete again"), {});
  assert.deepEqual(await ok(call("GET", api("/secrets"), { token: alice.token }), "list"), []);
  check("deleted (twice: no error, as apps/server)", {});
});
