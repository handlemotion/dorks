import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ActionSheetIOS, Platform, StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { Composer, type ComposerParts } from "@/components/Composer";
import { imageDataUrl } from "@/lib/images";
import type { SessionThreadHandle } from "@/components/SessionThread";
import type { ThreadAttachment, ThreadComposerState, ThreadModel, ThreadRequest, ThreadResponse } from "@/lib/threadProtocol";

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
  useEffect(() => {
    live.current = { text: "", connected: false };
    setShownText("");
    setState(null);
    setAway(false);
  }, [id]);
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

  /**
   * Resolves false when the thread did not send it; it puts the text back itself, and the box keeps the images. An image still
   * uploading goes with its bytes, so the thread shows it at once, and `uploaded` follows with its id (one too large to hand over
   * waits for its upload).
   */
  const send = async (parts: ComposerParts, queue: boolean) => {
    const images = await Promise.all(parts.images.map(handOver));
    return new Promise<boolean>((resolve) => {
      if (!live.current.connected) {
        setText(parts.text);
        return resolve(false);
      }
      const sendId = ++sequence.current;
      sends.current.set(sendId, resolve);
      emit({ kind: "send", id: sendId, text: parts.text, images, queue });
      for (const i of parts.images) {
        if (!("upload" in i) || !images.some((a) => "key" in a && a.key === i.key)) continue;
        i.upload.then(
          (id) => emit({ kind: "uploaded", key: i.key, id }),
          () => emit({ kind: "uploaded", key: i.key }),
        );
      }
    });
  };

  // Shown while the chat's tab is the open one (Chat details' other tabs hide the composer, and this with it).
  const jump = { shown: away && !!state?.visible, onPress: () => emit({ kind: "scrollToEnd", session: id }) };
  return { link, state, text, setText, focusKey, send, emit, jump };
}

function formatEffort(effort?: string): string | undefined {
  if (!effort) return undefined;
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

/** Splits a trailing parenthesized thinking level ("Gemini Neon (High)") into clean label + dimmed detail. */
function splitModelLabel(raw: string, explicitEffort?: string): { label: string; detail?: string } {
  const match = /\s*\(([^)]+)\)\s*$/.exec(raw);
  const label = match ? raw.slice(0, match.index).trim() : raw;
  const detail = formatEffort(explicitEffort) ?? (match ? match[1]?.trim() : undefined);
  return { label, detail };
}

function modelChipFor(model: ThreadModel | undefined, onPick: (model: string, effort?: string) => void) {
  if (!model || !model.choices.length) return undefined;
  const activeId = model.model ?? model.active?.model;
  const current = model.choices.find((c) => c.model === activeId) ?? model.choices[0];
  const { label, detail } = splitModelLabel(current?.name ?? activeId ?? model.provider, model.effort ?? model.active?.effort);

  const openPicker = () => {
    const items: { label: string; model: string; effort?: string }[] = [];
    for (const c of model.choices) {
      if (c.efforts?.length) {
        for (const e of c.efforts) {
          const selected = c.model === current?.model && e === (model.effort ?? model.active?.effort);
          items.push({ label: `${c.name} · ${formatEffort(e)}${selected ? " ✓" : ""}`, model: c.model, effort: e });
        }
      } else {
        const selected = c.model === current?.model;
        items.push({ label: `${c.name}${selected ? " ✓" : ""}`, model: c.model });
      }
    }
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ title: "Model", options: [...items.map((i) => i.label), "Cancel"], cancelButtonIndex: items.length }, (idx) => {
        const picked = items[idx];
        if (!picked) return;
        void Haptics.selectionAsync();
        onPick(picked.model === "default" ? "" : picked.model, picked.effort);
      });
    }
  };

  return { provider: model.provider, label, detail, onPress: openPicker };
}

/** The chat's composer, under its thread: the home page's box, sending through the thread. Hidden while another tab covers the chat. */
export function ThreadComposer({ composer, accent }: { composer: ReturnType<typeof useThreadComposer>; accent?: string }) {
  const { state, text, setText, focusKey, send, emit } = composer;
  const hidden = !!state && !state.visible;
  useEffect(() => {
    if (hidden) void KeyboardController.dismiss();
  }, [hidden]);
  const modelChip = useMemo(() => modelChipFor(state?.model, (model, effort) => emit({ kind: "model", model, effort })), [state?.model, emit]);
  return (
    <View style={hidden ? s.hidden : undefined}>
      <Composer
        draftKey={state?.session}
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
        sendsWhileUploading
        focusKey={focusKey}
        accent={accent}
        modelChip={modelChip}
      />
    </View>
  );
}

/** An image as the thread takes it: uploaded, or its bytes while it uploads (one too large for that waits for its upload). */
async function handOver(image: ComposerParts["images"][number]): Promise<ThreadAttachment> {
  if (!("upload" in image)) return image;
  const preview = await imageDataUrl(image.uri, image.mime);
  return preview ? { key: image.key, name: image.name, preview } : { id: await image.upload, name: image.name };
}

const s = StyleSheet.create({ hidden: { display: "none" } });
