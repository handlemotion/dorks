import type { Dork } from "@dorks/client";
import { useDorks, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useIsFocused, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, Keyboard, Platform, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { Extrapolation, interpolate, ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, type SharedValue } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { AutomationsPage } from "@/components/automations/AutomationsPage";
import { BuildsPage } from "@/components/builds/BuildsPage";
import { Button as ActionButton } from "@/components/Button";
import { ChatBottomTabs, type ChatTabItem } from "@/components/ChatBottomTabs";
import { ChatGradient } from "@/components/ChatGradient";
import { ChatPage, type ChatInsets, type DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace, sentBubble } from "@/components/DorkFace";
import { HEADER, HEADER_BUTTON, HeaderButton, MenuTwoLines, PressableScale, TopFade } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { Plus, RefreshCw } from "@/components/icons";
import { InlinePanel } from "@/components/InlinePanel";
import { LeftSidebar } from "@/components/LeftSidebar";
import { NewWorkerPage } from "@/components/NewWorkerPage";
import type { MainPage } from "@/components/PagePrimitives";
import { PluginsPage } from "@/components/plugins/PluginsPage";
import { openPrsOf, PrSheet, sortPrs, type PrItem } from "@/components/PrSheet";
import { PrsTabPage } from "@/components/PrsTabPage";
import { SearchOverlay } from "@/components/SearchOverlay";
import { SessionThread, type SessionThreadHandle } from "@/components/SessionThread";
import { ThreadComposer, useThreadComposer } from "@/components/ThreadComposer";
import { UsagePage } from "@/components/UsageScreen";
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
const pushesOnTurn = (d: Dork) => isDork(d) || !d.parentId;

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

function normalizeMainPage(raw: string | undefined): MainPage | null {
  if (raw === "builds") return "builds";
  if (raw === "plugins" || raw === "customize") return "plugins";
  if (raw === "automations") return "automations";
  if (raw === "usage") return "usage";
  return null;
}

const PAGE_TITLES: Record<MainPage, string> = {
  builds: "Builds",
  plugins: "Plugins",
  automations: "Automations",
  usage: "Usage",
};

const PAGE_CREATE_LABELS: Record<MainPage, string> = {
  builds: "New build",
  plugins: "Add plugin or skill",
  automations: "New automation",
  usage: "Refresh usage",
};

function useChatMutations({
  current,
  live,
  primary,
  setCurrentId,
  setWanted,
  userId,
}: {
  current: Dork | undefined;
  live: readonly Dork[];
  primary: Dork | undefined;
  setCurrentId: (id: string | undefined) => void;
  setWanted: (id: string | undefined) => void;
  userId: string;
}) {
  const { actions } = useDorksClient();

  const newDork = useCallback(
    () =>
      askName((title) => {
        const faceSeed = Math.random().toString(36).slice(2, 10);
        actions.createDork({ mode: "nerd", title, message: FIRST_MESSAGE, faceSeed }).then(
          ({ id }) => {
            recordPendingMessage(userId, id, FIRST_MESSAGE);
            setWanted(id);
          },
          (error: unknown) => Alert.alert("Could not start the dork", error instanceof Error ? error.message : String(error)),
        );
      }),
    [actions, userId, setWanted],
  );

  const fallbackAfter = useCallback(
    (dork: Dork) => {
      if (dork.id !== current?.id) return;
      const remaining = live.filter((d) => d.id !== dork.id);
      setCurrentId(primary && primary.id !== dork.id ? primary.id : remaining[0]?.id);
    },
    [current?.id, live, primary, setCurrentId],
  );

  const archiveChat = useCallback(
    (dork: Dork) => {
      fallbackAfter(dork);
      void actions.archiveDork(dork.id, true).catch((error: unknown) => {
        Alert.alert("Could not mark done", error instanceof Error ? error.message : String(error));
      });
    },
    [fallbackAfter, actions],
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
      fallbackAfter(dork);
      void actions.deleteDork(dork.id).catch((error: unknown) => {
        Alert.alert("Could not delete chat", error instanceof Error ? error.message : String(error));
      });
    },
    [fallbackAfter, actions],
  );

  return { newDork, archiveChat, renameChat, deleteChat };
}

function canCreateForPage(page: MainPage | null, plan: string | null | undefined) {
  return page === "builds" || page === "plugins" || page === "usage" || (page === "automations" && plan === "teams");
}

/**
 * The unified desktop-on-phone workspace shell:
 * - Center: full phone-height White Island with button-only floating header over TopFade (2-line menu + title + optional page action).
 * - Hosts chats, New worker, Builds, Plugins, and Automations inside the same center island.
 * - Swipe right: peeks LeftSidebar on `c.shell` with rounded corners on the sliding island.
 * - Swipe left (on a chat): slides between inline chat tabs (PRs, Artifacts, Changes / Workers, Details).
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

  const { dork: asked, page: askedPage } = useLocalSearchParams<{ dork?: string; page?: string }>();
  const { org, token, user } = useWorkspace();
  const [currentId, setCurrentId] = useCurrentDork(user.id, org, live);
  const [wanted, setWanted] = useState<string | undefined>(() => asked ?? takePendingDork(org?.id));
  const [creatingWorker, setCreatingWorker] = useState<{ repo?: string } | null>(null);
  const [activePage, setActivePage] = useState<MainPage | null>(() => normalizeMainPage(askedPage));
  const [createTrigger, setCreateTrigger] = useState(0);

  useEffect(() => {
    if (asked) setWanted(asked);
  }, [asked]);
  useEffect(() => {
    const next = normalizeMainPage(askedPage);
    if (!next) return;
    setCreatingWorker(null);
    setActivePage(next);
    // Clear the route param so switching back to a chat is not undone by a re-render.
    router.setParams({ page: undefined });
  }, [askedPage, router]);
  useEffect(() => onPendingDork(() => setWanted((w) => takePendingDork(org?.id) ?? w)), [org?.id]);
  useEffect(() => {
    if (!wanted || !live.some((d) => d.id === wanted)) return;
    setCreatingWorker(null);
    setActivePage(null);
    setCurrentId(wanted);
    setWanted(undefined);
  }, [wanted, live, setCurrentId]);

  const current = useMemo<Dork | undefined>(() => (currentId ? live.find((d) => d.id === currentId) : undefined) ?? primary ?? live[0], [currentId, live, primary]);
  usePushOnReply(live, token);

  const { allPrs, openPrs, selectedPrKey, clearSelectedPrKey, chatTabs, safeTabIndex, activeTab, setTabIndex, selectTabIndex, openPrTab } = useChatTabs(current);
  const inChatView = !creatingWorker && !activePage;
  const { drawer, pageX, leftPan, centerPan, panelPan, headerPan, openLeft, closeDrawer, islandStyle, leftLayerStyle, leftScrimStyle } = useDrawerShell(
    drawerWidth,
    inChatView ? safeTabIndex : 0,
    inChatView ? chatTabs.length : 1,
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
      setActivePage(null);
      setCurrentId(id);
      if (drawer !== "closed") closeDrawer();
    },
    [setCurrentId, drawer, closeDrawer],
  );

  const selectMainPage = useCallback(
    (page: MainPage) => {
      setCreatingWorker(null);
      setActivePage(page);
      if (drawer !== "closed") closeDrawer();
    },
    [drawer, closeDrawer],
  );

  const startNewWorker = useCallback(
    (repo?: string) => {
      setActivePage(null);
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
      const main = normalizeMainPage(id);
      if (main) {
        selectMainPage(main);
        return;
      }
      router.push(`/${id}`);
    },
    [router, selectMainPage],
  );

  const { newDork, archiveChat, renameChat, deleteChat } = useChatMutations({ current, live, primary, setCurrentId, setWanted, userId: user.id });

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

  const viewingId = drawer === "closed" && !searching && inChatView && current ? current.id : undefined;
  useViewingDork(viewingId, actions.viewing);
  const activeChat = inChatView ? current : undefined;
  const leftOpen = drawer === "left";
  const menu = useMessageMenu();

  const canCreateOnPage = canCreateForPage(activePage, org?.plan);
  const triggerCreate = useCallback(() => {
    void Haptics.selectionAsync();
    setCreateTrigger((n) => n + 1);
  }, []);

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
            activePage={activePage}
            creatingWorker={!!creatingWorker}
            open={leftOpen}
            onSelect={selectChat}
            onSelectPage={selectMainPage}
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
        <IslandBody
          creatingWorker={creatingWorker}
          activePage={activePage}
          createTrigger={createTrigger}
          screenWidth={screenWidth}
          topInset={insets.top + HEADER}
          bottomInset={Math.max(insets.bottom, 16)}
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
          onCreatedWorker={(id) => {
            setCreatingWorker(null);
            setWanted(id);
          }}
          onOpenPrSheet={openPrSheet}
          onStartNewWorker={startNewWorker}
          onNewDork={newDork}
          onSelectSession={selectChat}
          onArchive={archiveChat}
        />

        {!menu && <TopFade height={insets.top + HEADER + 36} blur={safeTabIndex > 0 || !inChatView} />}
        <IslandHeader
          top={insets.top}
          pan={headerPan}
          activeChat={activeChat}
          activePage={activePage}
          creatingWorker={!!creatingWorker}
          hidden={menu}
          onOpenLeft={openLeft}
          onCreate={canCreateOnPage ? triggerCreate : undefined}
        />
      </Animated.View>

      {searching && <SearchOverlay onClose={() => setSearching(false)} onOpen={openFound} onOpenPage={openPage} />}
      <PrSheet visible={prSheetOpen} chatId={activeChat?.id} prs={openPrs} onPick={pickPrFromSheet} onClose={() => setPrSheetOpen(false)} />
    </View>
  );
}

function IslandBody({
  creatingWorker,
  activePage,
  createTrigger,
  screenWidth,
  topInset,
  bottomInset,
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
  onCreatedWorker,
  onOpenPrSheet,
  onStartNewWorker,
  onNewDork,
  onSelectSession,
  onArchive,
}: {
  creatingWorker: { repo?: string } | null;
  activePage: MainPage | null;
  createTrigger: number;
  screenWidth: number;
  topInset: number;
  bottomInset: number;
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
  onCreatedWorker: (id: string) => void;
  onOpenPrSheet: () => void;
  onStartNewWorker: (repo?: string) => void;
  onNewDork: () => void;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
}) {
  if (creatingWorker) {
    return <NewWorkerPage key={creatingWorker.repo ?? "__new__"} initialRepo={creatingWorker.repo} gesture={centerPan} onCreated={onCreatedWorker} />;
  }
  if (activePage === "builds") {
    return <BuildsPage topInset={topInset} bottomInset={bottomInset} gesture={centerPan} createTrigger={createTrigger} onSelectSession={onSelectSession} />;
  }
  if (activePage === "plugins") {
    return <PluginsPage topInset={topInset} bottomInset={bottomInset} gesture={centerPan} createTrigger={createTrigger} />;
  }
  if (activePage === "automations") {
    return <AutomationsPage topInset={topInset} bottomInset={bottomInset} gesture={centerPan} createTrigger={createTrigger} onSelectSession={onSelectSession} />;
  }
  if (activePage === "usage") {
    return <UsagePage topInset={topInset} bottomInset={bottomInset} gesture={centerPan} refreshTrigger={createTrigger} />;
  }
  return (
    <ActiveWorkspace
      screenWidth={screenWidth}
      topInset={topInset}
      pageX={pageX}
      dorksLoaded={dorksLoaded}
      current={current}
      allPrs={allPrs}
      openPrs={openPrs}
      selectedPrKey={selectedPrKey}
      onClearSelectedPrKey={onClearSelectedPrKey}
      chatTabs={chatTabs}
      safeTabIndex={safeTabIndex}
      centerPan={centerPan}
      panelPan={panelPan}
      tabsBar={tabsBar}
      threadRef={threadRef}
      onOpenPrSheet={onOpenPrSheet}
      onStartNewWorker={onStartNewWorker}
      onNewDork={onNewDork}
      onSelectSession={onSelectSession}
      onArchive={onArchive}
    />
  );
}

function IslandHeader({
  top,
  pan,
  activeChat,
  activePage,
  creatingWorker,
  hidden,
  onOpenLeft,
  onCreate,
}: {
  top: number;
  pan: DrawerPanGesture;
  activeChat?: Dork;
  activePage?: MainPage | null;
  creatingWorker?: boolean;
  hidden?: boolean;
  onOpenLeft: () => void;
  onCreate?: () => void;
}) {
  const c = useColors();
  const title = creatingWorker ? "New worker" : activePage ? PAGE_TITLES[activePage] : activeChat ? activeChat.title || (isDork(activeChat) ? "Dork" : "Worker") : undefined;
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
            <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
              {title}
            </Text>
          )}
          {onCreate && activePage ? (
            <HeaderButton label={PAGE_CREATE_LABELS[activePage]} onPress={onCreate}>
              <Icon icon={activePage === "usage" ? RefreshCw : Plus} size={activePage === "usage" ? 18 : 20} color={c.text} />
            </HeaderButton>
          ) : (
            <View style={s.headerSpacer} />
          )}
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
      <GestureDetector gesture={centerPan}>
        <View style={s.empty}>
          <DorkFace state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={56} label="" />
          <Text style={[s.emptyText, { color: c.muted }]}>No dorks yet.</Text>
          <View style={s.emptyActions}>
            <ActionButton size="sm" intent="outline" label="New worker" systemImage="plus" onPress={() => onStartNewWorker()} />
            <ActionButton size="sm" intent="outline" label="New dork" systemImage="plus" onPress={onNewDork} />
          </View>
        </View>
      </GestureDetector>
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
  headerTitle: { flex: 1, fontSize: 16.5, lineHeight: 21, fontWeight: "500", textAlign: "center", letterSpacing: -0.2 },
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
