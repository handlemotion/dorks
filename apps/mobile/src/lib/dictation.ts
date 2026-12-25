import { useOptionalDorksClient } from "@dorks/client/react";
import { requireOptionalNativeModule } from "expo-modules-core";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert } from "react-native";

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

/** Live Gemini Transcribe 1 dictation over WebSocket using the workspace's dictation grant + native 16kHz PCM mic capture. */
export function useMobileDictation({ text, onChangeText }: { text: string; onChangeText: (next: string) => void }) {
  const client = useOptionalDorksClient();
  const [listening, setListening] = useState(false);
  const [connecting, setConnecting] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const subRef = useRef<{ remove: () => void } | null>(null);
  const startedAtRef = useRef(0);
  const baseTextRef = useRef("");
  const committedRef = useRef("");
  const interimRef = useRef("");
  const textRef = useRef(text);
  const onChangeRef = useRef(onChangeText);
  useEffect(() => {
    textRef.current = text;
    onChangeRef.current = onChangeText;
  });

  const emitDraft = useCallback(() => {
    const base = baseTextRef.current;
    const spoken = `${committedRef.current}${interimRef.current}`.trim();
    if (!spoken) return;
    const sep = base && !/\s$/.test(base) ? " " : "";
    onChangeRef.current(`${base}${sep}${spoken}`);
  }, []);

  const stop = useCallback(() => {
    subRef.current?.remove();
    subRef.current = null;
    try {
      nativeAudio?.stop();
    } catch {
      // Ignore stop errors if already stopped.
    }
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
        ws.close();
      } catch {
        // Ignore close errors.
      }
    }
    if (startedAtRef.current > 0) {
      const seconds = Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000));
      startedAtRef.current = 0;
      void client?.actions.endDictation(seconds);
    }
    setConnecting(false);
    setListening(false);
  }, [client]);

  useEffect(() => stop, [stop]);

  const start = useCallback(async () => {
    if (!client) return;
    if (!nativeAudio) {
      Alert.alert("Voice dictation", "Update to the latest TestFlight build to enable live Gemini microphone dictation.");
      return;
    }
    setConnecting(true);
    baseTextRef.current = textRef.current;
    committedRef.current = "";
    interimRef.current = "";
    try {
      const grant = await client.actions.startDictation([]);
      const apiVersion = grant.apiVersion ?? "v1alpha";
      const ephemeral = grant.token.startsWith("auth_tokens/");
      const method = ephemeral ? "BidiGenerateContentConstrained" : "BidiGenerateContent";
      const keyName = ephemeral ? "access_token" : "key";
      const url = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.${method}?${keyName}=${encodeURIComponent(grant.token)}`;
      const modelPath = grant.model.startsWith("models/") ? grant.model : `models/${grant.model}`;

      const ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      wsRef.current = ws;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };
        const timer = setTimeout(() => done(new Error("Gemini transcription timed out")), 8000);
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
          const raw = decodeFrame(event.data);
          if (!raw) return;
          try {
            const msg = JSON.parse(raw) as {
              setupComplete?: unknown;
              serverContent?: {
                interimInputTranscription?: { text?: string };
                inputTranscription?: { text?: string };
              };
            };
            if (msg.setupComplete) done();
            const sc = msg.serverContent;
            if (sc?.interimInputTranscription?.text !== undefined) {
              interimRef.current = sc.interimInputTranscription.text;
              emitDraft();
            }
            if (sc?.inputTranscription) {
              const chunk = sc.inputTranscription.text ?? "";
              committedRef.current = chunk ? `${committedRef.current}${committedRef.current && !/\s$/.test(committedRef.current) ? " " : ""}${chunk}` : committedRef.current;
              interimRef.current = "";
              emitDraft();
            }
          } catch {
            // Ignore non-JSON frames.
          }
        };
        ws.onerror = () => {
          done(new Error("Could not connect to Gemini transcription"));
        };
        ws.onclose = (event) => {
          if (!settled) done(new Error(event.reason || `Gemini transcription closed (${event.code})`));
          if (wsRef.current === ws) stop();
        };
      });

      subRef.current = nativeAudio.addListener("onPcm", ({ data }) => {
        if (wsRef.current?.readyState === WebSocket.OPEN && data) {
          wsRef.current.send(JSON.stringify({ realtimeInput: { audio: { data, mimeType: "audio/pcm;rate=16000" } } }));
        }
      });
      await nativeAudio.start();
      startedAtRef.current = Date.now();
      setConnecting(false);
      setListening(true);
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    } catch (e) {
      stop();
      Alert.alert("Dictation unavailable", e instanceof Error ? e.message : String(e));
    }
  }, [client, emitDraft, stop]);

  const toggle = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    if (listening || connecting) {
      stop();
    } else {
      void start();
    }
  }, [listening, connecting, start, stop]);

  return { listening, connecting, toggle };
}
