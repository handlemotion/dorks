// Each member's own model credential for their dorks (docs/model-credentials.md). A dork's brain (brain.ts) bills the member it runs
// for: their Anthropic, xAI or Gemini API key, or the OpenRouter key its PKCE sign-in gives. Never a team's or Dorks' own credential,
// and never a Claude or ChatGPT plan token: those terms do not let a hosted app use them (docs/research/dork-architecture-2026.md).
//
// The member connects one from chat. A dork with none answers its first message with the connect card: a platform-custody input
// request (inputs.ts), so the key goes from the form to here and nowhere else (not to the model, not to the transcript, not to any
// box's env), with the OpenRouter sign-in as the card's link. Keys are sealed under a key derived for the member (secrets.ts sealOrg),
// in user_model_credentials (migration 0063), apart from org secrets, which boxes receive as env.
import { isModelProvider, MODEL_CREDENTIAL_CUSTODY, MODEL_PROVIDER_INFO, MODEL_PROVIDERS, modelKeyField, type ModelProvider } from "@dorks/shared/modelProviders";
import type { InputField } from "@dorks/shared";
import { brainOf } from "./brainRef";
import type { RuntimeEnv } from "./env";
import { InputError, requestPlatformInput, settlePlatformInput } from "./inputs";
import { dispatch, getSession, type SessionRow } from "./lifecycle";
import { openOrg, sealOrg } from "./secrets";

export type ModelCredential = { provider: ModelProvider; key: string };

/** The member a dork's brain bills: who it runs for, else who started it. */
export const brainUser = (s: Pick<SessionRow, "account_user_id"> & { created_by?: string | null }) => s.account_user_id ?? s.created_by ?? null;

const keyring = (userId: string) => "user:" + userId;
const purpose = (p: ModelProvider) => "model-credential|" + p;

/** The member's active credential, or null when they have connected none. */
export async function activeCredential(env: RuntimeEnv, userId: string | null): Promise<ModelCredential | null> {
  if (!userId) return null;
  const r = await env.DB.prepare("select provider, value_enc from user_model_credentials where user_id = ? order by active desc, updated_at desc limit 1")
    .bind(userId)
    .first<{ provider: string; value_enc: string }>();
  if (!r || !isModelProvider(r.provider)) return null;
  return { provider: r.provider, key: await openOrg(env, keyring(userId), purpose(r.provider), r.value_enc) };
}

/** Which providers the member has connected, the active one first. Never a value. */
export async function connectedProviders(env: RuntimeEnv, userId: string): Promise<ModelProvider[]> {
  const { results } = await env.DB.prepare("select provider from user_model_credentials where user_id = ? order by active desc, updated_at desc").bind(userId).all<{ provider: string }>();
  return results.map((r) => r.provider).filter(isModelProvider);
}

/** Keeps the member's key for `provider` and makes it the one their dorks think with. */
export async function saveModelCredential(env: RuntimeEnv, userId: string, provider: ModelProvider, key: string) {
  const enc = await sealOrg(env, keyring(userId), purpose(provider), key);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare("update user_model_credentials set active = 0 where user_id = ?").bind(userId),
    env.DB.prepare(
      "insert into user_model_credentials (user_id, provider, value_enc, active, created_at, updated_at) values (?1, ?2, ?3, 1, ?4, ?4) on conflict (user_id, provider) do update set value_enc = ?3, active = 1, updated_at = ?4",
    ).bind(userId, provider, enc, now),
  ]);
}

export async function forgetModelCredentials(env: RuntimeEnv, userId: string) {
  await env.DB.batch([env.DB.prepare("delete from user_model_credentials where user_id = ?").bind(userId), env.DB.prepare("delete from model_oauth_states where user_id = ?").bind(userId)]);
}

// ---------------------------------------------------------------- the connect card

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const random = (n: number) => b64url(crypto.getRandomValues(new Uint8Array(n)));
export const pkceChallenge = async (verifier: string) => b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

export const OPENROUTER_CALLBACK = "/oauth/openrouter/callback";
const OPENROUTER_AUTH = "https://openrouter.ai/auth";
const OPENROUTER_KEYS = "https://openrouter.ai/api/v1/auth/keys";

/** The card's key fields: one masked field per key provider, each optional (one is enough). */
export const keyFields = (): InputField[] =>
  MODEL_PROVIDERS.filter((p) => MODEL_PROVIDER_INFO[p].connect === "key").map((p) => {
    const info = MODEL_PROVIDER_INFO[p];
    return {
      name: modelKeyField(p),
      label: info.label,
      kind: "secret" as const,
      optional: true,
      ...(info.prefix ? { description: info.prefix + "…" } : {}),
      ...(info.keyUrl ? { url: info.keyUrl } : {}),
    };
  });

/**
 * Asks the member for a model credential in the dork's thread, once: returns the input_request event to write, or null when a card
 * is already waiting. The OpenRouter sign-in is the card's link when this Worker has a public https origin (BETTER_AUTH_URL).
 */
export async function connectCard(env: RuntimeEnv, s: SessionRow): Promise<Record<string, unknown> | null> {
  const waiting = await env.DB.prepare("select id from runtime_input_requests where session_id = ? and custody = ? and status = 'pending' and expires_at > ? limit 1")
    .bind(s.id, MODEL_CREDENTIAL_CUSTODY, Date.now())
    .first<{ id: string }>();
  if (waiting) return null;
  const user = brainUser(s);
  if (!user) return null;
  const origin = env.BETTER_AUTH_URL ? new URL(env.BETTER_AUTH_URL).origin : null;
  const state = random(24);
  const verifier = random(48);
  const link = origin?.startsWith("https://")
    ? {
        label: "Sign in with OpenRouter",
        url: `${OPENROUTER_AUTH}?${new URLSearchParams({ callback_url: `${origin}${OPENROUTER_CALLBACK}/${state}`, code_challenge: await pkceChallenge(verifier), code_challenge_method: "S256" }).toString()}`,
      }
    : undefined;
  const r = await requestPlatformInput(env, s, MODEL_CREDENTIAL_CUSTODY, {
    title: "Connect a model",
    description: "Paste one key, or sign in with OpenRouter. It bills your own account, and the dork never sees it.",
    fields: keyFields(),
    ...(link ? { link } : {}),
  });
  if (link)
    await env.DB.prepare("insert into model_oauth_states (state, user_id, session_id, request_id, verifier, expires_at) values (?, ?, ?, ?, ?, ?)")
      .bind(state, user, s.id, r.requestId, verifier, Date.now() + 24 * 3600_000)
      .run();
  return r.event;
}

/** Whether the provider takes the key: a 401 or 403 says no; anything else (a network failure, a 5xx) is not held against it. */
async function keyWorks(provider: ModelProvider, key: string, f: typeof fetch = fetch): Promise<boolean> {
  const req: [string, Record<string, string>] | null =
    provider === "anthropic"
      ? ["https://api.anthropic.com/v1/models", { "x-api-key": key, "anthropic-version": "2023-06-01" }]
      : provider === "xai"
        ? ["https://api.x.ai/v1/models", { authorization: "Bearer " + key }]
        : provider === "google"
          ? ["https://generativelanguage.googleapis.com/v1beta/models", { "x-goog-api-key": key }]
          : provider === "openrouter"
            ? ["https://openrouter.ai/api/v1/key", { authorization: "Bearer " + key }]
            : null;
  if (!req) return true;
  try {
    const res = await f(req[0], { headers: req[1], signal: AbortSignal.timeout(8_000) });
    return res.status !== 401 && res.status !== 403;
  } catch {
    return true;
  }
}

/** The connect card was answered (inputs.ts answerInput): keep the key(s) given, then let the dork think. */
export async function modelCredentialAnswered(env: RuntimeEnv, s: SessionRow, values: Map<string, string>, by: string, f: typeof fetch = fetch) {
  const user = brainUser(s);
  if (!user || by !== user) throw new InputError("forbidden", "Only the member this dork works for can connect its model: it bills their account.");
  const given = MODEL_PROVIDERS.flatMap((p) => {
    const v = values.get(modelKeyField(p))?.trim();
    return v ? [{ provider: p, key: v }] : [];
  });
  if (!given.length) throw new InputError("invalid", "Paste one key, or sign in with OpenRouter.");
  for (const g of given) {
    const info = MODEL_PROVIDER_INFO[g.provider];
    if (info.prefix && !g.key.startsWith(info.prefix)) throw new InputError("invalid", `That doesn't look like an ${info.label} (it starts with ${info.prefix}).`);
    if (env.PI_BRAIN_MODEL !== "scripted" && !(await keyWorks(g.provider, g.key, f))) throw new InputError("invalid", `${info.label.replace(/ API key$/, "")} did not accept that key.`);
  }
  // The first one filled in is the one the dork thinks with: save it last.
  for (const g of [...given].reverse()) await saveModelCredential(env, user, g.provider, g.key);
  await wakeBrain(env, s.id);
}

/**
 * The member's dork has a model now: the messages it held run (brain.ts resume). The card can outlive the dork's idle time, so the
 * session is woken and its turn started first (as a message would: the sleep timer is cancelled and it reads as working).
 */
async function wakeBrain(env: RuntimeEnv, sessionId: string) {
  await dispatch(env, sessionId, { t: "user_message" }).catch((e: unknown) => console.error("model credentials: could not wake the dork", e instanceof Error ? e.message.slice(0, 200) : e));
  await brainOf(env, sessionId)
    .resume(sessionId)
    .catch((e: unknown) => console.error("model credentials: could not wake the brain", e instanceof Error ? e.message.slice(0, 200) : e));
}

/**
 * OpenRouter's PKCE sign-in came back (GET /oauth/openrouter/callback/:state?code=): the single-use state names the member, the
 * dork and the card; the code and verifier become the member's OpenRouter key, and the card is answered.
 */
export async function finishOpenRouter(env: RuntimeEnv, state: string, code: string | undefined, f: typeof fetch = fetch): Promise<{ ok: boolean; message: string }> {
  const row = await env.DB.prepare("delete from model_oauth_states where state = ? returning *")
    .bind(state)
    .first<{ user_id: string; session_id: string; request_id: string; verifier: string; expires_at: number }>();
  if (!row || row.expires_at < Date.now()) return { ok: false, message: "This sign-in link has expired. Ask your dork for a new one." };
  if (!code) return { ok: false, message: "OpenRouter did not finish the sign-in." };
  const s = await getSession(env, row.session_id);
  if (!s || s.deleting) return { ok: false, message: "This dork no longer exists." };
  let key: string | undefined;
  try {
    const res = await f(OPENROUTER_KEYS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code, code_verifier: row.verifier, code_challenge_method: "S256" }),
      signal: AbortSignal.timeout(10_000),
    });
    key = res.ok ? ((await res.json()) as { key?: string }).key : undefined;
  } catch {}
  if (!key) return { ok: false, message: "OpenRouter did not give Dorks a key. Try the sign-in again." };
  await saveModelCredential(env, row.user_id, "openrouter", key);
  await settlePlatformInput(env, row.request_id, row.user_id);
  await wakeBrain(env, s.id);
  return { ok: true, message: "OpenRouter is connected. Your dork is answering in Dorks; you can close this tab." };
}
