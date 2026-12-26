import { useOptionalDorksClient } from "@dorks/client/react";
import { DictationDraft, pcmLevels } from "@dorks/shared";
import { requireOptionalNativeModule } from "expo-modules-core";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";
import { useSharedValue } from "react-native-reanimated";

type NativeAudioCapture = {
  start: () => Promise<void>;
  stop: () => void;
  addListener: (event: "onPcm", listener: (e: { data: string }) => void) => { remove: () => void };
};

const nativeAudio = requireOptionalNativeModule<NativeAudioCapture>("DorksAudioCapture");

function decodeFrame(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder("utf-8").decode(new Uint8Array(data));
  if (ArrayBuffer.isView(data)) return new TextDecoder("utf-8").decode(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return "";
}

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));

/** How long the last words may take to come back once the microphone is off. */
const LAST_WORDS_MS = 2000;

type Recording = { draft: DictationDraft; ws?: WebSocket; mic?: { remove: () => void }; startedAt: number; timer?: ReturnType<typeof setTimeout> };

/** idle; connecting (nothing is heard yet); listening; finishing (the microphone is off and the last words are on their way). */
export type DictationPhase = "idle" | "connecting" | "listening" | "finishing";

/**
 * Dictation into a draft on Gemini Transcribe Live 1 (docs/dictation.md): the workspace's grant, the native 16 kHz microphone, and
 * speech added after the text that is there (DictationDraft).
 */
export function useMobileDictation({ text, onChangeText }: { text: string; onChangeText: (next: string) => void }) {
  const client = useOptionalDorksClient();
  const [phase, setPhase] = useState<DictationPhase>("idle");
  /** Loudness of each 50 ms heard in this recording, for the waveform. */
  const levels = useSharedValue<number[]>([]);
  const current = useRef<Recording | null>(null);
  const latest = useRef({ text, onChangeText });
  useEffect(() => {
    latest.current = { text, onChangeText };
  });

  /** Lets go of the microphone and reports how long it listened. */
  const closeMic = useCallback(
    (rec: Recording) => {
      rec.mic?.remove();
      rec.mic = undefined;
      try {
        nativeAudio?.stop();
      } catch {
        // Already stopped.
      }
      if (!rec.startedAt) return;
      const seconds = Math.max(1, Math.round((Date.now() - rec.startedAt) / 1000));
      rec.startedAt = 0;
      void client?.actions.endDictation(seconds);
    },
    [client],
  );

  /** Ends the recording at once: nothing more is written into the draft. */
  const cancel = useCallback(() => {
    const rec = current.current;
    if (!rec) return;
    current.current = null;
    clearTimeout(rec.timer);
    closeMic(rec);
    rec.ws?.close();
    setPhase("idle");
  }, [closeMic]);

  /** Turns the microphone off, and waits a moment for the last words. */
  const finish = useCallback(() => {
    const rec = current.current;
    if (!rec) return;
    if (!rec.startedAt || rec.ws?.readyState !== WebSocket.OPEN) return cancel();
    closeMic(rec);
    rec.ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    rec.timer = setTimeout(cancel, LAST_WORDS_MS);
    setPhase("finishing");
  }, [cancel, closeMic]);

  useEffect(() => cancel, [cancel]);

  const start = useCallback(async () => {
    if (!client || current.current) return;
    if (!nativeAudio) {
      Alert.alert("Voice dictation", "Update to the latest TestFlight build to enable live Gemini microphone dictation.");
      return;
    }
    const rec: Recording = { draft: new DictationDraft(latest.current.text), startedAt: 0 };
    current.current = rec;
    const live = () => current.current === rec;
    levels.set([]);
    setPhase("connecting");
    try {
      const grant = await client.actions.startDictation([]);
      if (!live()) return;
      const apiVersion = grant.apiVersion ?? "v1alpha";
      const ephemeral = grant.token.startsWith("auth_tokens/");
      const method = ephemeral ? "BidiGenerateContentConstrained" : "BidiGenerateContent";
      const keyName = ephemeral ? "access_token" : "key";
      const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.${method}?${keyName}=${encodeURIComponent(grant.token)}`;
      const modelPath = grant.model.startsWith("models/") ? grant.model : `models/${grant.model}`;

      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      rec.ws = ws;

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Gemini transcription timed out")), 8000);
        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              setup: {
                model: modelPath,
                generationConfig: { responseModalities: ["TEXT"] },
                inputAudioTranscription: grant.languages?.length ? { languageCodes: grant.languages } : {},
              },
            }),
          );
        };
        ws.onmessage = (event) => {
          if (!live()) return;
          const raw = decodeFrame(event.data);
          if (!raw) return;
          let msg: { setupComplete?: unknown; serverContent?: { interimInputTranscription?: { text?: string }; inputTranscription?: { text?: string } } };
          try {
            msg = JSON.parse(raw);
          } catch {
            return; // Not a JSON frame.
          }
          if (msg.setupComplete) {
            clearTimeout(timer);
            resolve();
          }
          const { interimInputTranscription: guess, inputTranscription: said } = msg.serverContent ?? {};
          const before = rec.draft.text;
          if (guess?.text !== undefined) rec.draft.interim(guess.text);
          if (said) rec.draft.final(said.text ?? "");
          if (rec.draft.text !== before) latest.current.onChangeText(rec.draft.text);
          // The microphone is off and words came back: done, unless more follow right away.
          if (said && rec.timer) {
            clearTimeout(rec.timer);
            rec.timer = setTimeout(cancel, 400);
          }
        };
        ws.onerror = () => reject(new Error("Could not connect to Gemini transcription"));
        ws.onclose = (event) => {
          clearTimeout(timer);
          reject(new Error(event.reason || `Gemini transcription closed (${event.code})`));
          // Once it listens, a closed stream ends the recording and keeps the words.
          if (live() && rec.startedAt) cancel();
        };
      });
      if (!live()) return;

      rec.mic = nativeAudio.addListener("onPcm", ({ data }) => {
        if (!live() || !data) return;
        const heard = pcmLevels(bytesOf(data));
        levels.modify((all) => {
          "worklet";
          all.push(...heard);
          return all;
        });
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } }));
      });
      await nativeAudio.start();
      if (!live()) {
        // Ended while the microphone was opening, unless another recording has it by now.
        if (!current.current) nativeAudio.stop();
        return;
      }
      rec.startedAt = Date.now();
      setPhase("listening");
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (e) {
      if (!live()) return;
      cancel();
      Alert.alert("Dictation unavailable", e instanceof Error ? e.message : String(e));
    }
  }, [client, cancel, levels]);

  const toggle = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (!current.current) void start();
    else if (current.current.timer) cancel();
    else finish();
  }, [start, finish, cancel]);

  /** The field's text changed: false when that is the recording's own writing coming back. */
  const typed = useCallback((next: string) => current.current?.draft.typed(next) ?? true, []);
  /** Whether the recording under way wrote this text (or saw it typed). */
  const wrote = useCallback((value: string) => current.current?.draft.text === value, []);

  return { phase, levels, toggle, cancel, typed, wrote };
}
