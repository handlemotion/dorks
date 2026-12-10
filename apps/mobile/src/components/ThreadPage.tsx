import { useRef, type ReactNode, type RefObject } from "react";
import { ChatPage } from "@/components/ChatPage";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";

/**
 * One thread and its native composer: a dork's page in the pager (app/(app)/index.tsx) or a worker's pushed screen (chat/[id]).
 * `bar` draws over it, with the thread's handle for controls that talk to it (a worker's New tab); the pager draws one bar over all
 * its pages instead.
 */
export function ThreadPage({ id, background, accent, bar }: { id: string; background: string; accent?: string; bar?: (thread: RefObject<SessionThreadHandle | null>) => ReactNode }) {
  const thread = useRef<SessionThreadHandle>(null);
  const composer = useThreadComposer(id, thread);
  return (
    <ChatPage
      background={background}
      bar={bar?.(thread)}
      composer={<ThreadComposer composer={composer} accent={accent} />}
      jump={composer.jump}
      onKeyboard={(keyboard) => thread.current?.send({ kind: "keyboard", ...keyboard })}
    >
      {(insets) => <SessionThread ref={thread} id={id} composer={composer.link} insets={insets} />}
    </ChatPage>
  );
}
