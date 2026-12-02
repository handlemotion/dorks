import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import {
  accountOf,
  authOf,
  authUrlOf,
  checkCallback,
  cleanModels,
  codexChoice,
  CodexError,
  expiresIn,
  parseModelList,
  parseSavedAuth,
  refreshedFile,
  refreshRevoked,
} from "../../src/runtime/codexAuth.ts";

const page =
  "https://auth.openai.com/oauth/authorize?response_type=code&client_id=app_EMoamEEZ73f0CkXaXp7hrann&redirect_uri=http%3A%2F%2F127.0.0.1%3A1455%2Fauth%2Fcallback" +
  "&code_challenge=c&code_challenge_method=S256&state=ST4TE&scope=openid+profile+email+offline_access&originator=dorks";
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (claims: object) => `${b64({ alg: "none" })}.${b64(claims)}.sig`;
const AUTH = "https://api.openai.com/auth";

test("OpenAI's page from the app-server's login answer (id 2), nothing else", () => {
  const out = ['{"id":1,"result":{"codexHome":"/tmp/x"}}', '{"method":"configWarning","params":{}}', JSON.stringify({ id: 2, result: { type: "chatgpt", loginId: "l", authUrl: page } })].join("\n");
  assert.equal(authUrlOf(out), page);
  assert.equal(authUrlOf(JSON.stringify({ id: 2, result: { authUrl: "https://evil.example/oauth" } })), null);
  assert.equal(authUrlOf("not json\n"), null);
});

test("the pasted address goes to Codex's own listener, rebuilt on 127.0.0.1", () => {
  assert.equal(checkCallback(page, " http://localhost:1455/auth/callback?code=ac_1&scope=openid&state=ST4TE "), "http://127.0.0.1:1455/auth/callback?code=ac_1&scope=openid&state=ST4TE");
  assert.equal(checkCallback(page, "http://127.0.0.1:1455/auth/callback?code=ac_1&state=ST4TE"), "http://127.0.0.1:1455/auth/callback?code=ac_1&state=ST4TE");
  assert.equal(checkCallback(page, "127.0.0.1:1455/auth/callback?code=ac_1&state=ST4TE"), "http://127.0.0.1:1455/auth/callback?code=ac_1&state=ST4TE", "copied without the scheme");
});

test("anything else is refused: another port, host, path, scheme, state, no code, OpenAI's error, not a URL", () => {
  for (const bad of [
    "http://127.0.0.1:1456/auth/callback?code=a&state=ST4TE",
    "http://evil.example:1455/auth/callback?code=a&state=ST4TE",
    "http://127.0.0.1:1455/other?code=a&state=ST4TE",
    "https://127.0.0.1:1455/auth/callback?code=a&state=ST4TE",
    "http://127.0.0.1:1455/auth/callback?code=a&state=OTHER",
    "http://127.0.0.1:1455/auth/callback?state=ST4TE",
    "http://127.0.0.1:1455/auth/callback?error=access_denied&state=ST4TE",
    "ftp://127.0.0.1:1455/auth/callback?code=a&state=ST4TE",
    "",
  ])
    assert.throws(
      () => checkCallback(page, bad),
      (e) => e instanceof CodexError && e.status === 400,
      bad,
    );
});

test("Codex's saved sign-in: tokens, account, plan and email; never usable without a refresh token", () => {
  const access = jwt({ exp: Math.floor(Date.now() / 1000) + 3600, [AUTH]: { chatgpt_account_id: "acct-1", chatgpt_plan_type: "pro" } });
  const id = jwt({ email: "owner@example.com", [AUTH]: { chatgpt_plan_type: "pro" } });
  const saved = parseSavedAuth(JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: id, access_token: access, refresh_token: "rt_1" }, last_refresh: "2026-11-26T00:00:00Z" }));
  assert.ok(saved);
  assert.deepEqual(authOf(saved), { accessToken: access, accountId: "acct-1", planType: "pro" });
  assert.deepEqual(accountOf(saved), { email: "owner@example.com", plan: "pro" });
  assert.ok(expiresIn(saved.access) > 3500 && expiresIn(saved.access) <= 3600);
  assert.equal(parseSavedAuth(JSON.stringify({ tokens: { access_token: access } })), null);
  assert.equal(parseSavedAuth("{"), null);
  assert.equal(parseSavedAuth(undefined), null);
});

test("a refresh keeps what it does not rotate, and when it ran", () => {
  const file = { OPENAI_API_KEY: null, tokens: { id_token: "i1", access_token: "a1", refresh_token: "r1", account_id: "acct" }, last_refresh: "x" };
  const next = refreshedFile(file, { access_token: "a2", refresh_token: "r2" }, Date.UTC(2026, 10, 26)) as { tokens: Record<string, string>; last_refresh: string };
  assert.deepEqual(next.tokens, { id_token: "i1", access_token: "a2", refresh_token: "r2", account_id: "acct" });
  assert.equal(next.last_refresh, "2026-11-26T00:00:00.000Z");
});

test("a refusal signs the org out only when the refresh token is gone for good", () => {
  assert.equal(refreshRevoked(401, null), true);
  assert.equal(refreshRevoked(400, { error: "invalid_grant" }), true);
  assert.equal(refreshRevoked(400, { error: { code: "refresh_token_reused" } }), true);
  assert.equal(refreshRevoked(400, { error: "invalid_request" }), false);
  assert.equal(refreshRevoked(500, { error: "invalid_grant" }), false);
  assert.equal(refreshRevoked(429, null), false);
});

test("model/list as menu choices: ids, names, efforts; junk skipped and deduped", () => {
  const out = JSON.stringify({
    id: 2,
    result: {
      data: [
        {
          id: "gpt-6-sol",
          model: "gpt-6-sol",
          displayName: "GPT Sol 6",
          description: "Frontier",
          supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }, { reasoningEffort: "bogus" }],
        },
        { model: "gpt-6-sol", displayName: "again" },
        { model: "bad model!" },
        { model: "gpt-6-mini", supportedReasoningEfforts: [] },
      ],
    },
  });
  assert.deepEqual(parseModelList(`{"id":1,"result":{}}\n${out}\n`), [
    { model: "gpt-6-sol", name: "GPT Sol 6", description: "Frontier", efforts: ["low", "high"] },
    { model: "gpt-6-mini", name: "gpt-6-mini", efforts: [] },
  ]);
  // A bridge's agent_models frame: {model, name, efforts}.
  assert.deepEqual(cleanModels([{ model: "gpt-6-sol", name: "GPT Sol 6", efforts: ["medium", "high"] }]), [{ model: "gpt-6-sol", name: "GPT Sol 6", efforts: ["medium", "high"] }]);
});

test("a new session's Codex model and effort, as the Mac validates them", () => {
  const plan = cleanModels([
    { model: "gpt-6-sol", name: "GPT Sol 6", efforts: ["low", "medium", "high", "xhigh"] },
    { model: "gpt-6-mini", name: "Mini", efforts: ["low", "medium"] },
  ]);
  assert.equal(codexChoice(plan, undefined, undefined), null, "Codex's default");
  assert.deepEqual(codexChoice(plan, "gpt-6-sol", undefined), { model: "gpt-6-sol", effort: "high" });
  assert.deepEqual(codexChoice(plan, "gpt-6-mini", null), { model: "gpt-6-mini", effort: "medium" }, "its highest without high");
  assert.deepEqual(codexChoice(plan, "gpt-6-sol", "xhigh"), { model: "gpt-6-sol", effort: "xhigh" });
  assert.deepEqual(codexChoice([], "gpt-7", "low"), { model: "gpt-7", effort: "low" }, "any well-formed one before the list is known");
  for (const [m, e] of [
    ["gpt-7", undefined],
    ["gpt-6-mini", "high"],
    ["bad model", undefined],
    ["gpt-6-sol", "turbo"],
    [undefined, "high"],
    [7, undefined],
  ] as const)
    assert.throws(
      () => codexChoice(plan, m, e),
      (x) => x instanceof CodexError && x.status === 400,
      `${m} ${e}`,
    );
});
