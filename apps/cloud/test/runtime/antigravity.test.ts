import assert from "node:assert/strict";
import { test } from "vite-plus/test";
import { AntigravityError, checkCallback, parseAgyModels } from "../../src/runtime/antigravityAgy.ts";

const consent =
  "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=x.apps.googleusercontent.com&code_challenge=c&code_challenge_method=S256" +
  "&redirect_uri=http%3A%2F%2Flocalhost%3A40185%2Fauth%2Fcallback&response_type=code&scope=openid&state=ST4TE";

test("the pasted address goes to agy's own listener, rebuilt on localhost", () => {
  assert.equal(checkCallback(consent, " http://localhost:40185/auth/callback?state=ST4TE&code=4%2F0Ab&scope=openid "), "http://localhost:40185/auth/callback?state=ST4TE&code=4%2F0Ab&scope=openid");
  assert.equal(checkCallback(consent, "http://127.0.0.1:40185/auth/callback?code=abc&state=ST4TE"), "http://localhost:40185/auth/callback?code=abc&state=ST4TE");
  assert.equal(checkCallback(consent, "localhost:40185/auth/callback?code=abc&state=ST4TE"), "http://localhost:40185/auth/callback?code=abc&state=ST4TE", "copied without the scheme");
});

test("anything else is refused: another port, host, path, scheme, state, no code, Google's error, not a URL", () => {
  for (const bad of [
    "http://localhost:40186/auth/callback?code=abc&state=ST4TE",
    "http://evil.example:40185/auth/callback?code=abc&state=ST4TE",
    "http://localhost:40185/other?code=abc&state=ST4TE",
    "https://localhost:40185/auth/callback?code=abc&state=ST4TE",
    "http://localhost:40185/auth/callback?code=abc&state=OTHER",
    "http://localhost:40185/auth/callback?state=ST4TE",
    "http://localhost:40185/auth/callback?code=abc&state=ST4TE&error=access_denied",
    "localhost:40185/auth/callback",
    "ftp://localhost:40185/auth/callback?code=abc&state=ST4TE",
    "",
  ])
    assert.throws(
      () => checkCallback(consent, bad),
      (e) => e instanceof AntigravityError && e.status === 400,
      bad,
    );
});

test("agy models: slug and label per line (tabs when piped, spaces in a terminal), deduped, junk skipped", () => {
  const out = "gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-3.8-flash-medium   Gemini 3.8 Flash (Medium)\n\nUsage: agy models\nbad slug!\tx\ngemini-4-neon-high\tagain\n";
  assert.deepEqual(parseAgyModels(out), [
    { model: "gemini-4-neon-high", name: "Gemini 4 Neon (High)" },
    { model: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
  ]);
});
