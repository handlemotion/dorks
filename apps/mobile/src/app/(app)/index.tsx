import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import { Button, Divider } from "@expo/ui/swift-ui";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import Search from "lucide-react-native/icons/search";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, FlatList, Platform, StyleSheet, Text, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated from "react-native-reanimated";
import { AccountPage } from "@/components/AccountPage";
import { Button as ActionButton } from "@/components/Button";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { DorkSwitcher } from "@/components/DorkSwitcher";
import { FloatingBar } from "@/components/FloatingBar";
import { Glyph } from "@/components/Glass";
import { GlassMenu } from "@/components/GlassMenu";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import type { AppPageId } from "@/lib/search";
import { SearchOverlay } from "@/components/SearchOverlay";
import { ThreadPage } from "@/components/ThreadPage";
import { askForPush, onPendingDork, takePendingDork, useViewingDork } from "@/lib/push";
import { dorkPagesOf, faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import { useWorkspace } from "@/lib/workspaces";
import { useCurrentDork } from "@/lib/lastDork";
import { type as size, useColors } from "@/lib/theme";

/** How many threads stay loaded: the current one, its neighbours once it has settled, and the last ones visited. */
const KEEP = 4;
/** New dork's first message, as on desktop (NewDorkDialog): it says hello and asks what it is for. */
const FIRST_MESSAGE = "Introduce yourself in one short line, then ask me what you should look after.";
/** How far past the first dork a swipe must pull, when let go, to open search (the search that lives to the left of your dorks). */
const PULL_TO_SEARCH = 72;

/** Asks for the new dork's name: the system's text alert on iOS. */
function askName(then: (name: string) => void) {
  if (Platform.OS === "ios") {
    Alert.prompt(
      "New dork",
      "What should it be called?",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Create", isPreferred: true, onPress: (v?: string) => v?.trim() && then(v.trim()) },
      ],
      "plain-text",
    );
    return;
  }
  const name = globalThis.prompt?.("New dork: what should it be called?")?.trim();
  if (name) then(name);
}

/** The pager's last page, right of the last dork: your account (AccountPage). */
const ACCOUNT = { id: "account" } as const;
type Page = Dork | typeof ACCOUNT;

/** Keeps `id` first, then `near`, then the rest by recency, at most KEEP. */
const keep = (warm: string[], id: string, near: string[] = []) => [...new Set([id, ...near, ...warm])].slice(0, KEEP);

/**
 * The app is the dorks' threads (docs/mobile.md, "Layout"): one page per dork, the primary first, side by side in a native paging
 * scroll view. A swipe left or right goes to the next dork; vertical scrolling stays the thread's (UIKit locks a drag to one axis), and
 * a swipe that starts puts the keyboard away. Each page is its own thread, kept loaded while it is one of the last few visited, so it
 * keeps its place and its draft. The title is the dork switcher (DorkSwitcher), and More at the top right holds Search, the current
 * dork's Details and Mark done. Your account (AccountPage) is the last page, right of the last dork: a swipe past it lands there and a
 * swipe back returns, and your avatar at the top left jumps to it at once (a cut, or one page's slide from the last dork, never a pass
 * through every dork between). The floating bar fades away on it, since the page has its own heading. Search (SearchOverlay)
 * is also to the left of your dorks: pull the first one to the right and let go. It is the pager's own overscroll, not an edge swipe, so
 * it never competes with iOS's back swipe. Workers open from their cards, the Details sheet and search.
 */
export default function Home() {
  const c = useColors();
  const router = useRouter();
  // Each page is exactly the pager's own size, measured, never the window's: the list re-renders its pages when it changes (`extraData`),
  // so a page can never be laid out wider or taller than the screen it is on.
  const [page, setPage] = useState({ width: 0, height: 0 });
  const { width, height } = page;
  const measure = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    setPage((p) => (p.width === w && p.height === h ? p : { width: w, height: h }));
  };
  const { actions } = useDorksClient();
  const dorks = useDorks();
  const pages = useMemo(() => dorkPagesOf(dorks), [dorks]);
  const primary = useMemo(() => primaryDorkOf(dorks), [dorks]);

  // The current dork by id, so a page added or done elsewhere does not move it; a dork asked for (a link, New dork) that the list does
  // not have yet becomes current when it arrives.
  const { dork: asked } = useLocalSearchParams<{ dork?: string }>();
  const { org, token, user } = useWorkspace();
  const [currentId, setCurrentId] = useCurrentDork(user.id, org, pages);
  // A tapped notification's dork (src/lib/push.ts) counts as asked for too.
  const [wanted, setWanted] = useState<string | undefined>(() => asked ?? takePendingDork(org?.id));
  useEffect(() => setWanted(asked), [asked]);
  useEffect(() => onPendingDork(() => setWanted((w) => takePendingDork(org?.id) ?? w)), [org?.id]);
  // On your account page (the pager's last page) rather than a dork's; the current dork stays the one to go back to.
  const [onAccount, setOnAccount] = useState(false);
  useEffect(() => {
    if (!wanted || !pages.some((d) => d.id === wanted)) return;
    setCurrentId(wanted);
    setOnAccount(false);
    setWanted(undefined);
  }, [wanted, pages]);
  const found = pages.findIndex((d) => d.id === currentId);
  const index = Math.max(found, 0);
  const current = pages[index] as Dork | undefined;

  // Notifications: permission is asked once a dork has replied while you watch (a turn that ends with the app in front), never at
  // launch; iOS asks only the first time.
  const states = useRef(new Map<string, string>());
  const askedPush = useRef(false);
  useEffect(() => {
    let replied = false;
    for (const d of pages) {
      if (states.current.get(d.id) === "working" && d.state === "idle") replied = true;
      states.current.set(d.id, d.state);
    }
    if (!replied || askedPush.current || AppState.currentState !== "active") return;
    askedPush.current = true;
    setTimeout(() => void askForPush(token), 1200); // after the reply has shown
  }, [pages, token]);

  const [warm, setWarm] = useState<string[]>([]);
  const near = [pages[index - 1]?.id, pages[index + 1]?.id].filter((id): id is string => !!id).join(" ");
  useEffect(() => {
    if (!current) return;
    setWarm((w) => keep(w, current.id));
    const timer = setTimeout(() => setWarm((w) => keep(w, current.id, near ? near.split(" ") : [])), 1500);
    return () => clearTimeout(timer);
  }, [current?.id, near]);

  const items = useMemo<Page[]>(() => [...pages, ACCOUNT], [pages]);
  // Where the pager should rest: the current dork's page, or the account page after the last dork.
  const at = onAccount ? pages.length : index;
  // The page the list rests on, so a programmatic scroll and the swipe that follows it do not both count as a change.
  const list = useRef<FlatList<Page>>(null);
  const shown = useRef(0);
  const laidOut = useRef({ width: 0, count: 0 });
  useEffect(() => {
    const same = laidOut.current.width === width && laidOut.current.count === pages.length;
    if ((shown.current === at && same) || !pages.length || !width) return;
    shown.current = at;
    laidOut.current = { width, count: pages.length };
    list.current?.scrollToOffset({ offset: at * width, animated: false });
  }, [at, width, pages.length]);

  const select = useCallback(
    (i: number) => {
      const dork = pages[i];
      if (!dork || i === shown.current) return;
      shown.current = i;
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      void KeyboardController.dismiss();
      setCurrentId(dork.id);
      setOnAccount(false);
      list.current?.scrollToOffset({ offset: i * width, animated: true });
    },
    [pages, width],
  );
  // Your avatar: straight to the account page. From the last dork that is one page's slide; from further away a cut, so it never
  // scrolls through every dork between.
  const openAccount = () => {
    const last = pages.length;
    if (shown.current === last) return;
    const slide = shown.current === last - 1;
    shown.current = last;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    void KeyboardController.dismiss();
    setOnAccount(true);
    list.current?.scrollToOffset({ offset: last * width, animated: slide });
  };
  // A page from search: your account is the pager's last page, the rest are pushed over Home.
  const openPage = (id: AppPageId) => {
    setSearching(false);
    if (id === "account") openAccount();
    else router.push(`/${id}`);
  };
  // A page is current once the pager rests on it: when a swipe's momentum ends, or when a slow drag is let go exactly on a page (it
  // never decelerates, so it sends no momentum event). Not while it moves, which would count every page a fast drag passes. The web
  // render (the preview) sends neither event, so there it reads the scroll position.
  const settled = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const x = e.nativeEvent.contentOffset.x;
    const i = Math.round(x / width);
    if (Math.abs(x - i * width) > 1 || i === shown.current || !items[i]) return;
    shown.current = i;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setOnAccount(i === pages.length);
    if (pages[i]) setCurrentId(pages[i].id);
  };

  const newDork = () =>
    askName((title) => {
      const faceSeed = Math.random().toString(36).slice(2, 10);
      actions.createDork({ mode: "nerd", title, message: FIRST_MESSAGE, faceSeed }).then(
        ({ id }) => setWanted(id),
        (error: unknown) => Alert.alert("Could not start the dork", error instanceof Error ? error.message : String(error)),
      );
    });
  const [searching, setSearching] = useState(false);
  const search = () => {
    void KeyboardController.dismiss();
    setSearching(true);
  };
  // A dork found goes to its page; a worker, or a chat the list does not hold, opens its thread.
  const openFound = (id: string, dork: Dork | undefined) => {
    setSearching(false);
    if (dork && isDork(dork)) setWanted(id);
    else if (id) router.push({ pathname: "/chat/[id]", params: { id } });
  };
  const released = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (e.nativeEvent.contentOffset.x < -PULL_TO_SEARCH && !searching) {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      search();
    }
    settled(e);
  };

  // The dork on screen holds its pushes (Dorks Cloud skips a turn you are watching); your account page or search shows none.
  useViewingDork(!onAccount && !searching ? current?.id : undefined, actions.viewing);

  const markDone = (dork: Dork) => {
    // The page goes; the one before it takes its place.
    setCurrentId(pages[index - 1]?.id ?? pages[index + 1]?.id);
    void actions.archiveDork(dork.id, true);
  };

  return (
    <View style={[s.fill, { backgroundColor: c.thread }]} onLayout={measure}>
      {dorks !== undefined && pages.length === 0 ? (
        <View style={s.empty}>
          {/* The empty states' face, as on the desktop: the grey ball, asleep while there is nothing yet. */}
          <DorkFace asleep state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={56} label="" />
          <Text style={[s.emptyText, { color: c.muted }]}>No dorks yet.</Text>
          <ActionButton size="sm" intent="outline" label="New dork" systemImage="plus" onPress={newDork} />
        </View>
      ) : width > 0 ? (
        <>
          {/* What a pull past the first dork uncovers: the way to search. The pages cover it otherwise. */}
          <View pointerEvents="none" style={[s.pull, { backgroundColor: c.selected }]}>
            <Glyph symbol="magnifyingglass" icon={Search} size={20} color={c.muted} />
          </View>
          <FlatList
            ref={list}
            data={items}
            extraData={[warm, page]}
            keyExtractor={(d) => d.id}
            horizontal
            pagingEnabled
            bounces
            alwaysBounceHorizontal
            showsHorizontalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            onMomentumScrollEnd={settled}
            onScrollEndDrag={released}
            onScroll={Platform.OS === "web" ? settled : undefined}
            scrollEventThrottle={Platform.OS === "web" ? 16 : undefined}
            getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
            renderItem={({ item }) => (
              <View style={Platform.OS === "web" ? s.webPage : { width, height }}>
                {item === ACCOUNT ? <AccountPage /> : warm.includes(item.id) ? <ThreadPage id={item.id} background={c.thread} accent={sentBubble(faceSeedOf(item as Dork))} /> : null}
              </View>
            )}
          />
        </>
      ) : null}
      <Animated.View pointerEvents={onAccount ? "none" : "box-none"} style={[s.bar, { opacity: onAccount ? 0 : 1 }]}>
        <FloatingBar
          left={<OrgSwitcher onPress={openAccount} />}
          center={<DorkSwitcher dorks={pages} index={index} onSelect={select} onNew={newDork} />}
          right={
            current && (
              <GlassMenu symbol="ellipsis" icon={Ellipsis} label="More">
                <Button label="Search" systemImage="magnifyingglass" onPress={search} />
                <Divider />
                <Button label="Details" systemImage="info.circle" onPress={() => router.push({ pathname: "/dork/[id]", params: { id: current.id } })} />
                <Button label="New dork" systemImage="plus" onPress={newDork} />
                {current.id !== primary?.id && (
                  <>
                    <Divider />
                    <Button label="Mark done" systemImage="checkmark.circle" onPress={() => markDone(current)} />
                  </>
                )}
              </GlassMenu>
            )
          }
        />
      </Animated.View>
      {searching && <SearchOverlay onClose={() => setSearching(false)} onOpen={openFound} onOpenPage={openPage} />}
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  emptyText: { fontSize: size.ui, lineHeight: 21 },
  // The floating bar's layer: it fades out on the account page, which has its own heading, and back in on a dork.
  bar: { position: "absolute", top: 0, left: 0, right: 0, transitionProperty: "opacity", transitionDuration: 160, transitionTimingFunction: "ease-out" },
  pull: { position: "absolute", left: 18, top: "50%", marginTop: -22, width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  // The web render (the preview) sizes a page by the viewport in CSS, so a resize lays it out at once, before the measured size arrives.
  webPage: { width: "100vw" as unknown as number, height: "100vh" as unknown as number },
});
