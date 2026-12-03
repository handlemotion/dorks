import { useDork } from "@dorks/client/react";
import { useLocalSearchParams } from "expo-router";
import { SessionTabs } from "@/components/ChatTabs";
import { SessionThread } from "@/components/SessionThread";
import { ChatPage } from "@/components/ChatPage";
import { useColors } from "@/lib/theme";

/** One session, pushed from the home page: its title, then the thread with its own tab bar. */
export default function SessionScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  const c = useColors();
  return (
    <SessionTabs key={id} dorkId={id} dork={dork}>
      <ChatPage background={c.thread}>
        <SessionThread id={id} />
      </ChatPage>
    </SessionTabs>
  );
}
