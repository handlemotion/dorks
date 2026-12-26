// Dictation (docs/dictation.md): a member says a prompt instead of typing it. It runs on Dorks' own account with the speech-to-text
// provider, where the workspace's plan includes it (PLAN_CONFIG.dictation in src/entitlements.ts): the Worker secrets
// DICTATION_ELEVENLABS_API_KEY and, for apps from before ElevenLabs, DICTATION_GOOGLE_API_KEY. It is a courtesy and is not metered. Three things keep the key from being abused: one recording has a
// length, a member starts only so many a minute and a day, and each recording leaves one log line (the member and its seconds), so
// a bill that jumps can be traced.
// The key never reaches a model, a transcript, a box, a log or a browser. For each recording the browser asks for a grant: the
// provider's short-lived token, good for one stream and locked to transcription, which it uses to send the microphone straight to
// the provider. No audio and no transcript passes through this Worker, and nothing is stored.
import {
  DICTATION_PROVIDER_INFO,
  DICTATION_PROVIDERS,
  dictationLanguages,
  type DictationFailure,
  type DictationGrant,
  type DictationProviderId,
  type DictationSettings,
} from "@dorks/shared/dictation";
import { PLAN_CONFIG, planForOrg, type DictationPlan } from "../entitlements";
import { rateLimit } from "../util";
import type { RuntimeEnv } from "./env";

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
  /**
   * Trades the key for what one recording may use, for `seconds` at most (the provider's own session length without it). Throws
   * DictationError; never puts the key in a message. `origin`: the provider's API somewhere else (a local fake in development).
   */
  grant(key: string, opts: { languages: string[]; now?: number; seconds?: number; origin?: string }, f?: typeof fetch): Promise<DictationGrant>;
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
  async grant(key, { languages, now = Date.now(), seconds, origin = GOOGLE }, f = fetch) {
    const info = DICTATION_PROVIDER_INFO.google;
    const startBy = now + START_MS;
    // A shorter recording is ours to end (the browser accepts it by itself at expiresAt): the token outlives it by the minute a
    // recording has to start, so a slow start does not cut the last words off.
    const capped = seconds !== undefined && seconds * 1000 < sessionMs("google");
    const expiresAt = now + (capped ? seconds * 1000 : sessionMs("google"));
    let res: Response;
    try {
      res = await f(`${origin}/${GOOGLE_API}/auth_tokens`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          uses: 1,
          expireTime: new Date(capped ? expiresAt + START_MS : expiresAt).toISOString(),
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
    if (await googleRefused(res.clone())) throw new DictationError("key_refused", "Google did not accept the API key.");
    if (res.status === 429) throw new DictationError("limit", "The Google API key is over its rate limit.");
    const token = res.ok ? ((await res.json().catch(() => null)) as { name?: unknown } | null)?.name : undefined;
    if (typeof token !== "string" || !token) {
      // The status only: a provider's error body is not ours to log.
      console.error("dictation: Google made no token", res.status);
      throw new DictationError("provider", "Google could not start dictation. Try again in a moment.");
    }
    return { provider: "google", model: info.model, token, apiVersion: GOOGLE_API, startBy, expiresAt, languages, ...(capped ? { maxSeconds: seconds } : {}) };
  },
};

const ELEVENLABS = "https://api.elevenlabs.io";

/**
 * Scribe v3 Live on ElevenLabs' realtime WebSocket. The grant is a single-use token (`POST /v1/single-use-token/realtime_scribe`)
 * whose session ElevenLabs ends after the recording's length and a minute. The token does not lock the model or the settings: those
 * are in the `url` made here, so they change without an app release.
 */
const elevenlabs: DictationProvider = {
  async grant(key, { now = Date.now(), seconds, origin = ELEVENLABS }, f = fetch) {
    const info = DICTATION_PROVIDER_INFO.elevenlabs;
    const length = Math.min(seconds ?? Infinity, info.sessionMinutes * 60);
    let res: Response;
    try {
      res = await f(`${origin}/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${length + START_MS / 1000}`, {
        method: "POST",
        headers: { "xi-api-key": key },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new DictationError("provider", "ElevenLabs did not answer. Try again in a moment.");
    }
    if (res.status === 401 || res.status === 403) throw new DictationError("key_refused", "ElevenLabs did not accept the API key.");
    if (res.status === 429) throw new DictationError("limit", "The ElevenLabs API key is over its rate limit.");
    const token = res.ok ? ((await res.json().catch(() => null)) as { token?: unknown } | null)?.token : undefined;
    if (typeof token !== "string" || !token) {
      // The status only: a provider's error body is not ours to log.
      console.error("dictation: ElevenLabs made no token", res.status);
      throw new DictationError("provider", "ElevenLabs could not start dictation. Try again in a moment.");
    }
    // No language: the model detects it, and follows a speaker who switches. A pause makes what was said final.
    const query = new URLSearchParams({ model_id: info.model, audio_format: "pcm_16000", commit_strategy: "vad", token });
    return {
      provider: "elevenlabs",
      model: info.model,
      token,
      url: `${origin.replace(/^http/, "ws")}/v1/speech-to-text/realtime?${query.toString()}`,
      startBy: now + START_MS,
      expiresAt: now + length * 1000,
      languages: [],
      maxSeconds: length,
    };
  },
};

export const PROVIDERS: Record<DictationProviderId, DictationProvider> = { elevenlabs, google };

/** Dorks' own key with a provider. Read only to make a token: never returned, logged or put in a message. */
const dorksKey = (env: RuntimeEnv, provider: DictationProviderId) => (provider === "elevenlabs" ? env.DICTATION_ELEVENLABS_API_KEY : env.DICTATION_GOOGLE_API_KEY)?.trim() || null;
/** The providers this server has a key for, the preferred one first. */
const offered = (env: RuntimeEnv) => DICTATION_PROVIDERS.filter((p) => dorksKey(env, p));
/** Development only: a stand-in for the provider's API (scripts/fake-*-dictation.mjs). */
const origin = (env: RuntimeEnv, provider: DictationProviderId) =>
  (env.DEV === "1" && (provider === "elevenlabs" ? env.DICTATION_ELEVENLABS_URL : env.DICTATION_GOOGLE_URL)?.replace(/\/+$/, "")) || undefined;

const DAY_MS = 86_400_000;

/** What the workspace's plan includes of dictation on this server: null without a key of Dorks', and on a plan that includes none. */
const orgDictation = async (env: RuntimeEnv, orgId: string): Promise<DictationPlan | null> => (offered(env).length ? PLAN_CONFIG[await planForOrg(env, orgId)].dictation : null);

/** What Settings and the composer read, for this workspace: the provider and what the next recording runs on. */
export async function dictationSettings(env: RuntimeEnv, orgId: string): Promise<DictationSettings> {
  return { provider: offered(env)[0] ?? DICTATION_PROVIDERS[0], via: (await orgDictation(env, orgId)) ? "plan" : "none" };
}

/** A grant on Dorks' key for a member of a workspace whose plan includes dictation: one recording of the plan's length. */
async function planGrant(env: RuntimeEnv, plan: DictationPlan, provider: DictationProviderId, userId: string, languages: string[], f: typeof fetch, now: number): Promise<DictationGrant> {
  if (!(await rateLimit(env.DB, "dictation-day:" + userId, plan.recordingsPerDay, DAY_MS)))
    throw new DictationError("limit", `That's ${plan.recordingsPerDay} recordings today, the most a day on the included dictation. It starts again tomorrow.`);
  const seconds = plan.recordingMinutes * 60;
  try {
    return { ...(await PROVIDERS[provider].grant(dorksKey(env, provider)!, { languages, now, seconds, origin: origin(env, provider) }, f)), via: "plan", maxSeconds: seconds };
  } catch (e) {
    if (!(e instanceof DictationError) || e.code === "provider") throw e;
    // Dorks' own key refused or over its limit is ours to fix, not the member's: the status only, never the key.
    console.error(`dictation: ${DICTATION_PROVIDER_INFO[provider].label} turned the plan's key down`, e.code);
    throw new DictationError("provider", e.code === "limit" ? "Dictation is busy right now. Try again in a minute." : "Dictation is not available right now. Try again later.");
  }
}

/**
 * A grant for one recording, on Dorks' key where the workspace's plan includes dictation. `languages` is what the browser prefers
 * (`navigator.languages`); only locales the model lists become hints. `speaks` is the providers the app can stream to: one from
 * before ElevenLabs names none and only knows Google. Throws DictationError: "not_included" on any other plan.
 */
export async function dictationGrant(
  env: RuntimeEnv,
  orgId: string,
  userId: string,
  languages: readonly unknown[],
  f: typeof fetch = fetch,
  now = Date.now(),
  speaks: readonly unknown[] = ["google"],
): Promise<DictationGrant> {
  const plan = await orgDictation(env, orgId);
  if (!plan) throw new DictationError("not_included", "Dictation is included with Dorks Teams.");
  const provider = offered(env).find((p) => speaks.includes(p));
  if (!provider) throw new DictationError("provider", "Update Dorks to use dictation.");
  return planGrant(env, plan, provider, userId, dictationLanguages(languages), f, now);
}

/**
 * A recording on the plan is over: `seconds` is how long the browser listened. It becomes the recording's one log line, which is
 * all that is kept of it, so that what Dorks' key is billed can be traced to a member. No audio passes through here, so the number
 * is the browser's word, held to the plan's length for a recording. Returns the seconds logged; null (and no line) when the
 * member's recordings are not on the plan.
 */
export async function dictationRecorded(env: RuntimeEnv, orgId: string, userId: string, seconds: unknown): Promise<number | null> {
  const plan = await orgDictation(env, orgId);
  if (!plan) return null;
  const most = plan.recordingMinutes * 60;
  const said = typeof seconds === "number" && Number.isFinite(seconds) ? Math.ceil(seconds) : most;
  const counted = Math.max(0, Math.min(said, most));
  console.log(`dictation: recording org=${orgId} member=${userId} seconds=${counted}`);
  return counted;
}
