import { useIsFocused } from "expo-router";
import { useRef, type ReactNode, type RefObject } from "react";
import { ChatPage } from "@/components/ChatPage";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { PooledThread } from "@/components/ThreadPool";

/**
 * One thread and its native composer: a dork's page in the pager (app/(app)/index.tsx) or a worker's pushed screen (chat/[id]).
 * `bar` draws over it, with the thread's handle for controls that talk to it (a worker's New tab); the pager draws one bar over all
 * its pages instead. `pooled`: the thread is borrowed from ThreadPool, already loaded, instead of loading its own (a worker's screen;
 * the pager keeps its own pages loaded).
 */
export function ThreadPage({
  id,
  background,
  accent,
  bar,
  pooled,
}: {
  id: string;
  background: string;
  accent?: string;
  bar?: (thread: RefObject<SessionThreadHandle | null>) => ReactNode;
  pooled?: boolean;
}) {
  const thread = useRef<SessionThreadHandle>(null);
  const composer = useThreadComposer(id, thread);
  const focused = useIsFocused();
  return (
    <ChatPage
      background={background}
      bar={bar?.(thread)}
      composer={<ThreadComposer composer={composer} accent={accent} />}
      jump={composer.jump}
      onKeyboard={(keyboard) => thread.current?.send({ kind: "keyboard", ...keyboard })}
    >
      {(insets) =>
        pooled ? (
          <PooledThread ref={thread} id={id} composer={composer.link} insets={insets} focused={focused} />
        ) : (
          <SessionThread ref={thread} id={id} composer={composer.link} insets={insets} focused={focused} />
        )
      }
    </ChatPage>
  );
}
