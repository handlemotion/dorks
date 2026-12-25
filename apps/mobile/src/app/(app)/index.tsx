import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Keyboard, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { Button as ActionButton } from "@/components/Button";
import { BOTTOM_TABS_HEIGHT, ChatBottomTabs, type ChatTabItem } from "@/components/ChatBottomTabs";
import type { DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { HEADER, HEADER_BUTTON, HeaderButton, MenuTwoLines, PressableScale, TopFade } from "@/components/HeaderChrome";
import { PrIcon } from "@/components/Icon";
import { InlinePanel } from "@/components/InlinePanel";
import { LeftSidebar } from "@/components/LeftSidebar";
import { NewWorkerPage } from "@/components/NewWorkerPage";
import { openPrsOf, PrSheet, sortPrs, type PrItem } from "@/components/PrSheet";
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

type DrawerState = "closed" | "left";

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
 * - On Chat tab (`tabIndex === 0`): swiping right slides LeftSidebar open; swiping left continuously slides the inline tab pager.
 * - On inline tabs (`tabIndex > 0`): swiping left/right continuously slides between adjacent tabs on the UI thread.
 * - Top-left menu button always opens LeftSidebar immediately from any tab.
 */
function useDrawerShell(drawerWidth: number, tabIndex: number, tabCount: number, onSelectTabIndex: (next: number) => void) {
  const [drawer, setDrawer] = useState<DrawerState>("closed");
  const translateX = useSharedValue(0);
  const startX = useSharedValue(0);
  const pageX = useSharedValue(0);
  const startPageX = useSharedValue(0);
  const dragMode = useSharedValue<0 | 1 | 2>(0); // 0 = undecided, 1 = sidebar, 2 = tab pager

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
      const target = next === "left" ? drawerWidth : 0;
      translateX.set(withSpring(target, { ...SETTLE, velocity }));
      commitDrawer(next, true);
    },
    [drawerWidth, translateX, commitDrawer],
  );

  const openLeft = useCallback(() => snapTo("left"), [snapTo]);
  const closeDrawer = useCallback(() => snapTo("closed"), [snapTo]);

  // Keep pageX synced whenever tabIndex or drawerWidth changes (e.g. tab tap/scrub or chat switch).
  const prevWidth = useRef(drawerWidth);
  useEffect(() => {
    const target = tabIndex * drawerWidth;
    if (prevWidth.current !== drawerWidth) {
      prevWidth.current = drawerWidth;
      if (drawer === "left") translateX.set(drawerWidth);
      pageX.set(target);
      return;
    }
    pageX.set(withSpring(target, SETTLE));
  }, [drawerWidth, drawer, tabIndex, translateX, pageX]);

  const maxPageX = Math.max(0, (tabCount - 1) * drawerWidth);

  const makePan = useCallback(
    () =>
      Gesture.Pan()
        .activeOffsetX([-12, 12])
        .failOffsetY([-14, 14])
        .onBegin(() => {
          "worklet";
          startX.set(translateX.get());
          startPageX.set(pageX.get());
          dragMode.set(translateX.get() > 0 ? 1 : 0);
        })
        .onUpdate((e) => {
          "worklet";
          let mode = dragMode.get();
          if (mode === 0) {
            mode = tabIndex === 0 && e.translationX > 0 ? 1 : 2;
            dragMode.set(mode);
          }
          if (mode === 1) {
            const next = startX.get() + e.translationX;
            translateX.set(Math.max(0, Math.min(drawerWidth, next)));
          } else if (maxPageX > 0) {
            const raw = startPageX.get() - e.translationX;
            const clamped = raw < 0 ? raw * 0.25 : raw > maxPageX ? maxPageX + (raw - maxPageX) * 0.25 : raw;
            pageX.set(clamped);
          }
        })
        .onEnd((e) => {
          "worklet";
          const mode = dragMode.get();
          const vx = e.velocityX;
          if (mode === 1 || translateX.get() > 0) {
            const projected = translateX.get() + vx * 0.18;
            const target: DrawerState = projected > drawerWidth * 0.45 ? "left" : "closed";
            translateX.set(withSpring(target === "left" ? drawerWidth : 0, { ...SETTLE, velocity: vx }));
            scheduleOnRN(commitDrawer, target, true);
            return;
          }
          if (maxPageX <= 0) return;
          const projected = pageX.get() - vx * 0.16;
          const nextIdx = Math.max(0, Math.min(tabCount - 1, Math.round(projected / drawerWidth)));
          pageX.set(withSpring(nextIdx * drawerWidth, { ...SETTLE, velocity: -vx }));
          if (nextIdx !== tabIndex) scheduleOnRN(onSelectTabIndex, nextIdx);
        }),
    [drawerWidth, maxPageX, tabIndex, tabCount, onSelectTabIndex, startX, startPageX, dragMode, translateX, pageX, commitDrawer],
  );

  const leftPan = useMemo(makePan, [makePan]);
  const centerPan = useMemo(makePan, [makePan]);
  const panelPan = useMemo(makePan, [makePan]);
  const headerPan = useMemo(makePan, [makePan]);

  const islandStyle = useAnimatedStyle(() => {
    const tx = translateX.get();
    const radius = interpolate(tx, [0, 24], [0, 38], Extrapolation.CLAMP);
    const borderWidth = interpolate(tx, [0, 8], [0, 1], Extrapolation.CLAMP);
    return {
      borderTopLeftRadius: radius,
      borderBottomLeftRadius: radius,
      borderWidth,
      transform: [{ translateX: tx }],
    };
  });

  const leftLayerStyle = useAnimatedStyle(() => {
    const tx = translateX.get();
    return {
      opacity: interpolate(tx, [0, drawerWidth], [0.55, 1], Extrapolation.CLAMP),
      transform: [{ scale: interpolate(tx, [0, drawerWidth], [0.95, 1], Extrapolation.CLAMP) }],
    };
  });

  const leftBlurStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.get(), [0, drawerWidth * 0.9], [0.6, 0], Extrapolation.CLAMP),
  }));

  return { drawer, pageX, leftPan, centerPan, panelPan, headerPan, openLeft, closeDrawer, islandStyle, leftLayerStyle, leftBlurStyle };
}

function prsOf(chat: Dork | undefined): PrItem[] {
  if (!chat || isDork(chat)) return [];
  const list: PrItem[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, number: Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined, state: chat.prState }] : [];
  return sortPrs(list);
}

function chatTabsFor(chat: Dork | undefined, allPrs: PrItem[], selectedPrKey?: string): ChatTabItem[] {
  if (!chat) return [];
  if (isDork(chat)) {
    return [
      { id: "chat", label: "Chat" },
      { id: "workers", label: "Workers" },
      { id: "details", label: "Details" },
    ];
  }
  const leadPr = allPrs[0];
  const prKey = selectedPrKey ?? (leadPr ? `pr:${leadPr.url ?? 0}` : "progress");
  return [
    { id: "chat", label: "Chat" },
    { id: "prs", label: "Pull requests", panelKey: prKey },
    { id: "artifacts", label: "Artifacts", panelKey: "artifacts" },
    { id: "changes", label: "Changes", panelKey: "changes" },
  ];
}

function useChatTabs(current: Dork | undefined) {
  const [tabIndex, setTabIndex] = useState(0);
  const [selectedPrKey, setSelectedPrKey] = useState<string | undefined>();
  const prevChatId = useRef(current?.id);
  useEffect(() => {
    if (prevChatId.current !== current?.id) {
      prevChatId.current = current?.id;
      setTabIndex(0);
      setSelectedPrKey(undefined);
    }
  }, [current?.id]);

  const allPrs = useMemo(() => prsOf(current), [current]);
  const openPrs = useMemo(() => openPrsOf(allPrs), [allPrs]);
  const chatTabs = useMemo(() => chatTabsFor(current, allPrs, selectedPrKey), [current, allPrs, selectedPrKey]);
  const safeTabIndex = Math.min(tabIndex, Math.max(0, chatTabs.length - 1));
  const activeTab = chatTabs[safeTabIndex];

  const selectTabIndex = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(chatTabs.length - 1, nextIndex));
      setTabIndex((prev) => {
        if (clamped !== prev) {
          void Haptics.selectionAsync();
          Keyboard.dismiss();
          void KeyboardController.dismiss();
        }
        return clamped;
      });
    },
    [chatTabs.length],
  );

  const handleChatPanelRequest = useCallback((panel: ActivePanel) => {
    if (!panel.key) return;
    if (panel.key.startsWith("pr:")) {
      setSelectedPrKey(panel.key);
      setTabIndex(1);
    } else if (panel.key === "artifacts") {
      setTabIndex(2);
    } else if (panel.key === "changes") {
      setTabIndex(3);
    }
  }, []);

  const openPrTab = useCallback((pr: PrItem) => {
    setSelectedPrKey(`pr:${pr.url ?? 0}`);
    setTabIndex(1);
  }, []);

  return { openPrs, chatTabs, safeTabIndex, activeTab, setTabIndex, selectTabIndex, handleChatPanelRequest, openPrTab };
}

/**
 * The unified desktop-on-phone workspace shell:
 * - Center: full phone-height White Island with button-only floating header over TopFade (2-line menu + Right Panel).
 * - Swipe right: peeks LeftSidebar on `c.shell` with rounded corners on the sliding island.
 * - Swipe left: slides RightPanel in as a full-screen page (`c.island`) hosting PRs, Progress, Artifacts, Files, etc.
 */
export default function Home() {
  const c = useColors();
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
  usePushOnReply(live, token);

  const { openPrs, chatTabs, safeTabIndex, activeTab, setTabIndex, selectTabIndex, handleChatPanelRequest, openPrTab } = useChatTabs(current);
  const { drawer, pageX, leftPan, centerPan, panelPan, headerPan, openLeft, closeDrawer, islandStyle, leftLayerStyle, leftBlurStyle } = useDrawerShell(
    drawerWidth,
    safeTabIndex,
    chatTabs.length,
    selectTabIndex,
  );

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
  const [prSheetOpen, setPrSheetOpen] = useState(false);

  const openPrSheet = useCallback(() => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    setPrSheetOpen(true);
  }, []);

  const pickPrFromSheet = useCallback(
    (pr: PrItem) => {
      setPrSheetOpen(false);
      openPrTab(pr);
    },
    [openPrTab],
  );

  const viewingId = drawer === "closed" && !searching && !creatingWorker && current && pushesOnTurn(current) ? current.id : undefined;
  useViewingDork(viewingId, actions.viewing);
  const activeChat = creatingWorker ? undefined : current;
  const leftOpen = drawer === "left";
  const panelRest = Math.max(insets.bottom - 16, 0) + 10;

  const tabsBar =
    chatTabs.length > 1 && activeTab ? (
      <ChatBottomTabs
        tabs={chatTabs}
        activeId={activeTab.id}
        onSelect={(_tab, idx) => {
          Keyboard.dismiss();
          void KeyboardController.dismiss();
          setTabIndex(idx);
        }}
      />
    ) : undefined;

  return (
    <View style={[s.shell, { backgroundColor: c.shell }]}>
      <GestureDetector gesture={leftPan}>
        <DrawerLayer open={leftOpen} style={[s.drawer, s.leftDrawer, { width: drawerWidth }, leftLayerStyle]}>
          <LeftSidebar activeId={activeChat?.id} creatingWorker={!!creatingWorker} onSelect={selectChat} onNewWorker={startNewWorker} onNewDork={newDork} onSearch={openSearch} onClose={closeDrawer} />
          <LeftBlurVeil style={leftBlurStyle} />
        </DrawerLayer>
      </GestureDetector>

      <Animated.View style={[s.island, { backgroundColor: c.island, borderColor: c.border }, islandStyle]}>
        <ChatGradient />
        <TabPager
          screenWidth={screenWidth}
          pageX={pageX}
          chatTabs={chatTabs}
          safeTabIndex={safeTabIndex}
          activeChat={activeChat}
          panelPan={panelPan}
          topInset={insets.top + HEADER}
          panelRest={panelRest}
          tabsBar={tabsBar}
          onSelectSession={selectChat}
          onArchive={archiveChat}
          chatSlot={
            <IslandContent
              topInset={insets.top + HEADER}
              dorksLoaded={dorks !== undefined}
              current={current}
              pan={centerPan}
              bottomTabs={tabsBar}
              floatingLeft={openPrs.length > 0 ? <OpenPrPill prs={openPrs} onPress={openPrSheet} /> : undefined}
              threadRef={threadRef}
              onStartNewWorker={startNewWorker}
              onNewDork={newDork}
              onSelectSession={selectChat}
              onPanelChange={handleChatPanelRequest}
            />
          }
        />

        <TopFade height={insets.top + HEADER + 28} />
        <IslandHeader top={insets.top} pan={headerPan} activeChat={activeChat} onOpenLeft={openLeft} />
      </Animated.View>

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
      <PrSheet visible={prSheetOpen} chatId={activeChat?.id} prs={openPrs} onPick={pickPrFromSheet} onClose={() => setPrSheetOpen(false)} />
    </View>
  );
}

function IslandHeader({ top, pan, activeChat, onOpenLeft }: { top: number; pan: DrawerPanGesture; activeChat?: Dork; onOpenLeft: () => void }) {
  const c = useColors();
  return (
    <GestureDetector gesture={pan}>
      <View pointerEvents="box-none" style={[s.floatingHeader, { top }]}>
        <View pointerEvents="box-none" style={s.header}>
          <HeaderButton label="Open sidebar" onPress={onOpenLeft}>
            <MenuTwoLines size={20} color={c.text} />
          </HeaderButton>
          {activeChat && (
            <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
              {activeChat.title || (isDork(activeChat) ? "Dork" : "Worker")}
            </Text>
          )}
          <View style={s.headerSpacer} />
        </View>
      </View>
    </GestureDetector>
  );
}

function ChatGradient() {
  const dark = useIsDark();
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100">
        <Defs>
          <LinearGradient id="chat-bg-grad" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={dark ? "#0a0a0a" : "#f1f2f1"} />
            <Stop offset={dark ? "0.56" : "0.52"} stopColor={dark ? "#0a0a0a" : "#f1f2f1"} />
            <Stop offset={dark ? "0.84" : "0.78"} stopColor={dark ? "#0b1c12" : "#e0f4e6"} />
            <Stop offset="1" stopColor={dark ? "#0d2918" : "#c2eccf"} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={100} height={100} fill="url(#chat-bg-grad)" />
      </Svg>
    </View>
  );
}

function TabPager({
  screenWidth,
  pageX,
  chatTabs,
  safeTabIndex,
  activeChat,
  panelPan,
  topInset,
  panelRest,
  tabsBar,
  chatSlot,
  onSelectSession,
  onArchive,
}: {
  screenWidth: number;
  pageX: SharedValue<number>;
  chatTabs: ChatTabItem[];
  safeTabIndex: number;
  activeChat?: Dork;
  panelPan: DrawerPanGesture;
  topInset: number;
  panelRest: number;
  tabsBar?: React.ReactNode;
  chatSlot: React.ReactNode;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
}) {
  const c = useColors();
  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -pageX.get() }],
  }));
  const panelDockStyle = useAnimatedStyle(() => ({
    opacity: interpolate(pageX.get(), [0, screenWidth * 0.35], [0, 1], Extrapolation.CLAMP),
  }));
  return (
    <View style={s.islandBody}>
      <Animated.View style={[s.pagerTrack, { width: Math.max(1, chatTabs.length) * screenWidth }, trackStyle]}>
        <View style={[s.pagerPage, { width: screenWidth }]}>{chatSlot}</View>
        {activeChat && chatTabs.length > 1 && (
          <GestureDetector gesture={panelPan}>
            <View style={s.pagerTrack}>
              {chatTabs.slice(1).map((tab, i) => {
                const idx = i + 1;
                const active = safeTabIndex === idx;
                return (
                  <View key={tab.id} style={[s.pagerPage, { width: screenWidth, backgroundColor: c.island }]}>
                    <InlinePanel
                      chat={activeChat}
                      active={active}
                      panelKey={tab.panelKey}
                      dorkTab={tab.id === "details" ? "details" : "workers"}
                      topInset={topInset}
                      bottomInset={BOTTOM_TABS_HEIGHT + panelRest + 8}
                      onSelectSession={onSelectSession}
                      onArchive={onArchive}
                    />
                  </View>
                );
              })}
            </View>
          </GestureDetector>
        )}
      </Animated.View>
      {tabsBar && (
        <Animated.View pointerEvents={safeTabIndex > 0 ? "auto" : "none"} style={[s.panelTabsDock, { backgroundColor: c.island, paddingBottom: panelRest }, panelDockStyle]}>
          {tabsBar}
        </Animated.View>
      )}
    </View>
  );
}

/** Single floating bordered Liquid Glass pill above the composer on the left for open PRs. */
function OpenPrPill({ prs, onPress }: { prs: PrItem[]; onPress: () => void }) {
  const c = useColors();
  const lead = prs[0]!;
  const label = prs.length === 1 ? (lead.number ? `#${lead.number}` : "1 open PR") : `${prs.length} open PRs`;
  const inner = (
    <View style={s.openPrInner}>
      <PrIcon state={lead.state} size={15} />
      <Text numberOfLines={1} style={[s.openPrText, { color: c.text }]}>
        {label}
      </Text>
    </View>
  );
  return (
    <PressableScale accessibilityLabel={`Open pull requests: ${label}`} onPress={onPress}>
      {LIQUID ? (
        <GlassSurface interactive style={[s.openPrPill, { borderColor: c.border }]}>
          {inner}
        </GlassSurface>
      ) : (
        <View style={[s.openPrPill, { backgroundColor: c.composerSurface, borderColor: c.border }]}>{inner}</View>
      )}
    </PressableScale>
  );
}

function LeftBlurVeil({ style }: { style: object }) {
  const dark = useIsDark();
  return (
    <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      <BlurView tint={dark ? "dark" : "light"} intensity={16} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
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
  bottomTabs,
  floatingLeft,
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
  bottomTabs?: React.ReactNode;
  floatingLeft?: React.ReactNode;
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
      bottomTabs={bottomTabs}
      floatingLeft={floatingLeft}
      background="transparent"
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
  islandBody: { flex: 1, minHeight: 0, overflow: "hidden" },
  pagerTrack: { flex: 1, flexDirection: "row" },
  pagerPage: { height: "100%" },
  panelTabsDock: { position: "absolute", left: 0, right: 0, bottom: 0, paddingTop: 6 },
  scrim: { backgroundColor: "#000000" },
  floatingHeader: { position: "absolute", left: 0, right: 0 },
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    gap: 10,
  },
  headerTitle: { flex: 1, fontSize: 16.5, lineHeight: 21, fontWeight: "500", textAlign: "center", letterSpacing: -0.2 },
  headerSpacer: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  openPrPill: {
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    overflow: "hidden",
    justifyContent: "center",
  },
  openPrInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 13,
  },
  openPrText: { fontSize: 13.5, fontWeight: "500", fontVariant: ["tabular-nums"] },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  emptyText: { fontSize: size.ui, lineHeight: 21 },
  emptyActions: { flexDirection: "row", gap: 10 },
});
