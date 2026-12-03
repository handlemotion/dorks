import { useDork } from "@dorks/client/react";
import { useLocalSearchParams } from "expo-router";
import { SessionTabs } from "@/components/ChatTabs";
import { SessionThread } from "@/components/SessionThread";
import { ChatPage } from "@/components/ChatPage";

/** One session, pushed from the home page: its thread, then a tab for each pull request. */
export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  return (
    <SessionTabs key={id} dorkId={id} dork={dork}>
      <ChatPage>
        <SessionThread id={id} />
      </ChatPage>
    </SessionTabs>
  );
}
