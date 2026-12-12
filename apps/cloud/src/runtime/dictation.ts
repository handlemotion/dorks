// Dictation (docs/dictation.md): a member says a prompt instead of typing it, on their own speech-to-text account. Their key is
// sealed under a key derived for the member (secrets.ts sealOrg), in user_dictation_credentials (migration 0075), like a model
// credential: it never reaches a model, a transcript, a box or a log, and never goes back to a browser. For each recording the
// browser asks for a grant: the provider's short-lived token, good for one stream and locked to transcription, which it uses to
// send the microphone straight to the provider. No audio and no transcript passes through this Worker, and nothing is stored.
import {
  DICTATION_PROVIDER_INFO,
  DICTATION_PROVIDERS,
  dictationLanguages,
  isDictationProvider,
  type DictationFailure,
  type DictationGrant,
  type DictationProviderId,
  type DictationSettings,
} from "@dorks/shared/dictation";
import type { RuntimeEnv } from "./env";
import { openOrg, sealOrg } from "./secrets";

export class DictationError extends Error {
  constructor(
    readonly code: DictationFailure,
    message: string,
  ) {
    super(message);
  }
}

/** One speech-to-text service. Another provider implements this and joins PROVIDERS (and `DICTATION_PROVIDERS` in @dorks/shared). */
export interface DictationProvider {
  /** Whether the provider takes the key: a refusal says no; anything else (a network failure, a 5xx) is not held against it. */
  keyWorks(key: string, f?: typeof fetch): Promise<boolean>;
  /** Trades the key for what one recording may use. Throws DictationError; never puts the key in a message. */
  grant(key: string, opts: { languages: string[]; now?: number }, f?: typeof fetch): Promise<DictationGrant>;
}

const GOOGLE = "https://generativelanguage.googleapis.com";
/** The Gemini API version ephemeral tokens and the Live API's constrained endpoint are on. */
const GOOGLE_API = "v1beta";
/** A recording has a minute to start (the token's first and only use)... */
const START_MS = 60_000;
/** ...and the model's session length to run, with a minute to spare so the model ends it, not the token. */
const sessionMs = (p: DictationProviderId) => (DICTATION_PROVIDER_INFO[p].sessionMinutes + 1) * 60_000;

/** Google says a key is bad with a 400 `API_KEY_INVALID`, or a 401 or 403. */
async function googleRefused(res: Response): Promise<boolean> {
  if (res.status === 401 || res.status === 403) return true;
  if (res.status !== 400) return false;
  const text = await res.text().catch(() => "");
  return /API_KEY_INVALID|API key not valid/i.test(text);
}

/**
 * Gemini Transcribe Live 1 on the Gemini Live API. The grant is an ephemeral token (`POST /v1beta/auth_tokens`): one use, and its
 * setup (the model, text out, input transcription with the language hints) is locked into it, so whoever holds it can only stream
 * audio to be transcribed, for one session. The body is what Google's SDK sends for `authTokens.create` with `liveConnectConstraints`.
 */
const google: DictationProvider = {
  async keyWorks(key, f = fetch) {
    try {
      const res = await f(`${GOOGLE}/${GOOGLE_API}/models?pageSize=1`, { headers: { "x-goog-api-key": key }, signal: AbortSignal.timeout(8_000) });
      return !(await googleRefused(res));
    } catch {
      return true;
    }
  },
  async grant(key, { languages, now = Date.now() }, f = fetch) {
    const info = DICTATION_PROVIDER_INFO.google;
    const startBy = now + START_MS;
    const expiresAt = now + sessionMs("google");
    let res: Response;
    try {
      res = await f(`${GOOGLE}/${GOOGLE_API}/auth_tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          uses: 1,
          expireTime: new Date(expiresAt).toISOString(),
          newSessionExpireTime: new Date(startBy).toISOString(),
          bidiGenerateContentSetup: {
            model: "models/" + info.model,
            generationConfig: { responseModalities: ["TEXT"] },
            // Hints, not a restriction: with none the model detects the language (88 of them, and switches mid-sentence).
            inputAudioTranscription: languages.length ? { languageCodes: languages } : {},
          },
        }),
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new DictationError("provider", "Google did not answer. Try again in a moment.");
    }
    if (await googleRefused(res.clone())) throw new DictationError("key_refused", "Google did not accept your API key. Replace it in Settings › Connections.");
    if (res.status === 429) throw new DictationError("limit", "Your Google API key is over its rate limit. Try again in a minute.");
    const token = res.ok ? ((await res.json().catch(() => null)) as { name?: unknown } | null)?.name : undefined;
    if (typeof token !== "string" || !token) {
      // The status only: a provider's error body is not ours to log.
      console.error("dictation: Google made no token", res.status);
      throw new DictationError("provider", "Google could not start dictation. Try again in a moment.");
    }
    return { provider: "google", model: info.model, token, apiVersion: GOOGLE_API, startBy, expiresAt, languages };
  },
};

export const PROVIDERS: Record<DictationProviderId, DictationProvider> = { google };
/** The provider Settings offers a member with no key yet. */
const OFFERED: DictationProviderId = DICTATION_PROVIDERS[0];

const keyring = (userId: string) => "user:" + userId;
const purpose = (p: DictationProviderId) => "dictation-credential|" + p;

/** The member's dictation key, the most recently saved provider's; null when they have connected none. */
export async function dictationKey(env: RuntimeEnv, userId: string): Promise<{ provider: DictationProviderId; key: string } | null> {
  const r = await env.DB.prepare("select provider, value_enc from user_dictation_credentials where user_id = ? order by updated_at desc limit 1")
    .bind(userId)
    .first<{ provider: string; value_enc: string }>();
  if (!r || !isDictationProvider(r.provider)) return null;
  return { provider: r.provider, key: await openOrg(env, keyring(userId), purpose(r.provider), r.value_enc) };
}

/** What Settings and the composer read: the provider and whether a key is saved. Reads no value. */
export async function dictationSettings(env: RuntimeEnv, userId: string): Promise<DictationSettings> {
  const r = await env.DB.prepare("select provider from user_dictation_credentials where user_id = ? order by updated_at desc limit 1").bind(userId).first<{ provider: string }>();
  return r && isDictationProvider(r.provider) ? { provider: r.provider, connected: true } : { provider: OFFERED, connected: false };
}

/** A key as pasted: one token of printable characters, short enough to be a key. */
const KEY_SHAPE = /^[\x21-\x7e]{8,512}$/;

/** Keeps the member's key for `provider` once the provider takes it. Throws DictationError("key_refused") otherwise. */
export async function saveDictationKey(env: RuntimeEnv, userId: string, provider: DictationProviderId, key: string, f: typeof fetch = fetch) {
  const label = DICTATION_PROVIDER_INFO[provider].label;
  if (!KEY_SHAPE.test(key)) throw new DictationError("key_refused", `That doesn't look like a ${label} API key.`);
  if (!(await PROVIDERS[provider].keyWorks(key, f))) throw new DictationError("key_refused", `${label} did not accept that key.`);
  const enc = await sealOrg(env, keyring(userId), purpose(provider), key);
  await env.DB.prepare(
    "insert into user_dictation_credentials (user_id, provider, value_enc, created_at, updated_at) values (?1, ?2, ?3, ?4, ?4) on conflict (user_id, provider) do update set value_enc = ?3, updated_at = ?4",
  )
    .bind(userId, provider, enc, Date.now())
    .run();
}

export async function forgetDictationKey(env: RuntimeEnv, userId: string) {
  await env.DB.prepare("delete from user_dictation_credentials where user_id = ?").bind(userId).run();
}

/**
 * A grant for one recording on the member's own key. `languages` is what the browser prefers (`navigator.languages`); only locales
 * the model lists become hints. Throws DictationError: "no_key" when the member has connected none.
 */
export async function dictationGrant(env: RuntimeEnv, userId: string, languages: readonly unknown[], f: typeof fetch = fetch): Promise<DictationGrant> {
  const mine = await dictationKey(env, userId);
  if (!mine) throw new DictationError("no_key", "Connect a Google API key in Settings › Connections to dictate.");
  return PROVIDERS[mine.provider].grant(mine.key, { languages: dictationLanguages(languages) }, f);
}
