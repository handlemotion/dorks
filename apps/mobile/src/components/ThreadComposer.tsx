import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { Composer, type ComposerParts } from "@/components/Composer";
import { ModelSheet, splitModelLabel } from "@/components/ModelSheet";
import { getDraft, putBack, setDraftText, useDraft } from "@/lib/drafts";
import { imageDataUrl } from "@/lib/images";
import { isRememberableProvider, writeLastModel } from "@/lib/lastModel";
import { closePhotoSheet } from "@/lib/photos";
import type { SessionThreadHandle } from "@/components/SessionThread";
import type { ThreadAttachment, ThreadComposerState, ThreadRequest, ThreadResponse } from "@/lib/threadProtocol";
import { useWorkspace } from "@/lib/workspaces";

export type ThreadComposerRequest = Extract<ThreadRequest, { kind: "composer" | "draft" | "sent" | "focusComposer" | "scroll" }>;

/** What SessionThread passes on: the thread's composer messages, and `reset` when the thread reloads (what was in flight is lost). */
export type ThreadComposerLink = { receive: (message: ThreadComposerRequest) => void; reset: () => void };

/**
 * The chat's composer state. The box is native; the chat's session logic stays in its thread (SessionChat: replies, `/btw`, the queue,
 * steering), which says what the box offers (`composer`) and keeps a copy of the draft (lib/drafts has the saved one). It goes both ways:
 * each edit here goes to the thread, and what the thread writes into it (Chat details' "Ask for…", a queued message taken back, a
 * refused message put back) comes here.
 */
export function useThreadComposer(id: string, thread: RefObject<SessionThreadHandle | null>) {
  const [state, setState] = useState<ThreadComposerState | null>(null);
  const { user } = useWorkspace();
  const { text } = useDraft(user.id, id);
  const [focusKey, setFocusKey] = useState<number>();
  // The chat's transcript is far from its end: the scroll-to-end button shows (ChatPage's `jump`).
  const [away, setAway] = useState(false);
  // The chat whose composer the thread has connected.
  const connected = useRef<string>(undefined);
  useEffect(() => {
    connected.current = undefined;
    setState(null);
    setAway(false);
  }, [id]);
  const sends = useRef(new Map<number, { settle: (ok: boolean) => void; lost: () => void }>());
  const sequence = useRef(0);
  const emit = (message: ThreadResponse) => thread.current?.send(message);
  const setText = (next: string) => {
    setDraftText(user.id, id, next);
    if (connected.current === id) emit({ kind: "draft", text: next });
  };

  const link = useMemo<ThreadComposerLink>(() => {
    const send = (message: ThreadResponse) => thread.current?.send(message);
    return {
      receive: (message) => {
        switch (message.kind) {
          case "composer": {
            const next = message.state?.session === id ? message.state : null;
            connected.current = next?.session;
            setState(next);
            break;
          }
          case "draft": {
            // As the chat opens, what the phone kept wins over the thread's copy. Later writes go to their own chat's draft, open or not.
            const kept = message.initial ? getDraft(user.id, message.session).text : "";
            if (!kept) setDraftText(user.id, message.session, message.text);
            else if (message.session === id && kept !== message.text) send({ kind: "draft", text: kept });
            break;
          }
          case "sent":
            sends.current.get(message.id)?.settle(message.ok);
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
        connected.current = undefined;
        setState(null);
        setAway(false);
        for (const { settle, lost } of sends.current.values()) {
          lost();
          settle(false);
        }
        sends.current.clear();
      },
    };
  }, [id, thread, user.id]);

  /**
   * Resolves false when the thread did not send it; it puts the text back itself, and the box keeps the images. An image still
   * uploading goes with its bytes, so the thread shows it at once, and `uploaded` follows with its id (one too large to hand over
   * waits for its upload).
   */
  const send = async (parts: ComposerParts, queue: boolean) => {
    const restore = () => setText(putBack(parts.text, getDraft(user.id, id).text));
    const images = await Promise.all(parts.images.map(handOver)).catch((e: unknown) => {
      restore();
      throw e;
    });
    return new Promise<boolean>((resolve) => {
      if (connected.current !== id) {
        restore();
        return resolve(false);
      }
      const sendId = ++sequence.current;
      sends.current.set(sendId, { settle: resolve, lost: restore });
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
  return { id, link, state, text, setText, focusKey, send, emit, jump };
}

/** The chat's composer, under its thread: the home page's box, sending through the thread. Hidden while another tab covers the chat. */
export function ThreadComposer({ composer, accent }: { composer: ReturnType<typeof useThreadComposer>; accent?: string }) {
  const { user } = useWorkspace();
  const { id, state, text, setText, focusKey, send, emit } = composer;
  const [modelOpen, setModelOpen] = useState(false);
  const hidden = !!state && !state.visible;
  useEffect(() => {
    if (hidden) {
      void KeyboardController.dismiss();
      closePhotoSheet();
    }
  }, [hidden]);
  const modelChip = useMemo(() => {
    const model = state?.model;
    if (!model || !model.choices.length) return undefined;
    const activeId = model.model ?? model.active?.model;
    const current = model.choices.find((c) => c.model === activeId) ?? model.choices[0];
    const { label, detail } = splitModelLabel(current?.name ?? activeId ?? model.provider, model.effort ?? model.active?.effort);
    return {
      label,
      detail,
      onPress: () => {
        Keyboard.dismiss();
        void KeyboardController.dismiss();
        closePhotoSheet();
        setModelOpen(true);
      },
    };
  }, [state?.model]);
  return (
    <View style={hidden ? s.hidden : undefined}>
      <Composer
        draftKey={id}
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
      <ModelSheet
        visible={modelOpen}
        model={state?.model}
        onPick={(model, effort) => {
          emit({ kind: "model", model, effort });
          if (state?.model && isRememberableProvider(state.model.provider)) {
            writeLastModel(user.id, { provider: state.model.provider, model: model || undefined, effort });
          }
        }}
        onClose={() => setModelOpen(false)}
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
