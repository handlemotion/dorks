import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { Button as ActionButton } from "@/components/Button";
import type { DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { Glyph } from "@/components/Glass";
import { ChevronLeft, SidebarLeft, SidebarRight } from "@/components/icons";
import { LeftSidebar } from "@/components/LeftSidebar";
import { NewWorkerPage } from "@/components/NewWorkerPage";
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

const SPRING = { damping: 28, stiffness: 300, mass: 0.85, overshootClamping: true, reduceMotion: ReduceMotion.System } as const;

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

/** Asks for push permission once a dork finishes a reply while the app is active. */
function usePushOnReply(live: readonly Dork[], token: string) {
  const states = useRef(new Map<string, string>());
  const asked = useRef(false);
  useEffect(() => {
    let replied = false;
    for (const d of live) {
      if (isDork(d) && states.current.get(d.id) === "working" && d.state === "idle") replied = true;
      states.current.set(d.id, d.state);
    }
    if (!replied || asked.current || AppState.currentState !== "active") return;
    asked.current = true;
    setTimeout(() => void askForPush(token), 1200);
  }, [live, token]);
}

/** UI-thread swipeable drawer state and animated styles for the full-height White Island shell. */
function useDrawerShell(drawerWidth: number, hasRight: boolean, dark: boolean) {
  const [drawer, setDrawer] = useState<DrawerState>("closed");
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);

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
    if (hasRight) snapTo("right");
  }, [hasRight, snapTo]);
  const closeDrawer = useCallback(() => snapTo("closed"), [snapTo]);

  useEffect(() => {
    if (drawer === "left") translateX.set(drawerWidth);
    else if (drawer === "right") translateX.set(-drawerWidth);
  }, [drawerWidth, drawer, translateX]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([-10, 10])
        .failOffsetY([-14, 14])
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
          const threshold = drawerWidth * 0.28;
          let target: DrawerState = "closed";
          if (pos > 0 && (vx > 320 || (vx > -220 && pos > threshold))) target = "left";
          else if (pos < 0 && hasRight && (vx < -320 || (vx < 220 && pos < -threshold))) target = "right";
          const dest = target === "left" ? drawerWidth : target === "right" ? -drawerWidth : 0;
          translateX.set(withSpring(dest, { ...SPRING, velocity: vx }));
          scheduleOnRN(commitDrawer, target, true);
        }),
    [drawerWidth, hasRight, startX, translateX, commitDrawer],
  );

  const islandStyle = useAnimatedStyle(() => {
    const tx = translateX.get();
    return {
      transform: [{ translateX: tx }],
      borderRadius: interpolate(Math.abs(tx), [0, 28], [0, 38], Extrapolation.CLAMP),
    };
  });

  const leftLayerStyle = useAnimatedStyle(() => {
    const tx = translateX.get();
    return {
      opacity: interpolate(tx, [0, drawerWidth * 0.25], [0, 1], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(tx, [0, drawerWidth], [-24, 0], Extrapolation.CLAMP) }],
    };
  });

  const rightLayerStyle = useAnimatedStyle(() => {
    const tx = translateX.get();
    return {
      opacity: interpolate(tx, [-drawerWidth * 0.25, 0], [1, 0], Extrapolation.CLAMP),
      transform: [{ translateX: interpolate(tx, [-drawerWidth, 0], [0, 24], Extrapolation.CLAMP) }],
    };
  });

  const scrimStyle = useAnimatedStyle(() => {
    const progress = Math.min(1, Math.abs(translateX.get()) / Math.max(1, drawerWidth));
    return { opacity: progress * (dark ? 0.36 : 0.1) };
  });

  return { drawer, pan, openLeft, openRight, closeDrawer, islandStyle, leftLayerStyle, rightLayerStyle, scrimStyle };
}

/**
 * The unified desktop-on-phone workspace shell:
 * - Center: full phone-height White Island (no top/bottom cuts) showing the active dork, worker, or New worker form.
 * - Swipe right (or top-left button): smoothly slides the island right with rounded corners to reveal LeftSidebar.
 * - Swipe left (or top-right button): smoothly slides the island left to reveal RightPanel's button menu (no tabs).
 * - Pan gesture wraps only the header and thread viewport, never the composer, so tapping the field always focuses it.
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
  const [creatingWorker, setCreatingWorker] = useState<{ repo?: string } | null>(null);

  useEffect(() => setWanted(asked), [asked]);
  useEffect(() => onPendingDork(() => setWanted((w) => takePendingDork(org?.id) ?? w)), [org?.id]);
  useEffect(() => {
    if (!wanted || !live.some((d) => d.id === wanted)) return;
    setCreatingWorker(null);
    setCurrentId(wanted);
    setWanted(undefined);
  }, [wanted, live, setCurrentId]);

  const current = useMemo<Dork | undefined>(() => (currentId ? live.find((d) => d.id === currentId) : undefined) ?? primary ?? live[0], [currentId, live, primary]);

  const [activePanel, setActivePanel] = useState<ActivePanel>({ key: null });
  const prevChatId = useRef(current?.id);
  useEffect(() => {
    if (prevChatId.current !== current?.id) {
      prevChatId.current = current?.id;
      setActivePanel({ key: null });
    }
  }, [current?.id]);

  usePushOnReply(live, token);

  const hasRight = !!current && !creatingWorker;
  const { drawer, pan, openLeft, openRight, closeDrawer, islandStyle, leftLayerStyle, rightLayerStyle, scrimStyle } = useDrawerShell(drawerWidth, hasRight, dark);

  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => {
    void KeyboardController.dismiss();
    setSearching(true);
  }, []);

  const selectChat = useCallback(
    (id: string) => {
      setCreatingWorker(null);
      setCurrentId(id);
      if (drawer !== "closed") closeDrawer();
    },
    [setCurrentId, drawer, closeDrawer],
  );

  const startNewWorker = useCallback(
    (repo?: string) => {
      setCreatingWorker({ repo });
      if (drawer !== "closed") closeDrawer();
    },
    [drawer, closeDrawer],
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

  const viewingId = drawer === "closed" && !searching && !creatingWorker && current && isDork(current) ? current.id : undefined;
  useViewingDork(viewingId, actions.viewing);
  const activeChat = creatingWorker ? undefined : current;
  const drawerOpen = drawer !== "closed";

  return (
    <View style={[s.shell, { backgroundColor: c.shell }]}>
      <DrawerSlot side="left" open={drawer === "left"} width={drawerWidth} animatedStyle={leftLayerStyle}>
        <LeftSidebar activeId={activeChat?.id} creatingWorker={!!creatingWorker} onSelect={selectChat} onNewWorker={startNewWorker} onNewDork={newDork} onSearch={openSearch} onClose={closeDrawer} />
      </DrawerSlot>

      <DrawerSlot side="right" open={drawer === "right"} width={drawerWidth} animatedStyle={rightLayerStyle}>
        <RightPanel chat={activeChat} activePanel={activePanel.key} onSelectPanel={selectPanel} onSelectSession={selectChat} onArchive={archiveChat} onClose={closeDrawer} />
      </DrawerSlot>

      <Animated.View
        style={[
          s.island,
          {
            backgroundColor: c.island,
            borderColor: drawerOpen ? c.islandBorder : "transparent",
            borderWidth: drawerOpen ? StyleSheet.hairlineWidth : 0,
            shadowOpacity: dark ? 0.45 : 0.1,
          },
          islandStyle,
        ]}
      >
        <GestureDetector gesture={pan}>
          <View>
            <IslandHeader
              topInset={insets.top}
              chat={activeChat}
              creatingWorker={!!creatingWorker}
              activePanel={activePanel}
              onOpenLeft={openLeft}
              onOpenRight={openRight}
              onBackToChat={() => selectPanel(null)}
            />
          </View>
        </GestureDetector>

        <View style={s.islandBody}>
          <IslandContent
            creatingWorker={creatingWorker}
            dorksLoaded={dorks !== undefined}
            current={current}
            pan={pan}
            threadRef={threadRef}
            onStartNewWorker={startNewWorker}
            onNewDork={newDork}
            onCreatedWorker={(id) => {
              setCreatingWorker(null);
              setWanted(id);
            }}
            onSelectSession={selectChat}
            onPanelChange={setActivePanel}
          />
        </View>

        {drawerOpen && (
          <GestureDetector gesture={pan}>
            <Animated.View style={[StyleSheet.absoluteFill, s.scrim, scrimStyle]}>
              <Pressable style={StyleSheet.absoluteFill} accessibilityRole="button" accessibilityLabel="Close panel" onPress={closeDrawer} />
            </Animated.View>
          </GestureDetector>
        )}
      </Animated.View>

      {searching && <SearchOverlay onClose={() => setSearching(false)} onOpen={openFound} onOpenPage={openPage} />}
    </View>
  );
}

function DrawerSlot({ side, open, width, animatedStyle, children }: { side: "left" | "right"; open: boolean; width: number; animatedStyle: object; children: React.ReactNode }) {
  return (
    <Animated.View
      pointerEvents={open ? "auto" : "none"}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? "auto" : "no-hide-descendants"}
      style={[s.drawer, side === "left" ? s.leftDrawer : s.rightDrawer, { width }, animatedStyle]}
    >
      {children}
    </Animated.View>
  );
}

function IslandContent({
  creatingWorker,
  dorksLoaded,
  current,
  pan,
  threadRef,
  onStartNewWorker,
  onNewDork,
  onCreatedWorker,
  onSelectSession,
  onPanelChange,
}: {
  creatingWorker: { repo?: string } | null;
  dorksLoaded: boolean;
  current?: Dork;
  pan: DrawerPanGesture;
  threadRef: React.RefObject<SessionThreadHandle | null>;
  onStartNewWorker: (repo?: string) => void;
  onNewDork: () => void;
  onCreatedWorker: (id: string) => void;
  onSelectSession: (id: string) => void;
  onPanelChange: (panel: ActivePanel) => void;
}) {
  const c = useColors();
  if (creatingWorker) {
    return <NewWorkerPage key={creatingWorker.repo ?? "__new__"} initialRepo={creatingWorker.repo} gesture={pan} onCreated={onCreatedWorker} />;
  }
  if (dorksLoaded && !current) {
    return (
      <View style={s.empty}>
        <DorkFace state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={56} label="" />
        <Text style={[s.emptyText, { color: c.muted }]}>No dorks yet.</Text>
        <View style={s.emptyActions}>
          <ActionButton size="sm" intent="outline" label="New worker" systemImage="plus" onPress={() => onStartNewWorker()} />
          <ActionButton size="sm" intent="outline" label="New dork" systemImage="plus" onPress={onNewDork} />
        </View>
      </View>
    );
  }
  if (!current) return null;
  return (
    <ThreadPage
      id={current.id}
      topInset={0}
      gesture={pan}
      background={c.island}
      accent={isDork(current) ? sentBubble(faceSeedOf(current)) : undefined}
      threadRef={threadRef}
      onSelectSession={onSelectSession}
      onPanelChange={onPanelChange}
    />
  );
}

function HeaderFace({ chat }: { chat: Dork }) {
  const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  if (chat.icon) return <Text style={s.headerEmoji}>{chat.icon}</Text>;
  if (isDork(chat)) return <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={22} label="" />;
  return <DorkFace seed={faceSeedOf(chat)} state={state} size={20} label="" />;
}

function IslandHeader({
  topInset,
  chat,
  creatingWorker,
  activePanel,
  onOpenLeft,
  onOpenRight,
  onBackToChat,
}: {
  topInset: number;
  chat?: Dork;
  creatingWorker: boolean;
  activePanel: ActivePanel;
  onOpenLeft: () => void;
  onOpenRight: () => void;
  onBackToChat: () => void;
}) {
  const c = useColors();
  const showingPanel = !creatingWorker && activePanel.key !== null;
  const fallbackTitle = chat && isDork(chat) ? "New dork" : "Dorks";
  const title = creatingWorker ? "New worker" : showingPanel ? activePanel.title || "Details" : chat?.title || fallbackTitle;

  return (
    <View style={[s.headerWrap, { paddingTop: topInset, borderBottomColor: c.hairline, backgroundColor: c.island }]}>
      <View style={s.header}>
        <View style={s.headerSide}>
          {showingPanel ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Back to chat" onPress={onBackToChat} hitSlop={6} style={({ pressed }) => [s.backBtn, pressed && { backgroundColor: c.selected }]}>
              <Glyph symbol="chevron.left" icon={ChevronLeft} size={14} color={c.text} weight="semibold" />
              <Text style={[s.backLabel, { color: c.text }]}>Chat</Text>
            </Pressable>
          ) : (
            <Pressable accessibilityRole="button" accessibilityLabel="Open sidebar" onPress={onOpenLeft} hitSlop={6} style={({ pressed }) => [s.headerBtn, pressed && { backgroundColor: c.selected }]}>
              <Glyph symbol="sidebar.left" icon={SidebarLeft} size={17} color={c.muted} />
            </Pressable>
          )}
        </View>

        <View style={s.headerCenter} pointerEvents="none">
          {!showingPanel && !creatingWorker && chat && (
            <View style={s.headerFace}>
              <HeaderFace chat={chat} />
            </View>
          )}
          <Text numberOfLines={1} style={[s.headerTitle, { color: creatingWorker ? c.muted : c.text }]}>
            {title}
          </Text>
        </View>

        <View style={[s.headerSide, s.headerRight]}>
          {chat && !creatingWorker && (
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
    borderCurve: "continuous",
    overflow: "hidden",
    shadowColor: "#000000",
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 0 },
  },
  islandBody: { flex: 1, minHeight: 0 },
  scrim: { backgroundColor: "#000000" },
  headerWrap: { borderBottomWidth: StyleSheet.hairlineWidth },
  header: {
    height: 48,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  headerSide: { width: 68, flexDirection: "row", alignItems: "center" },
  headerRight: { justifyContent: "flex-end" },
  headerBtn: { width: 34, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  backBtn: { flexDirection: "row", alignItems: "center", gap: 3, height: 34, paddingHorizontal: 8, borderRadius: 8 },
  backLabel: { fontSize: 14, fontWeight: "500" },
  headerCenter: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7, paddingHorizontal: 4 },
  headerFace: { flexShrink: 0 },
  headerEmoji: { fontSize: 16, lineHeight: 20 },
  headerTitle: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "500" },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  emptyText: { fontSize: size.ui, lineHeight: 21 },
  emptyActions: { flexDirection: "row", gap: 10 },
});
