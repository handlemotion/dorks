import { useDork } from "@dorks/client/react";
import { Stack, useLocalSearchParams } from "expo-router";
import { useRef } from "react";
import { ChatPage } from "@/components/ChatPage";
import { sentBubble } from "@/components/DorkFace";
import { DorkHeader } from "@/components/DorkHeader";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { faceSeedOf, isDork } from "@/lib/screenKind";
import { useColors } from "@/lib/theme";

/**
 * One session, pushed from the home page. Its top rail is the native stack header, as on every other pushed page: the system back
 * button and edge swipe, the chat's title (truncated by the system; "New chat" until it has one) and New tab at the opposite edge,
 * where the thread's scrolling tab row below cannot carry it off screen. The header's colour is set in the (app) layout.
 *
 * A dork's thread is a conversation (lib/screenKind.ts): its face beside its name in the header, as the desktop's DorkHeader and
 * Messages show a contact, and Send in its colour, the colour its bubbles wear in the thread.
 */
export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  const c = useColors();
  const thread = useRef<SessionThreadHandle>(null);
  const composer = useThreadComposer(id, thread);
  const dorkThread = !!dork && isDork(dork);
  const title = dork?.title || (dorkThread ? "New dork" : "New chat");
  return (
    <>
      <Stack.Screen options={{ title, headerTitle: dorkThread ? () => <DorkHeader dork={dork} title={title} /> : undefined }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="New tab" onPress={() => thread.current?.send({ kind: "newTab" })} />
      </Stack.Toolbar>
      <ChatPage key={id} background={c.thread}>
        <SessionThread ref={thread} id={id} composer={composer.link} />
        <ThreadComposer composer={composer} accent={dorkThread ? sentBubble(faceSeedOf(dork)) : undefined} />
      </ChatPage>
    </>
  );
}
