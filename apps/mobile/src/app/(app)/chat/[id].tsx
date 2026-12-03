import { useDork } from "@dorks/client/react";
import { Stack, useLocalSearchParams } from "expo-router";
import { useRef } from "react";
import { ChatPage } from "@/components/ChatPage";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { useColors } from "@/lib/theme";

/**
 * One session, pushed from the home page. Its top rail is the native stack header, as on every other pushed page: the system back
 * button and edge swipe, the chat's title (truncated by the system; "New chat" until it has one) and New tab at the opposite edge,
 * where the thread's scrolling tab row below cannot carry it off screen. The header's colour is set in the (app) layout.
 */
export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  const c = useColors();
  const thread = useRef<SessionThreadHandle>(null);
  const composer = useThreadComposer(id, thread);
  return (
    <>
      <Stack.Screen options={{ title: dork?.title || "New chat" }} />
      <Stack.Toolbar placement="right">
        <Stack.Toolbar.Button icon="plus" accessibilityLabel="New tab" onPress={() => thread.current?.send({ kind: "newTab" })} />
      </Stack.Toolbar>
      <ChatPage key={id} background={c.thread}>
        <SessionThread ref={thread} id={id} composer={composer.link} />
        <ThreadComposer composer={composer} />
      </ChatPage>
    </>
  );
}
