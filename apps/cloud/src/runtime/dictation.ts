// Dictation (docs/dictation.md): a member says a prompt instead of typing it. It runs on Dorks' own account with the speech-to-text
// provider, where the workspace's plan includes it (PLAN_CONFIG.dictation in src/entitlements.ts): the Worker secret
// DICTATION_GOOGLE_API_KEY. It is a courtesy and is not metered. Three things keep the key from being abused: one recording has a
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

export const PROVIDERS: Record<DictationProviderId, DictationProvider> = { google };
/** The provider recordings run on. */
const OFFERED: DictationProviderId = DICTATION_PROVIDERS[0];

/** Dorks' own key with the provider. Read only to make a token: never returned, logged or put in a message. */
const dorksKey = (env: RuntimeEnv) => env.DICTATION_GOOGLE_API_KEY?.trim() || null;
/** Development only: a stand-in for Google's API (scripts/fake-google-dictation.mjs). */
const origin = (env: RuntimeEnv) => (env.DEV === "1" && env.DICTATION_GOOGLE_URL ? env.DICTATION_GOOGLE_URL.replace(/\/+$/, "") : undefined);

const DAY_MS = 86_400_000;

/** What the workspace's plan includes of dictation on this server: null without Dorks' key, and on a plan that includes none. */
const orgDictation = async (env: RuntimeEnv, orgId: string): Promise<DictationPlan | null> => (dorksKey(env) ? PLAN_CONFIG[await planForOrg(env, orgId)].dictation : null);

/** What Settings and the composer read, for this workspace: the provider and what the next recording runs on. */
export async function dictationSettings(env: RuntimeEnv, orgId: string): Promise<DictationSettings> {
  return { provider: OFFERED, via: (await orgDictation(env, orgId)) ? "plan" : "none" };
}

/** A grant on Dorks' key for a member of a workspace whose plan includes dictation: one recording of the plan's length. */
async function planGrant(env: RuntimeEnv, plan: DictationPlan, userId: string, languages: string[], f: typeof fetch, now: number): Promise<DictationGrant> {
  if (!(await rateLimit(env.DB, "dictation-day:" + userId, plan.recordingsPerDay, DAY_MS)))
    throw new DictationError("limit", `That's ${plan.recordingsPerDay} recordings today, the most a day on the included dictation. It starts again tomorrow.`);
  const seconds = plan.recordingMinutes * 60;
  try {
    return { ...(await PROVIDERS[OFFERED].grant(dorksKey(env)!, { languages, now, seconds, origin: origin(env) }, f)), via: "plan", maxSeconds: seconds };
  } catch (e) {
    if (!(e instanceof DictationError) || e.code === "provider") throw e;
    // Dorks' own key refused or over its limit is ours to fix, not the member's: the status only, never the key.
    console.error("dictation: Google turned the plan's key down", e.code);
    throw new DictationError("provider", e.code === "limit" ? "Dictation is busy right now. Try again in a minute." : "Dictation is not available right now. Try again later.");
  }
}

/**
 * A grant for one recording, on Dorks' key where the workspace's plan includes dictation. `languages` is what the browser prefers
 * (`navigator.languages`); only locales the model lists become hints. Throws DictationError: "not_included" on any other plan.
 */
export async function dictationGrant(env: RuntimeEnv, orgId: string, userId: string, languages: readonly unknown[], f: typeof fetch = fetch, now = Date.now()): Promise<DictationGrant> {
  const plan = await orgDictation(env, orgId);
  if (!plan) throw new DictationError("not_included", "Dictation is included with Dorks Teams.");
  return planGrant(env, plan, userId, dictationLanguages(languages), f, now);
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
