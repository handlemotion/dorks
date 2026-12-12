// Dictation: a member says a prompt instead of typing it (docs/dictation.md). The speech-to-text runs with a provider, on Dorks'
// account where the workspace's plan includes it or on the member's own (their key, their bill), which wins when both are there.
// The key stays in the Worker either way: for each recording the browser gets a short-lived grant and streams the microphone
// straight to the provider with it. Kept apart from the rest of @dorks/shared so the web app and the Worker can import just this
// (`@dorks/shared/dictation`).

/** The providers a member can connect, in the order Settings lists them. Another one slots in here and in the two provider maps. */
export const DICTATION_PROVIDERS = ["google"] as const;
export type DictationProviderId = (typeof DICTATION_PROVIDERS)[number];
/**
 * What a grant can name: a real provider, the mock app's scripted one (no key, no microphone, no network), or the browser's own
 * speech recognition (the Web Speech API), whose grant the web app makes for itself: no server is asked.
 */
export type DictationSource = DictationProviderId | "mock" | "browser";

export type DictationProviderInfo = {
  /** Whose account the key is. */
  label: string;
  /** What the Connect dialog calls the key. */
  keyLabel: string;
  /** Where the member makes one. */
  keyUrl: string;
  /** The provider's id of the streaming transcription model, and its name. */
  model: string;
  modelName: string;
  /** How long one recording may run before the provider ends it. */
  sessionMinutes: number;
};

export const DICTATION_PROVIDER_INFO: Record<DictationProviderId, DictationProviderInfo> = {
  // Gemini Transcribe Live 1 on the Gemini Live API (released 2026-12-10): interim and final transcripts, punctuation, 88 languages
  // with detection, 10 minutes a session, and ephemeral tokens for a browser (aistudio.google.com/docs/live-api/live-transcribe).
  google: { label: "Google", keyLabel: "Gemini API Key", keyUrl: "https://aistudio.google.com/apikey", model: "gemini-transcribe-live-1", modelName: "Gemini Transcribe Live 1", sessionMinutes: 10 },
};

export const isDictationProvider = (p: unknown): p is DictationProviderId => typeof p === "string" && (DICTATION_PROVIDERS as readonly string[]).includes(p);

/** What a recording runs on: the workspace's plan (Dorks' account with the provider), the member's own key, or neither. */
export type DictationVia = "plan" | "key" | "none";

/**
 * Settings' view of dictation for the reader: the provider on offer and whether their own key is saved (`connected`), never a
 * value. `via` is what their next recording runs on; it is absent from a Worker older than the plan's dictation.
 */
export type DictationSettings = { provider: DictationSource; connected: boolean; via?: DictationVia };

/** What one recording runs on: a token the provider takes instead of the key, good for one session and only for transcription. */
export type DictationGrant = {
  provider: DictationSource;
  model: string;
  /** The provider's short-lived token. Never the member's key. */
  token: string;
  /** The provider API version the token was made for. */
  apiVersion?: string;
  /** Epoch ms after which a new stream is refused: the recording has to start before it. */
  startBy: number;
  /** Epoch ms after which the provider stops taking audio. */
  expiresAt: number;
  /** The language hints the token carries (BCP-47); empty: the model detects the language. */
  languages: string[];
  /** Whose account it is on: the plan's (the browser reports its end, `POST /api/dictation/session/end`) or the member's own key. */
  via?: "plan" | "key";
  /** How long this recording may run, when that is shorter than the provider's own session. */
  maxSeconds?: number;
};

/** The Worker's error codes on the dictation routes, which the composer turns into its own lines. */
export type DictationFailure = "no_key" | "key_refused" | "limit" | "provider";

/**
 * The locales Gemini Transcribe Live 1 lists (aistudio.google.com/docs/models/gemini-transcribe-live-1), a language's usual one
 * first. Only these are sent as hints: the model detects the language by itself, also when it is none of the hints.
 */
const LOCALES = [
  "af-ZA",
  "am-ET",
  "ar-EG",
  "hy-AM",
  "as-IN",
  "az-AZ",
  "be-BY",
  "bn-BD",
  "bn-IN",
  "bs-BA",
  "bg-BG",
  "my-MM",
  "ca-ES",
  "ceb",
  "km-KH",
  "hr-HR",
  "cs-CZ",
  "da-DK",
  "nl-NL",
  "en-US",
  "en-GB",
  "en-IN",
  "et-EE",
  "fa-IR",
  "fil-PH",
  "fi-FI",
  "fr-FR",
  "gl-ES",
  "ka-GE",
  "de-DE",
  "el-GR",
  "gu-IN",
  "ha-NG",
  "he-IL",
  "hi-IN",
  "hu-HU",
  "is-IS",
  "id-ID",
  "it-IT",
  "ja-JP",
  "jv-ID",
  "kea-CV",
  "kn-IN",
  "kk-KZ",
  "ko-KR",
  "ky-KG",
  "lv-LV",
  "ln-CD",
  "lt-LT",
  "mk-MK",
  "ms-MY",
  "ml-IN",
  "mt-MT",
  "mr-IN",
  "mn-MN",
  "ne-NP",
  "nb-NO",
  "or-IN",
  "pl-PL",
  "pt-BR",
  "pt-PT",
  "pa-IN",
  "ro-RO",
  "ru-RU",
  "sr-RS",
  "sk-SK",
  "sl-SI",
  "es-ES",
  "es-419",
  "es-US",
  "sw-KE",
  "sv-SE",
  "tg-TJ",
  "te-IN",
  "th-TH",
  "tr-TR",
  "uk-UA",
  "uz-UZ",
  "vi-VN",
  "cmn-Hans-CN",
  "yue-Hant-HK",
] as const;
const BY_TAG = new Map<string, string>(LOCALES.map((l) => [l.toLowerCase(), l]));
const BY_LANGUAGE = new Map<string, string>();
for (const l of LOCALES) if (!BY_LANGUAGE.has(l.split("-")[0]!.toLowerCase())) BY_LANGUAGE.set(l.split("-")[0]!.toLowerCase(), l);
/** Browser tags that name a listed locale another way. */
const ALIASES: Record<string, string> = {
  zh: "cmn-Hans-CN",
  "zh-cn": "cmn-Hans-CN",
  "zh-sg": "cmn-Hans-CN",
  "zh-hans": "cmn-Hans-CN",
  "zh-hk": "yue-Hant-HK",
  "zh-mo": "yue-Hant-HK",
  yue: "yue-Hant-HK",
  no: "nb-NO",
  nn: "nb-NO",
  iw: "he-IL",
  tl: "fil-PH",
  in: "id-ID",
};
const MAX_HINTS = 3;

function hint(tag: string): string | undefined {
  const t = tag.trim().toLowerCase();
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(t)) return undefined;
  const [language, ...rest] = t.split("-") as [string, ...string[]];
  // Spanish outside Spain and the US is the Latin American locale; a bare "es" is Spain's.
  if (language === "es") return t === "es" || t === "es-es" ? "es-ES" : t === "es-us" ? "es-US" : "es-419";
  // Traditional Chinese has no listed Mandarin locale: no hint, the model detects it.
  if (language === "zh" && (rest.includes("tw") || rest.includes("hant")) && !rest.includes("hk") && !rest.includes("mo")) return undefined;
  return BY_TAG.get(t) ?? ALIASES[t] ?? ALIASES[language] ?? BY_LANGUAGE.get(language);
}

/**
 * The member's languages (a browser's `navigator.languages`, most preferred first) as the model's language hints: at most three
 * listed locales, in order, without repeats. Empty when none is listed, which leaves the language to the model's detection.
 */
export function dictationLanguages(preferred: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const p of preferred) {
    const h = typeof p === "string" ? hint(p) : undefined;
    if (h && !out.includes(h)) out.push(h);
    if (out.length === MAX_HINTS) break;
  }
  return out;
}
