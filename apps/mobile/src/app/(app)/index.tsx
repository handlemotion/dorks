import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Keyboard, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { cancelAnimation, Easing, Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSpring, withTiming, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { Button as ActionButton } from "@/components/Button";
import { ChatBottomTabs, type ChatTabItem } from "@/components/ChatBottomTabs";
import { ChatGradient } from "@/components/ChatGradient";
import { ChatPage, type ChatInsets, type DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { HEADER, HEADER_BUTTON, HeaderButton, MenuTwoLines, PressableScale, TopFade } from "@/components/HeaderChrome";
import { PrIcon } from "@/components/Icon";
import { InlinePanel } from "@/components/InlinePanel";
import { LeftSidebar } from "@/components/LeftSidebar";
import { NewWorkerPage } from "@/components/NewWorkerPage";
import { openPrsOf, PrSheet, sortPrs, type PrItem } from "@/components/PrSheet";
import { PrsTabPage } from "@/components/PrsTabPage";
import { SearchOverlay } from "@/components/SearchOverlay";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { dorkFaceState, headerStatusOf } from "@/lib/dorkState";
import { useCurrentDork } from "@/lib/lastDork";
import { useMessageMenu } from "@/lib/messageMenu";
import { recordPendingMessage } from "@/lib/pendingMessages";
import { closePhotoSheet } from "@/lib/photos";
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
      closePhotoSheet();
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
    const radius = interpolate(tx, [0, 20], [0, 48], Extrapolation.CLAMP);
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
      transform: [{ scale: interpolate(tx, [0, drawerWidth], [0.95, 1], Extrapolation.CLAMP) }],
    };
  });

  const leftScrimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(translateX.get(), [0, drawerWidth], [0.18, 0], Extrapolation.CLAMP),
  }));

  return { drawer, pageX, leftPan, centerPan, panelPan, headerPan, openLeft, closeDrawer, islandStyle, leftLayerStyle, leftScrimStyle };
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
          closePhotoSheet();
        }
        return clamped;
      });
    },
    [chatTabs.length],
  );

  const openPrTab = useCallback((pr: PrItem) => {
    setSelectedPrKey(`pr:${pr.url ?? 0}`);
    setTabIndex(1);
  }, []);

  const clearSelectedPrKey = useCallback(() => setSelectedPrKey(undefined), []);

  return { allPrs, openPrs, selectedPrKey, clearSelectedPrKey, chatTabs, safeTabIndex, activeTab, setTabIndex, selectTabIndex, openPrTab };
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

  const { allPrs, openPrs, selectedPrKey, clearSelectedPrKey, chatTabs, safeTabIndex, activeTab, setTabIndex, selectTabIndex, openPrTab } = useChatTabs(current);
  const { drawer, pageX, leftPan, centerPan, panelPan, headerPan, openLeft, closeDrawer, islandStyle, leftLayerStyle, leftScrimStyle } = useDrawerShell(
    drawerWidth,
    safeTabIndex,
    chatTabs.length,
    selectTabIndex,
  );

  const [searching, setSearching] = useState(false);
  const openSearch = useCallback(() => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    closePhotoSheet();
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
          ({ id }) => {
            recordPendingMessage(user.id, id, FIRST_MESSAGE);
            setWanted(id);
          },
          (error: unknown) => Alert.alert("Could not start the dork", error instanceof Error ? error.message : String(error)),
        );
      }),
    [actions, user.id],
  );

  const archiveChat = useCallback(
    (dork: Dork) => {
      if (dork.id === current?.id) {
        const remaining = live.filter((d) => d.id !== dork.id);
        const fallback = primary && primary.id !== dork.id ? primary.id : remaining[0]?.id;
        setCurrentId(fallback);
      }
      void actions.archiveDork(dork.id, true).catch((error: unknown) => {
        Alert.alert("Could not mark done", error instanceof Error ? error.message : String(error));
      });
    },
    [current?.id, live, primary, setCurrentId, actions],
  );

  const renameChat = useCallback(
    (dork: Dork, title: string) => {
      void actions.renameDork(dork.id, title).catch((error: unknown) => {
        Alert.alert("Could not rename chat", error instanceof Error ? error.message : String(error));
      });
    },
    [actions],
  );

  const deleteChat = useCallback(
    (dork: Dork) => {
      if (dork.id === current?.id) {
        const remaining = live.filter((d) => d.id !== dork.id);
        const fallback = primary && primary.id !== dork.id ? primary.id : remaining[0]?.id;
        setCurrentId(fallback);
      }
      void actions.deleteDork(dork.id).catch((error: unknown) => {
        Alert.alert("Could not delete chat", error instanceof Error ? error.message : String(error));
      });
    },
    [current?.id, live, primary, setCurrentId, actions],
  );

  const threadRef = useRef<SessionThreadHandle>(null);
  const [prSheetOpen, setPrSheetOpen] = useState(false);

  const openPrSheet = useCallback(() => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    closePhotoSheet();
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
  const menu = useMessageMenu();

  const tabsBar =
    chatTabs.length > 1 && activeTab ? (
      <ChatBottomTabs
        tabs={chatTabs}
        activeId={activeTab.id}
        onSelect={(_tab, idx) => {
          Keyboard.dismiss();
          void KeyboardController.dismiss();
          closePhotoSheet();
          setTabIndex(idx);
        }}
      />
    ) : undefined;

  return (
    <View style={[s.shell, { backgroundColor: c.shell }]}>
      <GestureDetector gesture={leftPan}>
        <DrawerLayer open={leftOpen} style={[s.drawer, s.leftDrawer, { width: drawerWidth }, leftLayerStyle]}>
          <LeftSidebar
            activeId={activeChat?.id}
            creatingWorker={!!creatingWorker}
            onSelect={selectChat}
            onNewWorker={startNewWorker}
            onNewDork={newDork}
            onArchive={archiveChat}
            onRename={renameChat}
            onDelete={deleteChat}
            onSearch={openSearch}
            onClose={closeDrawer}
          />
        </DrawerLayer>
      </GestureDetector>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, s.scrim, leftScrimStyle]} />

      <Animated.View style={[s.island, { backgroundColor: c.island, borderColor: c.hairline }, islandStyle]}>
        <ChatGradient />
        {creatingWorker ? (
          <NewWorkerPage
            key={creatingWorker.repo ?? "__new__"}
            initialRepo={creatingWorker.repo}
            gesture={centerPan}
            onCreated={(id) => {
              setCreatingWorker(null);
              setWanted(id);
            }}
          />
        ) : (
          <ActiveWorkspace
            screenWidth={screenWidth}
            topInset={insets.top + HEADER}
            pageX={pageX}
            dorksLoaded={dorks !== undefined}
            current={current}
            allPrs={allPrs}
            openPrs={openPrs}
            selectedPrKey={selectedPrKey}
            onClearSelectedPrKey={clearSelectedPrKey}
            chatTabs={chatTabs}
            safeTabIndex={safeTabIndex}
            centerPan={centerPan}
            panelPan={panelPan}
            tabsBar={tabsBar}
            threadRef={threadRef}
            onOpenPrSheet={openPrSheet}
            onStartNewWorker={startNewWorker}
            onNewDork={newDork}
            onSelectSession={selectChat}
            onArchive={archiveChat}
          />
        )}

        {!menu && <TopFade height={insets.top + HEADER + 28} blur={safeTabIndex > 0 || !!creatingWorker} />}
        <IslandHeader top={insets.top} pan={headerPan} activeChat={activeChat} creatingWorker={!!creatingWorker} hidden={menu} onOpenLeft={openLeft} />
      </Animated.View>

      {searching && <SearchOverlay onClose={() => setSearching(false)} onOpen={openFound} onOpenPage={openPage} />}
      <PrSheet visible={prSheetOpen} chatId={activeChat?.id} prs={openPrs} onPick={pickPrFromSheet} onClose={() => setPrSheetOpen(false)} />
    </View>
  );
}

const STATUS_PULSE_EASING = Easing.inOut(Easing.sin);

function HeaderStatus({ chat, label, moving, failed }: { chat: Dork; label: string; moving?: boolean; failed?: boolean }) {
  const c = useColors();
  const reducedMotion = useReducedMotion();
  const [active, setActive] = useState(() => AppState.currentState === "active");
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => setActive(next === "active"));
    return () => sub.remove();
  }, []);

  const pulse = useSharedValue(1);
  useEffect(() => {
    if (!moving || reducedMotion || !active) {
      cancelAnimation(pulse);
      pulse.set(1);
      return;
    }
    pulse.set(withRepeat(withTiming(0.55, { duration: 1300, easing: STATUS_PULSE_EASING }), -1, true));
    return () => {
      cancelAnimation(pulse);
    };
  }, [moving, reducedMotion, active, pulse]);

  const pulseStyle = useAnimatedStyle(() => ({ opacity: pulse.get() }));
  const faceState = dorkFaceState(chat.state, { attention: chat.needsAttention });
  return (
    <View style={s.headerStatus}>
      <DorkFace seed={faceSeedOf(chat)} state={faceState} size={15} fill={isDork(chat) ? "none" : "ball"} label="" />
      <Animated.Text numberOfLines={1} style={[s.headerStatusText, { color: failed ? c.danger : c.muted }, moving && pulseStyle]}>
        {label}
      </Animated.Text>
    </View>
  );
}

function IslandHeader({
  top,
  pan,
  activeChat,
  creatingWorker,
  hidden,
  onOpenLeft,
}: {
  top: number;
  pan: DrawerPanGesture;
  activeChat?: Dork;
  creatingWorker?: boolean;
  hidden?: boolean;
  onOpenLeft: () => void;
}) {
  const c = useColors();
  const title = creatingWorker ? "New worker" : activeChat ? activeChat.title || (isDork(activeChat) ? "Dork" : "Worker") : undefined;
  const status = activeChat && !creatingWorker ? headerStatusOf(activeChat) : undefined;
  return (
    <GestureDetector gesture={pan}>
      <Animated.View
        pointerEvents={hidden ? "none" : "box-none"}
        accessibilityElementsHidden={hidden}
        importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
        style={[s.floatingHeader, s.headerFade, { top, opacity: hidden ? 0 : 1 }]}
      >
        <View pointerEvents="box-none" style={s.header}>
          <HeaderButton label="Open sidebar" onPress={onOpenLeft}>
            <MenuTwoLines size={20} color={c.text} />
          </HeaderButton>
          {title && (
            <View
              pointerEvents="none"
              accessible
              accessibilityRole="header"
              accessibilityLabel={status ? `${title}, ${status.label}` : title}
              style={s.headerCenter}
            >
              <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
                {title}
              </Text>
              {activeChat && status && <HeaderStatus chat={activeChat} label={status.label} moving={status.moving} failed={status.failed} />}
            </View>
          )}
          <View style={s.headerSpacer} />
        </View>
      </Animated.View>
    </GestureDetector>
  );
}

function ActiveWorkspace({
  screenWidth,
  topInset,
  pageX,
  dorksLoaded,
  current,
  allPrs,
  openPrs,
  selectedPrKey,
  onClearSelectedPrKey,
  chatTabs,
  safeTabIndex,
  centerPan,
  panelPan,
  tabsBar,
  threadRef,
  onOpenPrSheet,
  onStartNewWorker,
  onNewDork,
  onSelectSession,
  onArchive,
}: {
  screenWidth: number;
  topInset: number;
  pageX: SharedValue<number>;
  dorksLoaded: boolean;
  current?: Dork;
  allPrs: PrItem[];
  openPrs: PrItem[];
  selectedPrKey?: string;
  onClearSelectedPrKey: () => void;
  chatTabs: ChatTabItem[];
  safeTabIndex: number;
  centerPan: DrawerPanGesture;
  panelPan: DrawerPanGesture;
  tabsBar?: React.ReactNode;
  threadRef: React.RefObject<SessionThreadHandle | null>;
  onOpenPrSheet: () => void;
  onStartNewWorker: (repo?: string) => void;
  onNewDork: () => void;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
}) {
  const c = useColors();
  const focused = useIsFocused();
  const composer = useThreadComposer(current?.id ?? "", threadRef);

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

  const accent = isDork(current) ? sentBubble(faceSeedOf(current)) : undefined;
  return (
    <ChatPage
      background="transparent"
      topInset={topInset}
      composer={<ThreadComposer composer={composer} accent={accent} />}
      bottomTabs={tabsBar}
      bottomFade
      floatingLeft={safeTabIndex === 0 && openPrs.length > 0 ? <OpenPrPill prs={openPrs} onPress={onOpenPrSheet} /> : undefined}
      jump={safeTabIndex === 0 ? composer.jump : undefined}
      onKeyboard={(keyboard) => threadRef.current?.send({ kind: "keyboard", ...keyboard })}
    >
      {(chatInsets) => (
        <TabPager
          screenWidth={screenWidth}
          pageX={pageX}
          chat={current}
          allPrs={allPrs}
          selectedPrKey={selectedPrKey}
          onClearSelectedPrKey={onClearSelectedPrKey}
          chatTabs={chatTabs}
          safeTabIndex={safeTabIndex}
          centerPan={centerPan}
          panelPan={panelPan}
          chatInsets={chatInsets}
          focused={focused}
          threadRef={threadRef}
          composerLink={composer.link}
          onSelectSession={onSelectSession}
          onArchive={onArchive}
        />
      )}
    </ChatPage>
  );
}

function TabPager({
  screenWidth,
  pageX,
  chat,
  allPrs,
  selectedPrKey,
  onClearSelectedPrKey,
  chatTabs,
  safeTabIndex,
  centerPan,
  panelPan,
  chatInsets,
  focused,
  threadRef,
  composerLink,
  onSelectSession,
  onArchive,
}: {
  screenWidth: number;
  pageX: SharedValue<number>;
  chat: Dork;
  allPrs: PrItem[];
  selectedPrKey?: string;
  onClearSelectedPrKey: () => void;
  chatTabs: ChatTabItem[];
  safeTabIndex: number;
  centerPan: DrawerPanGesture;
  panelPan: DrawerPanGesture;
  chatInsets: ChatInsets;
  focused: boolean;
  threadRef: React.RefObject<SessionThreadHandle | null>;
  composerLink: ReturnType<typeof useThreadComposer>["link"];
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
}) {
  const trackStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -pageX.get() }],
  }));
  return (
    <View style={s.islandBody}>
      <Animated.View style={[s.pagerTrack, { width: Math.max(1, chatTabs.length) * screenWidth }, trackStyle]}>
        <GestureDetector gesture={centerPan}>
          <View style={[s.pagerPage, { width: screenWidth }]}>
            <SessionThread ref={threadRef} id={chat.id} composer={composerLink} insets={chatInsets} focused={focused && safeTabIndex === 0} onSelectSession={onSelectSession} />
          </View>
        </GestureDetector>
        {chatTabs.length > 1 && (
          <GestureDetector gesture={panelPan}>
            <View style={s.pagerTrack}>
              {chatTabs.slice(1).map((tab, i) => {
                const idx = i + 1;
                const active = safeTabIndex === idx;
                return (
                  <View key={tab.id} style={[s.pagerPage, { width: screenWidth }]}>
                    {tab.id === "prs" ? (
                      <PrsTabPage
                        chat={chat}
                        prs={allPrs}
                        topInset={chatInsets.top}
                        bottomInset={chatInsets.bottom}
                        externalOpenKey={selectedPrKey}
                        onClearExternalOpen={onClearSelectedPrKey}
                        onSelectSession={onSelectSession}
                      />
                    ) : (
                      <InlinePanel
                        chat={chat}
                        active={active}
                        panelKey={tab.panelKey}
                        dorkTab={tab.id === "details" ? "details" : "workers"}
                        topInset={chatInsets.top}
                        bottomInset={chatInsets.bottom}
                        onSelectSession={onSelectSession}
                        onArchive={onArchive}
                      />
                    )}
                  </View>
                );
              })}
            </View>
          </GestureDetector>
        )}
      </Animated.View>
    </View>
  );
}

/** Single floating solid-white pill above the composer for open PRs. */
function OpenPrPill({ prs, onPress }: { prs: PrItem[]; onPress: () => void }) {
  const c = useColors();
  const dark = useIsDark();
  const lead = prs[0]!;
  const label = prs.length === 1 ? (lead.number ? `#${lead.number}` : "1 open PR") : `${prs.length} open PRs`;
  const fill = dark ? "#1c1c1e" : "#ffffff";
  const borderColor = dark ? "rgba(255,255,255,0.1)" : "rgba(0,0,0,0.07)";
  return (
    <PressableScale accessibilityLabel={`Open pull requests: ${label}`} onPress={onPress}>
      <View style={[s.openPrPill, { backgroundColor: fill, borderColor }]}>
        <View style={s.openPrInner}>
          <PrIcon state={lead.state} size={15} />
          <Text numberOfLines={1} style={[s.openPrText, { color: c.text }]}>
            {label}
          </Text>
        </View>
      </View>
    </PressableScale>
  );
}

function DrawerLayer({ open, style, children }: { open: boolean; style: object; children: React.ReactNode }) {
  return (
    <Animated.View pointerEvents={open ? "auto" : "none"} accessibilityElementsHidden={!open} importantForAccessibility={open ? "auto" : "no-hide-descendants"} style={style}>
      {children}
    </Animated.View>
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
  headerFade: { transitionProperty: "opacity", transitionDuration: 180, transitionTimingFunction: "ease-out" } as object,
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    gap: 10,
  },
  headerCenter: { flex: 1, minWidth: 0, alignItems: "center", justifyContent: "center", gap: 2 },
  headerTitle: { maxWidth: "100%", fontSize: 16, lineHeight: 20, fontWeight: "500", textAlign: "center", letterSpacing: -0.2 },
  headerStatus: { maxWidth: "100%", flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 5 },
  headerStatusText: { flexShrink: 1, fontSize: 12.5, lineHeight: 16, fontWeight: "400" },
  headerSpacer: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  openPrPill: {
    height: 36,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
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
