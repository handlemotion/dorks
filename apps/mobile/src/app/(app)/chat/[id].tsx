import { useDork, useDorksClient } from "@dorks/client/react";
import { Button, Divider } from "@expo/ui/swift-ui";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Plus from "lucide-react-native/icons/plus";
import { useRef } from "react";
import { ChatPage } from "@/components/ChatPage";
import { sentBubble } from "@/components/DorkFace";
import { FloatingBar } from "@/components/FloatingBar";
import { GlassCircle } from "@/components/Glass";
import { GlassMenu } from "@/components/GlassMenu";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { ThreadTitle } from "@/components/ThreadTitle";
import { faceSeedOf, isDork } from "@/lib/screenKind";
import { useColors } from "@/lib/theme";

/**
 * One thread, pushed over the inbox, with no bar: Back and More float as glass circles at the top corners, the dork's face and name in
 * a glass pill between them, and the messages scroll under all of it and under the floating composer. The edge swipe still goes back
 * (the native stack's gesture does not need a header).
 *
 * A dork's thread is a conversation (lib/screenKind.ts): its face in the pill, which opens its Details, and Send in its colour, the
 * colour its bubbles wear. A worker's thread keeps its tab row (Chat details' tabs, in the thread) and New tab sits at the top right,
 * where the scrolling tab row cannot carry it off screen.
 */
export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  const { actions } = useDorksClient();
  const router = useRouter();
  const c = useColors();
  const thread = useRef<SessionThreadHandle>(null);
  const composer = useThreadComposer(id, thread);
  const dorkThread = !!dork && isDork(dork);
  const title = dork?.title || (dorkThread ? "New dork" : "New chat");
  const details = () => {
    void Haptics.selectionAsync();
    router.push({ pathname: "/dork/[id]", params: { id } });
  };
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  return (
    <ChatPage
      key={id}
      background={c.thread}
      bar={
        <FloatingBar
          fade={c.thread}
          left={<GlassCircle symbol="chevron.left" icon={ChevronLeft} label="Back" onPress={back} />}
          center={<ThreadTitle dork={dork ?? undefined} title={title} dorkThread={dorkThread} onPress={dorkThread ? details : undefined} />}
          right={
            dorkThread ? (
              <GlassMenu symbol="ellipsis" icon={Ellipsis} label="More">
                <Button label="Details" systemImage="info.circle" onPress={details} />
                <Divider />
                <Button
                  label="Mark done"
                  systemImage="checkmark.circle"
                  onPress={() => {
                    void actions.archiveDork(id, true);
                    back();
                  }}
                />
              </GlassMenu>
            ) : (
              <GlassCircle symbol="plus" icon={Plus} label="New tab" onPress={() => thread.current?.send({ kind: "newTab" })} />
            )
          }
        />
      }
      composer={<ThreadComposer composer={composer} accent={dorkThread ? sentBubble(faceSeedOf(dork)) : undefined} />}
      jump={composer.jump}
      onKeyboard={(keyboard) => thread.current?.send({ kind: "keyboard", ...keyboard })}
    >
      {(insets) => <SessionThread ref={thread} id={id} composer={composer.link} insets={insets} />}
    </ChatPage>
  );
}
