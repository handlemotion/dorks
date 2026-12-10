import { CODEX_EFFORTS } from "@dorks/shared";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { Composer, type ComposerParts } from "@/components/Composer";
import { ModelMenu } from "@/components/ComposerMenus";
import type { SessionThreadHandle } from "@/components/SessionThread";
import { AGENT_NAMES, optionsFrom, startingEffort, type Agent, type ModelOption } from "@/lib/models";
import type { ThreadComposerState, ThreadModel, ThreadRequest, ThreadResponse } from "@/lib/threadProtocol";

export type ThreadComposerRequest = Extract<ThreadRequest, { kind: "composer" | "draft" | "sent" | "focusComposer" }>;

/** What SessionThread passes on: the thread's composer messages, and `reset` when the thread reloads (what was in flight is lost). */
export type ThreadComposerLink = { receive: (message: ThreadComposerRequest) => void; reset: () => void };

/**
 * The chat's composer state. The box is native; the chat's session logic stays in its thread (SessionChat: replies, `/btw`, the queue,
 * steering, model switching), which says what the box offers (`composer`) and keeps a copy of the draft. The draft goes both ways:
 * each edit here goes to the thread, and what the thread writes into it (Chat details' "Ask for…", a queued message taken back, a
 * refused message put back) comes here.
 */
export function useThreadComposer(id: string, thread: RefObject<SessionThreadHandle | null>) {
  const [state, setState] = useState<ThreadComposerState | null>(null);
  const [text, setShownText] = useState("");
  const [focusKey, setFocusKey] = useState<number>();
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
        }
      },
      reset: () => {
        live.current.connected = false;
        setState(null);
        for (const settle of sends.current.values()) settle(false);
        sends.current.clear();
      },
    };
  }, [id, thread]);

  /** Resolves false when the thread did not send it; it puts the text back itself, and the box keeps the images. */
  const send = (parts: ComposerParts, queue: boolean) =>
    new Promise<boolean>((resolve) => {
      if (!live.current.connected) {
        setText(parts.text);
        return resolve(false);
      }
      const sendId = ++sequence.current;
      sends.current.set(sendId, resolve);
      emit({ kind: "send", id: sendId, text: parts.text, images: parts.images, queue });
    });

  return { link, state, text, setText, focusKey, send, emit };
}

/** The chat's composer, under its thread: the home page's box, sending through the thread. Hidden while another tab covers the chat. */
export function ThreadComposer({ composer, accent }: { composer: ReturnType<typeof useThreadComposer>; accent?: string }) {
  const { state, text, setText, focusKey, send, emit } = composer;
  const model = state?.model;
  const models = useMemo(() => model && sessionModels(model), [model]);
  const hidden = !!state && !state.visible;
  useEffect(() => {
    if (hidden) Keyboard.dismiss();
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
        modelMenu={
          models && (
            <ModelMenu
              options={models.options}
              option={models.option}
              effort={models.effort}
              onChange={(option, effort) => emit({ kind: "model", model: option.model, effort: effort ?? startingEffort(option) })}
            />
          )
        }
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

const AGENTS = Object.keys(AGENT_NAMES) as Agent[];

/**
 * A running chat's model menu: its own agent's models (a running session keeps its agent) with the one it runs checked: the session's
 * choice, else what the agent confirmed, else what its default resolves to. None for an agent the app does not offer.
 */
function sessionModels(m: ThreadModel): { options: ModelOption[]; option?: ModelOption; effort?: string } | undefined {
  const provider = AGENTS.find((a) => a === m.provider);
  if (!provider) return undefined;
  const options = optionsFrom(provider, m.choices);
  const find = (model?: string) => (model ? (options.find((o) => o.model === model) ?? options.find((o) => o.resolved === model)) : undefined);
  let option = find(m.model) ?? find(m.active?.model) ?? find(m.choices.find((c) => c.model === "default")?.resolved);
  // A model the agent has not listed (Codex lists its models only once a session runs): named by its id.
  if (!option && m.model) {
    option = { provider, model: m.model, name: m.model, efforts: provider === "codex" ? [...CODEX_EFFORTS] : [] };
    options.unshift(option);
  }
  if (!options.length) return undefined;
  const effort = m.effort ?? m.active?.effort;
  return { options, option, effort: option && (effort && option.efforts.includes(effort) ? effort : startingEffort(option)) };
}

const s = StyleSheet.create({ hidden: { display: "none" } });
