import { ExpoSpeechRecognitionModule as speech } from "expo-speech-recognition";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

type Capture = {
  cancel: () => void;
  stop: () => void;
};

let owner: Capture | undefined;

/** Dictates into a draft using the device's recognizer. Audio is neither saved nor sent for transcription. */
export function useDictation(onText: (text: string) => void, onError: (message: string) => void) {
  const [active, setActive] = useState(false);
  const capture = useRef<Capture>(null);
  const callbacks = useRef({ onText, onError });
  callbacks.current = { onText, onError };
  const cancel = useCallback(() => capture.current?.cancel(), []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") cancel();
    });
    return () => {
      cancel();
      subscription.remove();
    };
  }, [cancel]);

  async function start() {
    if (owner || AppState.currentState === "background") return;
    let transcript = "";
    let started = false;
    let listening = false;
    let canceled = false;
    let stopping = false;
    const subscriptions: { remove: () => void }[] = [];
    function finish() {
      if (owner !== session) return false;
      subscriptions.forEach((subscription) => subscription.remove());
      owner = undefined;
      capture.current = null;
      setActive(false);
      return true;
    }

    const session: Capture = {
      cancel: () => {
        if (canceled) return;
        canceled = true;
        if (!started) finish();
        else if (listening) speech.abort();
      },
      stop: () => {
        if (stopping) return;
        stopping = true;
        if (!started) finish();
        else if (listening) speech.stop();
      },
    };
    owner = session;
    capture.current = session;
    setActive(true);
    try {
      const permission = await speech.requestMicrophonePermissionsAsync();
      if (owner !== session) return;
      if (!permission.granted) {
        finish();
        callbacks.current.onError("Allow microphone access in Settings to use dictation.");
        return;
      }
      subscriptions.push(
        speech.addListener("start", () => {
          listening = true;
          if (canceled) speech.abort();
          else if (stopping) speech.stop();
        }),
        speech.addListener("result", ({ results }) => {
          transcript = results[0]?.transcript.trim() || transcript;
        }),
        speech.addListener("error", ({ error }) => {
          if (!canceled && error !== "no-speech" && error !== "aborted") callbacks.current.onError("Dictation is unavailable for this device or language.");
          if (!listening) finish();
        }),
        speech.addListener("end", () => {
          if (finish() && !canceled && transcript) callbacks.current.onText(transcript);
        }),
      );
      speech.start({ lang: Intl.DateTimeFormat().resolvedOptions().locale, requiresOnDeviceRecognition: true, interimResults: true, addsPunctuation: true });
      started = true;
    } catch {
      if (finish()) callbacks.current.onError("Could not start dictation.");
    }
  }

  return { active, start, stop: () => capture.current?.stop(), cancel };
}
