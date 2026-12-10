import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { Composer, type ComposerParts } from "@/components/Composer";
import type { SessionThreadHandle } from "@/components/SessionThread";
import { sendLocation } from "@/lib/location";
import type { ThreadComposerState, ThreadRequest, ThreadResponse } from "@/lib/threadProtocol";

export type ThreadComposerRequest = Extract<ThreadRequest, { kind: "composer" | "draft" | "sent" | "focusComposer" | "scroll" }>;

/** What SessionThread passes on: the thread's composer messages, and `reset` when the thread reloads (what was in flight is lost). */
export type ThreadComposerLink = { receive: (message: ThreadComposerRequest) => void; reset: () => void };

/**
 * The chat's composer state. The box is native; the chat's session logic stays in its thread (SessionChat: replies, `/btw`, the queue,
 * steering), which says what the box offers (`composer`) and keeps a copy of the draft. The draft goes both ways:
 * each edit here goes to the thread, and what the thread writes into it (Chat details' "Ask for…", a queued message taken back, a
 * refused message put back) comes here.
 */
export function useThreadComposer(id: string, thread: RefObject<SessionThreadHandle | null>) {
  const [state, setState] = useState<ThreadComposerState | null>(null);
  const [text, setShownText] = useState("");
  const [focusKey, setFocusKey] = useState<number>();
  // The chat's transcript is far from its end: the scroll-to-end button shows (ChatPage's `jump`).
  const [away, setAway] = useState(false);
  const live = useRef({ text: "", connected: false });
  const sends = useRef(new Map<number, (ok: boolean) => void>());
  const sequence = useRef(0);
  const emit = (message: ThreadResponse) => thread.current?.send(message);
  const setText = (next: string) => {
    live.current.text = next;
    setShownText(next);
    if (live.current.connected) emit({ kind: "draft", text: next });
  };

  const link = useMemo<ThreadComposerLink>(() => {
    const send = (message: ThreadResponse) => thread.current?.send(message);
    return {
      receive: (message) => {
        switch (message.kind) {
          case "composer": {
            const next = message.state?.session === id ? message.state : null;
            live.current.connected = !!next;
            setState(next);
            break;
          }
          case "draft":
            if (message.session !== id) break;
            // The chat opened with no saved draft: what was typed while the thread loaded stays, and the thread takes it.
            if (message.initial && !message.text && live.current.text) send({ kind: "draft", text: live.current.text });
            else {
              live.current.text = message.text;
              setShownText(message.text);
            }
            break;
          case "sent":
            sends.current.get(message.id)?.(message.ok);
            sends.current.delete(message.id);
            break;
          case "focusComposer":
            setFocusKey(Date.now());
            break;
          case "scroll":
            if (message.session === id) setAway(message.away);
            break;
        }
      },
      reset: () => {
        live.current.connected = false;
        setState(null);
        setAway(false);
        for (const settle of sends.current.values()) settle(false);
        sends.current.clear();
      },
    };
  }, [id, thread]);

  // Share Location (lib/location.ts): a fix taken as the chat opens, so the first message does not wait for one.
  useEffect(() => void sendLocation(), [id]);

  /**
   * Resolves false when the thread did not send it; it puts the text back itself, and the box keeps the images. While the owner shares
   * their location, the message carries it (coarse; undefined otherwise or when no fix came in time).
   */
  const send = async (parts: ComposerParts, queue: boolean) => {
    if (!live.current.connected) {
      setText(parts.text);
      return false;
    }
    const location = await sendLocation();
    return new Promise<boolean>((resolve) => {
      if (!live.current.connected) {
        setText(parts.text);
        return resolve(false);
      }
      const sendId = ++sequence.current;
      sends.current.set(sendId, resolve);
      emit({ kind: "send", id: sendId, text: parts.text, images: parts.images, queue, ...(location ? { location } : {}) });
    });
  };

  // Shown while the chat's tab is the open one (Chat details' other tabs hide the composer, and this with it).
  const jump = { shown: away && !!state?.visible, onPress: () => emit({ kind: "scrollToEnd", session: id }) };
  return { link, state, text, setText, focusKey, send, emit, jump };
}

/** The chat's composer, under its thread: the home page's box, sending through the thread. Hidden while another tab covers the chat. */
export function ThreadComposer({ composer, accent }: { composer: ReturnType<typeof useThreadComposer>; accent?: string }) {
  const { state, text, setText, focusKey, send, emit } = composer;
  const hidden = !!state && !state.visible;
  useEffect(() => {
    if (hidden) void KeyboardController.dismiss();
  }, [hidden]);
  return (
    <View style={hidden ? s.hidden : undefined}>
      <Composer
        busy={!!state?.busy}
        text={text}
        onChangeText={setText}
        onSend={(_message, parts) => send(parts, false)}
        onQueue={state?.busy ? (_message, parts) => send(parts, true) : undefined}
        onStop={state?.stop ? () => emit({ kind: "stop" }) : undefined}
        placeholder={state?.placeholder}
        error={state?.error}
        disabled={!state || state.disabled}
        canSendEmpty={!!state?.sendEmpty}
        focusKey={focusKey}
        accent={accent}
      />
    </View>
  );
}

const s = StyleSheet.create({ hidden: { display: "none" } });
