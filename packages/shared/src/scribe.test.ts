import { describe, expect, it } from "vite-plus/test";
import { scribeAudio, scribeFinish, scribeHeard } from "./scribe.ts";

const heard = (m: object) => scribeHeard(JSON.stringify(m));

describe("ElevenLabs' realtime messages", () => {
  it("sends audio as it comes, and commits what is left at the end", () => {
    expect(JSON.parse(scribeAudio("AQI="))).toEqual({ message_type: "input_audio_chunk", audio_base_64: "AQI=", commit: false, sample_rate: 16000 });
    expect(JSON.parse(scribeFinish())).toEqual({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 });
  });
  it("reads the start, guesses and finals", () => {
    expect(heard({ message_type: "session_started", session_id: "s", config: {} })).toEqual({ kind: "ready" });
    expect(heard({ message_type: "partial_transcript", text: "hola, run the" })).toEqual({ kind: "interim", text: "hola, run the" });
    expect(heard({ message_type: "committed_transcript", text: "Hola, run the tests." })).toEqual({ kind: "final", text: "Hola, run the tests." });
  });
  it("tells a session that ended from a message that changes nothing", () => {
    expect(heard({ message_type: "session_time_limit_exceeded", error: "x" })).toEqual({ kind: "ended", why: "limit", code: "session_time_limit_exceeded" });
    expect(heard({ message_type: "quota_exceeded", error: "x" })).toEqual({ kind: "ended", why: "error", code: "quota_exceeded" });
    // Stopping right after a pause commits next to nothing: the words are already final.
    expect(heard({ message_type: "commit_throttled", error: "x" })).toBeUndefined();
    expect(heard({ message_type: "warning", warning: "x" })).toBeUndefined();
    expect(scribeHeard("not json")).toBeUndefined();
    expect(scribeHeard("null")).toBeUndefined();
  });
});
