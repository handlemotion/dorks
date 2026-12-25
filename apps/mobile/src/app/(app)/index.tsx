import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Keyboard, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { Button as ActionButton } from "@/components/Button";
import type { DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { HEADER, HEADER_BUTTON, HeaderButton, MenuTwoLines, PressableScale, TopFade } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { SidebarRight } from "@/components/icons";
import { LeftSidebar } from "@/components/LeftSidebar";
import { NewWorkerPage } from "@/components/NewWorkerPage";
import { PrSheet, sortPrs, type PrItem } from "@/components/PrSheet";
import { RightPanel } from "@/components/RightPanel";
import { SearchOverlay } from "@/components/SearchOverlay";
import type { ActivePanel, SessionThreadHandle } from "@/components/SessionThread";
import { ThreadPage } from "@/components/ThreadPage";
import { useCurrentDork } from "@/lib/lastDork";
import { askForPush, onPendingDork, takePendingDork, useViewingDork } from "@/lib/push";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import type { AppPageId } from "@/lib/search";
import { type as size, useColors, useIsDark } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

/** New dork's first message, as on desktop (NewDorkDialog): it says hello and asks what it is for. */
const FIRST_MESSAGE = "Introduce yourself in one short line, then ask me what you should look after.";

type DrawerState = "closed" | "left" | "right";

/** Critically-damped spring matching handlemotion/eevee's page/drawer settle. */
const SETTLE = { duration: 380, dampingRatio: 1, reduceMotion: ReduceMotion.System } as const;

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

/** Whether a session sends push notifications when a turn finishes (top-level dork or standalone worker). */
const pushesOnTurn = (d: Dork) => isDork(d) || (d.mode === "code" && !d.parentId);

/** Asks for push permission once a dork or standalone worker finishes a reply while the app is active. */
function usePushOnReply(live: readonly Dork[], token: string) {
  const states = useRef(new Map<string, string>());
  const asked = useRef(false);
  useEffect(() => {
    let replied = false;
    for (const d of live) {
      if (pushesOnTurn(d) && states.current.get(d.id) === "working" && d.state === "idle") replied = true;
      states.current.set(d.id, d.state);
    }
    if (!replied || asked.current || AppState.currentState !== "active") return;
    asked.current = true;
    setTimeout(() => void askForPush(token), 1200);
  }, [live, token]);
}

/**
 * UI-thread swipe shell:
 * - Swipe right (`translateX > 0`): peeks LeftSidebar (`drawerWidth`) with rounded corners on the main island.
 * - Swipe left (`translateX < 0`): slides RightPanel in as a full-screen page (`screenWidth`, same `c.island` fill).
 */
function useDrawerShell(screenWidth: number, drawerWidth: number, hasRight: boolean, dark: boolean) {
  const [drawer, setDrawer] = useState<DrawerState>("closed");
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);

  const commitDrawer = useCallback((next: DrawerState, withHaptic: boolean) => {
    setDrawer((prev) => {
      if (prev !== next && withHaptic) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      return next;
    });
    if (next !== "closed") {
      Keyboard.dismiss();
      void KeyboardController.dismiss();
    }
  }, []);

  const snapTo = useCallback(
    (next: DrawerState, velocity = 0) => {
      const target = next === "left" ? drawerWidth : next === "right" ? -screenWidth : 0;
      translateX.set(withSpring(target, { ...SETTLE, velocity }));
      commitDrawer(next, true);
    },
    [drawerWidth, screenWidth, translateX, commitDrawer],
  );

  const openLeft = useCallback(() => snapTo("left"), [snapTo]);
  const openRight = useCallback(() => {
    if (hasRight) snapTo("right");
  }, [hasRight, snapTo]);
  const closeDrawer = useCallback(() => snapTo("closed"), [snapTo]);

  // Only resync translateX if the screen width itself changes (never cancel an active spring on `drawer` change!).
  const prevWidth = useRef(screenWidth);
  useEffect(() => {
    if (prevWidth.current === screenWidth) return;
    prevWidth.current = screenWidth;
    if (drawer === "left") translateX.set(drawerWidth);
    else if (drawer === "right") translateX.set(-screenWidth);
  }, [screenWidth, drawerWidth, drawer, translateX]);

  const makePan = useCallback(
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
          const minX = hasRight ? -screenWidth : 0;
          const next = startX.get() + e.translationX;
          translateX.set(Math.max(minX, Math.min(drawerWidth, next)));
        })
        .onEnd((e) => {
          "worklet";
          const pos = translateX.get();
          const vx = e.velocityX;
          const projected = pos + vx * 0.18;
          let target: DrawerState = "closed";
          if (pos > 0 && projected > drawerWidth * 0.45) target = "left";
          else if (pos < 0 && hasRight && projected < -screenWidth * 0.45) target = "right";
          const dest = target === "left" ? drawerWidth : target === "right" ? -screenWidth : 0;
          translateX.set(withSpring(dest, { ...SETTLE, velocity: vx }));
          scheduleOnRN(commitDrawer, target, true);
        }),
    [drawerWidth, screenWidth, hasRight, startX, translateX, commitDrawer],
  );

  // RNGH v3 requires distinct gesture instances per GestureDetector so every layer responds to swipes (including swiping left from full-page nav).
  const leftPan = useMemo(makePan, [makePan]);
  const centerPan = useMemo(makePan, [makePan]);
  const headerPan = useMemo(makePan, [makePan]);
  const rightPan = useMemo(makePan, [makePan]);

  const islandStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: translateX.get() }],
  }));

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
      transform: [{ translateX: screenWidth + Math.min(0, tx) }],
    };
  });

  const scrimStyle = useAnimatedStyle(() => {
    const tx = translateX.get();
    const progress = tx > 0 ? Math.min(1, tx / Math.max(1, drawerWidth)) : 0;
    return { opacity: progress * (dark ? 0.36 : 0.1) };
  });

  return { drawer, leftPan, centerPan, headerPan, rightPan, openLeft, openRight, closeDrawer, islandStyle, leftLayerStyle, rightLayerStyle, scrimStyle };
}

/**
 * The unified desktop-on-phone workspace shell:
 * - Center: full phone-height White Island with button-only floating header over TopFade (2-line menu + Right Panel).
 * - Swipe right: peeks LeftSidebar on `c.shell` with rounded corners on the sliding island.
 * - Swipe left: slides RightPanel in as a full-screen page (`c.island`) hosting PRs, Progress, Artifacts, Files, etc.
 */
export default function Home() {
  const c = useColors();
  const dark = useIsDark();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const drawerWidth = screenWidth;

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
  const { drawer, leftPan, centerPan, headerPan, rightPan, openLeft, openRight, closeDrawer, islandStyle, leftLayerStyle, rightLayerStyle } = useDrawerShell(screenWidth, drawerWidth, hasRight, dark);

  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => {
    Keyboard.dismiss();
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

  const startNewWorker = useCallback((repo?: string) => {
    setCreatingWorker({ repo });
  }, []);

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

  // Track the active panel reported by the chat without force-opening the Right Panel.
  const handleChatPanelRequest = useCallback((panel: ActivePanel) => {
    if (!panel.key) return;
    setActivePanel(panel);
  }, []);

  const allPrs = useMemo<PrItem[]>(() => {
    if (!current || isDork(current)) return [];
    const list: PrItem[] = current.prs?.length
      ? current.prs
      : current.prUrl
        ? [{ url: current.prUrl, number: Number(/\/pull\/(\d+)/.exec(current.prUrl)?.[1]) || undefined, state: current.prState }]
        : [];
    return sortPrs(list);
  }, [current]);

  const [prSheetOpen, setPrSheetOpen] = useState(false);

  const openPrSheet = useCallback(() => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    setPrSheetOpen(true);
  }, []);

  const pickPrFromSheet = useCallback(
    (pr: PrItem) => {
      setPrSheetOpen(false);
      setActivePanel({ key: `pr:${pr.url ?? 0}`, title: pr.number ? `#${pr.number}` : "PR" });
      openRight();
    },
    [openRight],
  );

  const viewingId = drawer === "closed" && !searching && !creatingWorker && current && pushesOnTurn(current) ? current.id : undefined;
  useViewingDork(viewingId, actions.viewing);
  const activeChat = creatingWorker ? undefined : current;
  const leftOpen = drawer === "left";
  const rightOpen = drawer === "right";

  return (
    <View style={[s.shell, { backgroundColor: c.shell }]}>
      <GestureDetector gesture={leftPan}>
        <DrawerLayer open={leftOpen} style={[s.drawer, s.leftDrawer, { width: drawerWidth }, leftLayerStyle]}>
          <LeftSidebar activeId={activeChat?.id} creatingWorker={!!creatingWorker} onSelect={selectChat} onNewWorker={startNewWorker} onNewDork={newDork} onSearch={openSearch} onClose={closeDrawer} />
        </DrawerLayer>
      </GestureDetector>

      <Animated.View style={[s.island, { backgroundColor: c.island }, islandStyle]}>
        <View style={s.islandBody}>
          <IslandContent
            topInset={insets.top + HEADER}
            dorksLoaded={dorks !== undefined}
            current={current}
            pan={centerPan}
            threadRef={threadRef}
            onStartNewWorker={startNewWorker}
            onNewDork={newDork}
            onSelectSession={selectChat}
            onPanelChange={handleChatPanelRequest}
          />
        </View>

        <TopFade height={insets.top + HEADER + 28} />
        <GestureDetector gesture={headerPan}>
          <View pointerEvents="box-none" style={[s.floatingHeader, { top: insets.top }]}>
            <View pointerEvents="box-none" style={s.header}>
              <HeaderButton label="Open sidebar" onPress={openLeft}>
                <MenuTwoLines size={20} color={c.text} />
              </HeaderButton>
              {activeChat && <RightHeaderControl prs={allPrs} onOpenPrs={openPrSheet} onOpenPanel={openRight} />}
            </View>
          </View>
        </GestureDetector>
      </Animated.View>

      <GestureDetector gesture={rightPan}>
        <DrawerLayer open={rightOpen} style={[StyleSheet.absoluteFill, rightLayerStyle]}>
          <RightPanel chat={activeChat} open={rightOpen} activePanel={activePanel} onSelectPanel={setActivePanel} onSelectSession={selectChat} onArchive={archiveChat} onClose={closeDrawer} />
        </DrawerLayer>
      </GestureDetector>

      {creatingWorker && (
        <NewWorkerPage
          key={creatingWorker.repo ?? "__new__"}
          initialRepo={creatingWorker.repo}
          overlay
          onClose={() => setCreatingWorker(null)}
          onCreated={(id) => {
            setCreatingWorker(null);
            setWanted(id);
            if (drawer !== "closed") closeDrawer();
          }}
        />
      )}
      {searching && <SearchOverlay onClose={() => setSearching(false)} onOpen={openFound} onOpenPage={openPage} />}
      <PrSheet visible={prSheetOpen} chatId={activeChat?.id} prs={allPrs} onPick={pickPrFromSheet} onClose={() => setPrSheetOpen(false)} />
    </View>
  );
}

function RightHeaderControl({ prs, onOpenPrs, onOpenPanel }: { prs: PrItem[]; onOpenPrs: () => void; onOpenPanel: () => void }) {
  const c = useColors();
  if (!prs.length) {
    return (
      <HeaderButton label="Open details panel" onPress={onOpenPanel}>
        <Icon icon={SidebarRight} size={19} color={c.text} />
      </HeaderButton>
    );
  }
  const lead = prs[0]!;
  const label = lead.number ? `#${lead.number}` : "PR";
  const extra = prs.length > 1 ? ` +${prs.length - 1}` : "";
  const inner = (
    <>
      <PressableScale accessibilityLabel={`Pull requests ${label}${extra}`} hitSlop={6} onPress={onOpenPrs} style={s.prPillBtn}>
        <PrIcon state={lead.state} size={15} />
        <Text numberOfLines={1} style={[s.prPillText, { color: c.text }]}>
          {label}
          {extra}
        </Text>
      </PressableScale>
      <View style={[s.rightPillRule, { backgroundColor: c.hairline }]} />
      <PressableScale accessibilityLabel="Open details panel" hitSlop={6} onPress={onOpenPanel} style={s.rightPillIcon}>
        <Icon icon={SidebarRight} size={19} color={c.text} />
      </PressableScale>
    </>
  );
  if (LIQUID) {
    return (
      <GlassSurface interactive style={s.rightPill}>
        {inner}
      </GlassSurface>
    );
  }
  return <View style={[s.rightPill, { backgroundColor: c.headerButtonBg }]}>{inner}</View>;
}

function DrawerLayer({ open, style, children }: { open: boolean; style: object; children: React.ReactNode }) {
  return (
    <Animated.View pointerEvents={open ? "auto" : "none"} accessibilityElementsHidden={!open} importantForAccessibility={open ? "auto" : "no-hide-descendants"} style={style}>
      {children}
    </Animated.View>
  );
}

function IslandContent({
  topInset,
  dorksLoaded,
  current,
  pan,
  threadRef,
  onStartNewWorker,
  onNewDork,
  onSelectSession,
  onPanelChange,
}: {
  topInset: number;
  dorksLoaded: boolean;
  current?: Dork;
  pan: DrawerPanGesture;
  threadRef: React.RefObject<SessionThreadHandle | null>;
  onStartNewWorker: (repo?: string) => void;
  onNewDork: () => void;
  onSelectSession: (id: string) => void;
  onPanelChange: (panel: ActivePanel) => void;
}) {
  const c = useColors();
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
      topInset={topInset}
      gesture={pan}
      background={c.island}
      accent={isDork(current) ? sentBubble(faceSeedOf(current)) : undefined}
      threadRef={threadRef}
      onSelectSession={onSelectSession}
      onPanelChange={onPanelChange}
    />
  );
}

const s = StyleSheet.create({
  shell: { flex: 1 },
  drawer: { position: "absolute", top: 0, bottom: 0 },
  leftDrawer: { left: 0 },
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
  floatingHeader: { position: "absolute", left: 0, right: 0 },
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
  },
  rightPill: {
    height: HEADER_BUTTON,
    borderRadius: HEADER_BUTTON / 2,
    flexDirection: "row",
    alignItems: "center",
  },
  prPillBtn: {
    height: HEADER_BUTTON,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 14,
    paddingRight: 11,
  },
  prPillText: { fontSize: 14, fontWeight: "600", fontVariant: ["tabular-nums"] },
  rightPillRule: { width: StyleSheet.hairlineWidth, height: 18 },
  rightPillIcon: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  emptyText: { fontSize: size.ui, lineHeight: 21 },
  emptyActions: { flexDirection: "row", gap: 10 },
});
