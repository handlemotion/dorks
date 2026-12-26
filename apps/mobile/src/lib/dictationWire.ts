import { scribeAudio, scribeFinish, scribeHeard, type DictationGrant } from "@dorks/shared";

/** What a provider says back: the stream takes audio, the guess at what is being said, words for good, or that it is over. */
export type Heard = { ready?: boolean; interim?: string; final?: string; error?: string };

/** One provider's stream (docs/dictation.md): where it is, what goes up and what its messages say. Audio is base64 16 kHz mono PCM. */
export type DictationWire = { url: string; hello?: string; audio: (data: string) => string; finish: string; read: (raw: string) => Heard };

function elevenlabs(grant: DictationGrant): DictationWire {
  if (!grant.url) throw new Error("Dictation could not start. Try again in a moment.");
  return {
    url: grant.url,
    audio: scribeAudio,
    finish: scribeFinish(),
    read(raw) {
      const heard = scribeHeard(raw);
      if (heard?.kind === "ready") return { ready: true };
      if (heard?.kind === "interim") return { interim: heard.text };
      if (heard?.kind === "final") return { final: heard.text };
      return heard ? { error: `Dictation stopped (${heard.code}). Try again in a moment.` } : {};
    },
  };
}

function google(grant: DictationGrant): DictationWire {
  const ephemeral = grant.token.startsWith("auth_tokens/");
  const method = ephemeral ? "BidiGenerateContentConstrained" : "BidiGenerateContent";
  const keyName = ephemeral ? "access_token" : "key";
  return {
    url: `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${grant.apiVersion ?? "v1alpha"}.GenerativeService.${method}?${keyName}=${encodeURIComponent(grant.token)}`,
    hello: JSON.stringify({
      setup: {
        model: grant.model.startsWith("models/") ? grant.model : `models/${grant.model}`,
        generationConfig: { responseModalities: ["TEXT"] },
        inputAudioTranscription: grant.languages?.length ? { languageCodes: grant.languages } : {},
      },
    }),
    audio: (data) => JSON.stringify({ realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } }),
    finish: JSON.stringify({ realtimeInput: { audioStreamEnd: true } }),
    read(raw) {
      let msg: { setupComplete?: unknown; serverContent?: { interimInputTranscription?: { text?: string }; inputTranscription?: { text?: string } } };
      try {
        msg = JSON.parse(raw);
      } catch {
        return {}; // Not a JSON frame.
      }
      const { interimInputTranscription: guess, inputTranscription: said } = msg.serverContent ?? {};
      return { ready: !!msg.setupComplete, interim: guess?.text, final: said ? (said.text ?? "") : undefined };
    },
  };
}

export const dictationWire = (grant: DictationGrant): DictationWire => (grant.provider === "elevenlabs" ? elevenlabs(grant) : google(grant));
