import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { Button as ActionButton } from "@/components/Button";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { Glyph } from "@/components/Glass";
import { ChevronLeft, SidebarLeft, SidebarRight } from "@/components/icons";
import { LeftSidebar } from "@/components/LeftSidebar";
import { RightPanel } from "@/components/RightPanel";
import { SearchOverlay } from "@/components/SearchOverlay";
import type { ActivePanel, SessionThreadHandle } from "@/components/SessionThread";
import { ThreadPage } from "@/components/ThreadPage";
import { dorkFaceState } from "@/lib/dorkState";
import { useCurrentDork } from "@/lib/lastDork";
import { askForPush, onPendingDork, takePendingDork, useViewingDork } from "@/lib/push";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import type { AppPageId } from "@/lib/search";
import { type as size, useColors, useIsDark } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

/** New dork's first message, as on desktop (NewDorkDialog): it says hello and asks what it is for. */
const FIRST_MESSAGE = "Introduce yourself in one short line, then ask me what you should look after.";

type DrawerState = "closed" | "left" | "right";

const SPRING = { duration: 300, dampingRatio: 0.88, overshootClamping: true, reduceMotion: ReduceMotion.System } as const;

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

/**
 * The unified desktop-on-phone workspace shell:
 * - Center: the active chat (dork or worker, same exact thread UI) framed as a White Island card on the app shell.
 * - Swipe right (or top-left button): slides the island right to reveal the desktop-matched LeftSidebar.
 * - Swipe left (or top-right button): slides the island left to reveal the RightPanel button menu (no horizontal tabs).
 */
export default function Home() {
  const c = useColors();
  const dark = useIsDark();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(screenWidth * 0.84), 320);

  const { actions } = useDorksClient();
  const dorks = useDorks();
  const live = useMemo(() => (dorks ?? []).filter((d) => !d.archived), [dorks]);
  const primary = useMemo(() => primaryDorkOf(live), [live]);

  const { dork: asked } = useLocalSearchParams<{ dork?: string }>();
  const { org, token, user } = useWorkspace();
  const [currentId, setCurrentId] = useCurrentDork(user.id, org, live);
  const [wanted, setWanted] = useState<string | undefined>(() => asked ?? takePendingDork(org?.id));
  useEffect(() => setWanted(asked), [asked]);
  useEffect(() => onPendingDork(() => setWanted((w) => takePendingDork(org?.id) ?? w)), [org?.id]);

  useEffect(() => {
    if (!wanted || !live.some((d) => d.id === wanted)) return;
    setCurrentId(wanted);
    setWanted(undefined);
  }, [wanted, live, setCurrentId]);

  const current = useMemo<Dork | undefined>(() => {
    if (currentId) {
      const hit = live.find((d) => d.id === currentId);
      if (hit) return hit;
    }
    return primary ?? live[0];
  }, [currentId, live, primary]);

  // Reset active details panel whenever the selected chat changes.
  const [activePanel, setActivePanel] = useState<ActivePanel>({ key: null });
  const prevChatId = useRef(current?.id);
  useEffect(() => {
    if (prevChatId.current !== current?.id) {
      prevChatId.current = current?.id;
      setActivePanel({ key: null });
    }
  }, [current?.id]);

  // Notifications: permission is asked once a dork has replied while you watch, never at launch.
  const states = useRef(new Map<string, string>());
  const askedPush = useRef(false);
  useEffect(() => {
    let replied = false;
    for (const d of live) {
      if (isDork(d) && states.current.get(d.id) === "working" && d.state === "idle") replied = true;
      states.current.set(d.id, d.state);
    }
    if (!replied || askedPush.current || AppState.currentState !== "active") return;
    askedPush.current = true;
    setTimeout(() => void askForPush(token), 1200);
  }, [live, token]);

  // Drawer state & UI-thread shared value.
  const [drawer, setDrawer] = useState<DrawerState>("closed");
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);
  const hasRight = !!current;

  const commitDrawer = useCallback((next: DrawerState, withHaptic: boolean) => {
    setDrawer((prev) => {
      if (prev !== next && withHaptic) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      return next;
    });
    if (next !== "closed") void KeyboardController.dismiss();
  }, []);

  const snapTo = useCallback(
    (next: DrawerState, velocity = 0) => {
      const target = next === "left" ? drawerWidth : next === "right" ? -drawerWidth : 0;
      translateX.set(withSpring(target, { ...SPRING, velocity }));
      commitDrawer(next, true);
    },
    [drawerWidth, translateX, commitDrawer],
  );

  const openLeft = useCallback(() => snapTo("left"), [snapTo]);
  const openRight = useCallback(() => {
    if (current) snapTo("right");
  }, [current, snapTo]);
  const closeDrawer = useCallback(() => snapTo("closed"), [snapTo]);

  // Keep drawer translation aligned if screen width changes while open.
  useEffect(() => {
    if (drawer === "left") translateX.set(drawerWidth);
    else if (drawer === "right") translateX.set(-drawerWidth);
  }, [drawerWidth, drawer, translateX]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-18, 18])
        .failOffsetY([-12, 12])
        .onBegin(() => {
          "worklet";
          startX.set(translateX.get());
        })
        .onUpdate((e) => {
          "worklet";
          const minX = hasRight ? -drawerWidth : 0;
          const next = startX.get() + e.translationX;
          translateX.set(Math.max(minX, Math.min(drawerWidth, next)));
        })
        .onEnd((e) => {
          "worklet";
          const pos = translateX.get();
          const vx = e.velocityX;
          const threshold = drawerWidth * 0.32;
          let target: DrawerState = "closed";
          if (pos > 0) {
            if (vx > 380 || (vx > -250 && pos > threshold)) target = "left";
          } else if (pos < 0 && hasRight) {
            if (vx < -380 || (vx < 250 && pos < -threshold)) target = "right";
          }
          const dest = target === "left" ? drawerWidth : target === "right" ? -drawerWidth : 0;
          translateX.set(withSpring(dest, { ...SPRING, velocity: vx }));
          scheduleOnRN(commitDrawer, target, true);
        }),
    [drawerWidth, hasRight, startX, translateX, commitDrawer],
  );

  const islandStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.get() }],
  }));

  const leftLayerStyle = useAnimatedStyle(() => ({
    opacity: translateX.get() > 0 ? 1 : 0,
  }));

  const rightLayerStyle = useAnimatedStyle(() => ({
    opacity: translateX.get() < 0 ? 1 : 0,
  }));

  const scrimStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, Math.abs(translateX.get()) / Math.max(1, drawerWidth));
    return { opacity: progress * (dark ? 0.32 : 0.08) };
  });

  // Search overlay
  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => {
    void KeyboardController.dismiss();
    setSearching(true);
  }, []);

  const selectChat = useCallback(
    (id: string) => {
      setCurrentId(id);
      if (drawer !== "closed") closeDrawer();
    },
    [setCurrentId, drawer, closeDrawer],
  );

  const openFound = useCallback(
    (id: string) => {
      setSearching(false);
      if (id) selectChat(id);
    },
    [selectChat],
  );

  const openPage = useCallback(
    (id: AppPageId) => {
      setSearching(false);
      router.push(`/${id}`);
    },
    [router],
  );

  const newDork = useCallback(
    () =>
      askName((title) => {
        const faceSeed = Math.random().toString(36).slice(2, 10);
        actions.createDork({ mode: "nerd", title, message: FIRST_MESSAGE, faceSeed }).then(
          ({ id }) => setWanted(id),
          (error: unknown) => Alert.alert("Could not start the dork", error instanceof Error ? error.message : String(error)),
        );
      }),
    [actions],
  );

  const archiveChat = useCallback(
    (dork: Dork) => {
      const remaining = live.filter((d) => d.id !== dork.id);
      const fallback = primary && primary.id !== dork.id ? primary.id : remaining[0]?.id;
      setCurrentId(fallback);
      void actions.archiveDork(dork.id, true);
    },
    [live, primary, setCurrentId, actions],
  );

  const threadRef = useRef<SessionThreadHandle>(null);
  const selectPanel = useCallback((key: string | null) => {
    threadRef.current?.send({ kind: "selectPanel", key });
    if (key === null) setActivePanel({ key: null });
  }, []);

  // The dork on screen holds its pushes while visible in the center island.
  useViewingDork(drawer === "closed" && !searching && current && isDork(current) ? current.id : undefined, actions.viewing);

  const islandMargins = {
    marginTop: insets.top + 4,
    marginBottom: Math.max(insets.bottom - 14, 4),
    marginHorizontal: 6,
  };

  return (
    <View style={[s.shell, { backgroundColor: c.shell }]}>
      {/* Left Sidebar (revealed by swiping right) */}
      <Animated.View
        pointerEvents={drawer === "left" ? "auto" : "none"}
        accessibilityElementsHidden={drawer !== "left"}
        importantForAccessibility={drawer === "left" ? "auto" : "no-hide-descendants"}
        style={[s.drawer, s.leftDrawer, { width: drawerWidth }, leftLayerStyle]}
      >
        <LeftSidebar activeId={current?.id} onSelect={selectChat} onNewDork={newDork} onSearch={openSearch} onClose={closeDrawer} />
      </Animated.View>

      {/* Right Panel button menu (revealed by swiping left) */}
      <Animated.View
        pointerEvents={drawer === "right" ? "auto" : "none"}
        accessibilityElementsHidden={drawer !== "right"}
        importantForAccessibility={drawer === "right" ? "auto" : "no-hide-descendants"}
        style={[s.drawer, s.rightDrawer, { width: drawerWidth }, rightLayerStyle]}
      >
        <RightPanel
          chat={current}
          activePanel={activePanel.key}
          onSelectPanel={selectPanel}
          onSelectSession={selectChat}
          onArchive={archiveChat}
          onClose={closeDrawer}
        />
      </Animated.View>

      {/* Center White Island (desktop-matched solid rounded card on the shell) */}
      <GestureDetector gesture={pan}>
        <Animated.View
          style={[
            s.island,
            islandMargins,
            {
              backgroundColor: c.island,
              borderColor: c.islandBorder,
              shadowOpacity: dark ? 0.35 : 0.06,
            },
            islandStyle,
          ]}
        >
          <IslandHeader
            chat={current}
            activePanel={activePanel}
            onOpenLeft={openLeft}
            onOpenRight={openRight}
            onBackToChat={() => selectPanel(null)}
          />

          <View style={s.islandBody}>
            {dorks !== undefined && !current ? (
              <View style={s.empty}>
                <DorkFace state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={56} label="" />
                <Text style={[s.emptyText, { color: c.muted }]}>No dorks yet.</Text>
                <ActionButton size="sm" intent="outline" label="New dork" systemImage="plus" onPress={newDork} />
              </View>
            ) : current ? (
              <ThreadPage
                key={current.id}
                id={current.id}
                pooled
                topInset={0}
                background={c.island}
                accent={isDork(current) ? sentBubble(faceSeedOf(current)) : undefined}
                threadRef={threadRef}
                onSelectSession={selectChat}
                onPanelChange={setActivePanel}
              />
            ) : null}
          </View>

          {/* Tap-to-close scrim while a drawer is open */}
          <Animated.View pointerEvents={drawer === "closed" ? "none" : "auto"} style={[StyleSheet.absoluteFill, s.scrim, scrimStyle]}>
            <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close panel" onPress={closeDrawer} />
          </Animated.View>
        </Animated.View>
      </GestureDetector>

      {searching && <SearchOverlay onClose={() => setSearching(false)} onOpen={openFound} onOpenPage={openPage} />}
    </View>
  );
}

/**
 * The White Island's 48pt top bar (matching desktop's PageHeader / DorkHeader):
 * - Left: sidebar toggle (or "< Chat" when viewing a details panel).
 * - Center: same clean face + title identity for both dorks and workers (or the open panel's title).
 * - Right: right-panel button menu toggle.
 */
function IslandHeader({
  chat,
  activePanel,
  onOpenLeft,
  onOpenRight,
  onBackToChat,
}: {
  chat?: Dork;
  activePanel: ActivePanel;
  onOpenLeft: () => void;
  onOpenRight: () => void;
  onBackToChat: () => void;
}) {
  const c = useColors();
  const dorkThread = !!chat && isDork(chat);
  const state = dorkFaceState(chat?.state, { attention: chat?.needsAttention, unread: chat?.unread });
  const showingPanel = activePanel.key !== null;
  const title = showingPanel ? activePanel.title || "Details" : chat?.title || (dorkThread ? "New dork" : "Dorks");

  return (
    <View style={[s.header, { borderBottomColor: c.hairline, backgroundColor: c.island }]}>
      <View style={s.headerSide}>
        {showingPanel ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Back to chat"
            onPress={onBackToChat}
            hitSlop={6}
            style={({ pressed }) => [s.backBtn, pressed && { backgroundColor: c.selected }]}
          >
            <Glyph symbol="chevron.left" icon={ChevronLeft} size={14} color={c.text} weight="semibold" />
            <Text style={[s.backLabel, { color: c.text }]}>Chat</Text>
          </Pressable>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open sidebar"
            onPress={onOpenLeft}
            hitSlop={6}
            style={({ pressed }) => [s.headerBtn, pressed && { backgroundColor: c.selected }]}
          >
            <Glyph symbol="sidebar.left" icon={SidebarLeft} size={17} color={c.muted} />
          </Pressable>
        )}
      </View>

      <View style={s.headerCenter} pointerEvents="none">
        {!showingPanel && chat && (
          <View style={s.headerFace}>
            {dorkThread ? (
              <DorkFace seed={faceSeedOf(chat)} state={state} size={22} label="" />
            ) : (
              <DorkFace fill="none" seed={chat.id} state={state} size={18} label="" />
            )}
          </View>
        )}
        <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
          {title}
        </Text>
      </View>

      <View style={[s.headerSide, s.headerRight]}>
        {chat && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open details panel"
            onPress={onOpenRight}
            hitSlop={6}
            style={({ pressed }) => [s.headerBtn, pressed && { backgroundColor: c.selected }]}
          >
            <Glyph symbol="sidebar.right" icon={SidebarRight} size={17} color={showingPanel ? c.brand : c.muted} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  shell: { flex: 1 },
  drawer: { position: "absolute", top: 0, bottom: 0 },
  leftDrawer: { left: 0 },
  rightDrawer: { right: 0 },
  island: {
    flex: 1,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    shadowColor: "#000000",
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  islandBody: { flex: 1, minHeight: 0 },
  scrim: { backgroundColor: "#000000" },
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSide: { width: 68, flexDirection: "row", alignItems: "center" },
  headerRight: { justifyContent: "flex-end" },
  headerBtn: { width: 34, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  backBtn: { flexDirection: "row", alignItems: "center", gap: 3, height: 34, paddingHorizontal: 8, borderRadius: 8 },
  backLabel: { fontSize: 14, fontWeight: "500" },
  headerCenter: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 4 },
  headerFace: { flexShrink: 0 },
  headerTitle: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "500" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  emptyText: { fontSize: size.ui, lineHeight: 21 },
});
