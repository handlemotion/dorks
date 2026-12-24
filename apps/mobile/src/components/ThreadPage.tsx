import { useIsFocused } from "expo-router";
import { useImperativeHandle, useRef, type ReactNode, type Ref, type RefObject } from "react";
import { ChatPage } from "@/components/ChatPage";
import { SessionThread, type ActivePanel, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { PooledThread } from "@/components/ThreadPool";

/**
 * One thread and its native composer inside the White Island (used identically for both dorks and workers).
 * `threadRef` exposes the thread handle to the shell (e.g. for the right-panel button menu's `selectPanel`).
 */
export function ThreadPage({
  id,
  background,
  accent,
  topInset,
  bar,
  pooled,
  threadRef,
  onSelectSession,
  onPanelChange,
}: {
  id: string;
  background: string;
  accent?: string;
  topInset?: number;
  bar?: (thread: RefObject<SessionThreadHandle | null>) => ReactNode;
  pooled?: boolean;
  threadRef?: Ref<SessionThreadHandle>;
  onSelectSession?: (id: string) => void;
  onPanelChange?: (panel: ActivePanel) => void;
}) {
  const thread = useRef<SessionThreadHandle>(null);
  useImperativeHandle(threadRef, () => ({ send: (msg) => thread.current?.send(msg) }), []);
  const composer = useThreadComposer(id, thread);
  const focused = useIsFocused();
  return (
    <ChatPage
      background={background}
      topInset={topInset}
      bar={bar?.(thread)}
      composer={<ThreadComposer composer={composer} accent={accent} />}
      jump={composer.jump}
      onKeyboard={(keyboard) => thread.current?.send({ kind: "keyboard", ...keyboard })}
    >
      {(insets) =>
        pooled ? (
          <PooledThread
            ref={thread}
            id={id}
            composer={composer.link}
            insets={insets}
            focused={focused}
            onSelectSession={onSelectSession}
            onPanelChange={onPanelChange}
          />
        ) : (
          <SessionThread
            ref={thread}
            id={id}
            composer={composer.link}
            insets={insets}
            focused={focused}
            onSelectSession={onSelectSession}
            onPanelChange={onPanelChange}
          />
        )
      }
    </ChatPage>
  );
}
