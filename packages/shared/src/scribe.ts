// The messages of ElevenLabs' realtime speech-to-text WebSocket (docs/dictation.md), for the web app and the iPhone app. The grant's
// `url` carries the token and every setting, so a client only streams audio and reads transcripts.
// https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime

const audio = (data: string, commit: boolean) => JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: data, commit, sample_rate: 16_000 });
/** 16 kHz mono 16-bit PCM, as base64. */
export const scribeAudio = (data: string) => audio(data, false);
/** No more audio: transcribe what is left now instead of waiting for a pause. */
export const scribeFinish = () => audio("", true);

export type ScribeHeard =
  | { kind: "ready" }
  /** The guess at the current stretch of speech, replacing the last one. */
  | { kind: "interim"; text: string }
  | { kind: "final"; text: string }
  /** The session is over. `limit`: its time ran out. */
  | { kind: "ended"; why: "limit" | "error"; code: string };

/** Errors that end a session. A commit with too little audio behind it (`commit_throttled`) and warnings do not. */
const FATAL = new Set([
  "error",
  "auth_error",
  "quota_exceeded",
  "unaccepted_terms",
  "rate_limited",
  "queue_overflow",
  "resource_exhausted",
  "session_time_limit_exceeded",
  "input_error",
  "invalid_request",
  "chunk_size_exceeded",
  "insufficient_audio_activity",
  "transcriber_error",
]);

/** What a message from ElevenLabs says; undefined for one that changes nothing here. */
export function scribeHeard(raw: string): ScribeHeard | undefined {
  let m: { message_type?: unknown; text?: unknown } | null;
  try {
    m = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const type = m?.message_type;
  const text = typeof m?.text === "string" ? m.text : "";
  if (type === "session_started") return { kind: "ready" };
  if (type === "partial_transcript") return { kind: "interim", text };
  if (type === "committed_transcript") return { kind: "final", text };
  if (typeof type === "string" && FATAL.has(type)) return { kind: "ended", why: type === "session_time_limit_exceeded" ? "limit" : "error", code: type };
  return undefined;
}
