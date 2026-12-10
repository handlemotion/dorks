import { useDork } from "@dorks/client/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import ChevronLeft from "lucide-react-native/icons/chevron-left";
import Plus from "lucide-react-native/icons/plus";
import { useEffect } from "react";
import { FloatingBar } from "@/components/FloatingBar";
import { GlassCircle } from "@/components/Glass";
import { ThreadPage } from "@/components/ThreadPage";
import { ThreadTitle } from "@/components/ThreadTitle";
import { isDork } from "@/lib/screenKind";
import { useColors } from "@/lib/theme";

/**
 * A worker's thread, pushed over the dorks from its card or the dork's Details, with no bar: Back and New tab float as glass circles at
 * the top corners and its title in a glass pill between them. The edge swipe still goes back. Its tab row (Chat details' tabs) is in
 * the thread; New tab sits at the top right, where the scrolling tab row cannot carry it off screen.
 *
 * A dork has no screen of its own: it is a page of the home pager, so a link to one goes back there, on that dork.
 */
export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const dork = useDork(id);
  const router = useRouter();
  const c = useColors();
  const dorkThread = !!dork && isDork(dork) && !dork.archived;
  useEffect(() => {
    if (dorkThread) router.dismissTo({ pathname: "/", params: { dork: id } });
  }, [dorkThread, id, router]);
  const back = () => (router.canGoBack() ? router.back() : router.replace("/"));
  return (
    <ThreadPage
      key={id}
      id={id}
      background={c.thread}
      bar={(thread) => (
        <FloatingBar
          fade={c.thread}
          left={<GlassCircle symbol="chevron.left" icon={ChevronLeft} label="Back" onPress={back} />}
          center={<ThreadTitle dork={dork ?? undefined} title={dork?.title || "New chat"} dorkThread={false} />}
          right={<GlassCircle symbol="plus" icon={Plus} label="New tab" onPress={() => thread.current?.send({ kind: "newTab" })} />}
        />
      )}
    />
  );
}
