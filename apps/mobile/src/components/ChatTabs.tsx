import type { Dork } from "@dorks/client";
import { useSubscriptions } from "@dorks/client/react";
import { useRouter } from "expo-router";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PullRequestPage } from "@/components/PullRequestPage";
import { prColor, radius, type as size, useColors } from "@/lib/theme";

type PullRequest = { url: string; number?: number; title?: string; state?: Dork["prState"]; draft?: boolean; sha?: string };
type Tab = { key: string; label: string; icon: SFSymbol; pr?: PullRequest };
type OpenPullRequest = (url: string, sha?: string) => void;

const OpenPullRequestContext = createContext<OpenPullRequest>(() => {});
export const useOpenPullRequest = () => useContext(OpenPullRequestContext);

const THREAD_KEY = "thread";
const EDGE_WIDTH = 48;
const TAB_HEIGHT = 32;
const prKey = (url: string) => `pr:${url}`;
const prNumber = (url: string) => Number(/\/pull\/(\d+)/.exec(url)?.[1]) || undefined;
const prLabel = (pr: PullRequest) => (pr.number ? `#${pr.number}` : "Pull request");

export function SessionTabs({ dorkId, dork, children }: { dorkId: string; dork?: Dork | null; children: ReactNode }) {
  const subscriptions = useSubscriptions(dorkId);
  const prs = new Map<string, PullRequest>();
  for (const pr of dork?.prs ?? []) prs.set(pr.url, pr);
  if (dork?.prUrl && !prs.has(dork.prUrl)) prs.set(dork.prUrl, { url: dork.prUrl, number: prNumber(dork.prUrl), state: dork.prState });
  for (const pr of subscriptions ?? []) {
    const known = prs.get(pr.url);
    prs.set(pr.url, { ...known, ...pr, title: pr.title ?? known?.title });
  }
  return (
    <ChatTabs dorkId={dorkId} title={dork?.title} prs={[...prs.values()]}>
      {children}
    </ChatTabs>
  );
}

/** The thread stays mounted while a details tab is in front, preserving the draft and transcript position. */
export function ChatTabs({ children, dorkId, title, prs = [] }: { children: ReactNode; dorkId?: string; title?: string; prs?: PullRequest[] }) {
  const c = useColors();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const [selected, setSelected] = useState(THREAD_KEY);
  const [pickers, setPickers] = useState<string[]>([]);
  const [closed, setClosed] = useState<string[]>([]);
  const [opened, setOpened] = useState<PullRequest[]>([]);
  const nextPicker = useRef(0);

  const select = useCallback((key: string) => {
    if (key !== THREAD_KEY) Keyboard.dismiss();
    setSelected(key);
  }, []);

  const open = useCallback<OpenPullRequest>(
    (url, sha) => {
      setOpened((current) => [...current.filter((pr) => pr.url !== url), { url, number: prNumber(url), sha }]);
      setClosed((current) => current.filter((key) => key !== prKey(url)));
      select(prKey(url));
    },
    [select],
  );

  const known = new Map(prs.map((pr) => [pr.url, pr]));
  for (const pr of opened) known.set(pr.url, { ...pr, ...known.get(pr.url), sha: pr.sha });
  const prTabs: Tab[] = [...known.values()].map((pr) => ({ key: prKey(pr.url), label: prLabel(pr), icon: "arrow.triangle.branch", pr }));
  const thread: Tab = { key: THREAD_KEY, label: title || (dorkId ? "Chat" : "New chat"), icon: "bubble.left" };
  const tabs: Tab[] = [thread, ...prTabs.filter((tab) => !closed.includes(tab.key)), ...pickers.map((key): Tab => ({ key, label: "New tab", icon: "magnifyingglass" }))];
  const active = tabs.find((tab) => tab.key === selected) ?? thread;
  const showingThread = active.key === THREAD_KEY;

  function add() {
    const key = `new:${nextPicker.current++}`;
    setPickers((current) => [...current, key]);
    select(key);
  }

  function close(key: string) {
    if (key.startsWith("new:")) setPickers((current) => current.filter((id) => id !== key));
    else setClosed((current) => [...current, key]);
    if (key === active.key) {
      const index = tabs.findIndex((tab) => tab.key === key);
      select((tabs[index + 1] ?? tabs[index - 1]).key);
    }
  }

  return (
    <View style={[s.screen, { backgroundColor: c.background, paddingTop: top }]}>
      <View style={[s.bar, { backgroundColor: c.background }]}>
        <View pointerEvents="none" style={[s.fade, { backgroundImage: `linear-gradient(${c.background}, transparent)` }]} />
        <BarButton
          edge="left"
          label="Chats"
          onPress={() => {
            Keyboard.dismiss();
            router.navigate("/chats");
          }}
        />
        <TabStrip tabs={tabs} selected={active.key} select={select} close={close} />
        <BarButton edge="right" label="New tab" onPress={add} />
      </View>
      <View style={s.screen}>
        <View style={s.screen} pointerEvents={showingThread ? "auto" : "none"} accessibilityElementsHidden={!showingThread}>
          <OpenPullRequestContext.Provider value={open}>{children}</OpenPullRequestContext.Provider>
        </View>
        {!showingThread && (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: c.background }]}>
            {active.pr && dorkId ? (
              <PullRequestPage key={active.key} dorkId={dorkId} url={active.pr.url} sha={active.pr.sha} />
            ) : (
              <NewTab
                prs={prTabs}
                onOpen={(url) => {
                  setPickers((current) => current.filter((key) => key !== active.key));
                  setClosed((current) => current.filter((key) => key !== prKey(url)));
                  select(prKey(url));
                }}
              />
            )}
          </View>
        )}
      </View>
    </View>
  );
}

function BarButton({ edge, label, onPress }: { edge: "left" | "right"; label: string; onPress: () => void }) {
  const c = useColors();
  const menu = edge === "left";
  return (
    <View pointerEvents="box-none" style={[s.fixed, menu ? s.left : s.right]}>
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundImage: `linear-gradient(to ${menu ? "right" : "left"}, ${c.background} 65%, transparent)` }]} />
      <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={s.controlTarget}>
        {({ pressed }) => (
          <View style={[s.control, { borderColor: c.border }, pressed && s.pressed]}>
            {menu ? (
              <View style={s.menuIcon}>
                <View style={[s.menuLine, { backgroundColor: c.text }]} />
                <View style={[s.menuLine, { backgroundColor: c.text }]} />
              </View>
            ) : (
              <SymbolView name="plus" size={14} tintColor={c.text} />
            )}
          </View>
        )}
      </Pressable>
    </View>
  );
}

function TabStrip({ tabs, selected, select, close }: { tabs: Tab[]; selected: string; select: (key: string) => void; close: (key: string) => void }) {
  const scroll = useRef<ScrollViewInstance>(null);
  const bounds = useRef(new Map<string, { x: number; width: number }>());
  const offset = useRef(0);
  const width = useRef(0);
  const reveal = useCallback(() => {
    const tab = bounds.current.get(selected);
    if (!tab || !width.current) return;
    const start = offset.current;
    const left = tab.x - EDGE_WIDTH;
    const right = tab.x + tab.width - width.current + EDGE_WIDTH;
    const x = Math.max(0, Math.min(left, Math.max(start, right)));
    if (x !== start) scroll.current?.scrollTo({ x, animated: false });
  }, [selected]);
  useEffect(reveal, [reveal]);
  return (
    <ScrollView
      ref={scroll}
      horizontal
      accessibilityRole="tablist"
      showsHorizontalScrollIndicator={false}
      style={s.strip}
      contentContainerStyle={s.tabs}
      onScroll={(event) => {
        offset.current = event.nativeEvent.contentOffset.x;
      }}
      scrollEventThrottle={16}
      onLayout={(event) => {
        width.current = event.nativeEvent.layout.width;
        reveal();
      }}
      onContentSizeChange={reveal}
    >
      {tabs.map((tab) => (
        <View
          key={tab.key}
          style={s.tab}
          onLayout={(event) => {
            bounds.current.set(tab.key, event.nativeEvent.layout);
            if (tab.key === selected) reveal();
          }}
        >
          <TabButton tab={tab} selected={tab.key === selected} select={select} close={close} />
        </View>
      ))}
    </ScrollView>
  );
}

function TabButton({ tab, selected, select, close }: { tab: Tab; selected: boolean; select: (key: string) => void; close: (key: string) => void }) {
  const c = useColors();
  const color = selected ? c.text : c.muted;
  const closable = tab.key !== THREAD_KEY;
  const showClose = closable && selected;
  const iconColor = tab.pr ? prColor(c, tab.pr.state, tab.pr.draft) : color;
  const name = tab.pr?.number ? `Pull request #${tab.pr.number}` : tab.label;
  return (
    <View style={[s.tabFill, selected && { backgroundColor: c.activeTab }]}>
      <Pressable
        accessibilityRole="tab"
        accessibilityLabel={name}
        accessibilityState={{ selected }}
        accessibilityActions={closable ? [{ name: "close", label: "Close tab" }] : undefined}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "close") close(tab.key);
        }}
        onPress={() => select(tab.key)}
        style={({ pressed }) => [s.tabButton, pressed && { backgroundColor: c.fill }]}
      >
        <View style={s.tabIcon}>{!showClose && <SymbolView name={tab.icon} size={14} tintColor={iconColor} />}</View>
        <Text numberOfLines={1} style={[s.label, s.tabLabel, { color }]}>
          {tab.label}
        </Text>
      </Pressable>
      {showClose && (
        <Pressable accessibilityRole="button" accessibilityLabel={`Close ${name}`} style={s.close} onPress={() => close(tab.key)}>
          <SymbolView name="xmark" size={11} tintColor={iconColor} />
        </Pressable>
      )}
    </View>
  );
}

function NewTab({ prs, onOpen }: { prs: Tab[]; onOpen: (url: string) => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  return (
    <ScrollView contentContainerStyle={[s.index, { paddingBottom: bottom + 20 }]}>
      <Text accessibilityRole="header" style={[s.label, s.indexHeading, { color: c.muted }]}>
        Pull requests
      </Text>
      <View>
        {prs.length === 0 && <Text style={[s.label, s.indexHeading, { color: c.muted }]}>No pull requests in this chat yet.</Text>}
        {prs.map(
          ({ key, label, pr }) =>
            pr && (
              <Pressable key={key} accessibilityRole="button" onPress={() => onOpen(pr.url)} style={({ pressed }) => [s.indexRow, pressed && { backgroundColor: c.fill }]}>
                <SymbolView name="arrow.triangle.branch" size={14} tintColor={prColor(c, pr.state, pr.draft)} />
                <Text numberOfLines={1} style={[s.indexTitle, { color: c.text }]}>
                  {pr.title ?? label}
                </Text>
                {pr.title && <Text style={[s.label, { color: c.muted }]}>{label}</Text>}
              </Pressable>
            ),
        )}
      </View>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1 },
  bar: { height: 48, flexDirection: "row", zIndex: 1 },
  fade: { position: "absolute", top: "100%", left: 0, right: 0, height: 16 },
  fixed: { position: "absolute", top: 0, bottom: 0, width: EDGE_WIDTH, zIndex: 1, alignItems: "center", justifyContent: "center" },
  left: { left: 0 },
  right: { right: 0 },
  menuIcon: { gap: 4 },
  menuLine: { width: 14, height: 1 },
  controlTarget: { width: 38, height: 38, alignItems: "center", justifyContent: "center" },
  control: { width: TAB_HEIGHT, height: TAB_HEIGHT, borderWidth: StyleSheet.hairlineWidth, borderRadius: TAB_HEIGHT / 2, alignItems: "center", justifyContent: "center" },
  pressed: { opacity: 0.7 },
  strip: { flex: 1 },
  tabs: { gap: 2, paddingHorizontal: EDGE_WIDTH },
  tab: { justifyContent: "center" },
  tabFill: { flexDirection: "row", alignItems: "center", borderRadius: radius.control },
  tabButton: { height: TAB_HEIGHT, flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 8, borderRadius: radius.control },
  label: { fontSize: size.small },
  tabLabel: { maxWidth: 144 },
  tabIcon: { width: 14, alignItems: "center" },
  close: { position: "absolute", left: 3, top: 0, bottom: 0, width: 24, alignItems: "center", justifyContent: "center" },
  index: { padding: 20, gap: 8 },
  indexHeading: { paddingHorizontal: 8 },
  indexRow: { minHeight: 34, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: radius.control, paddingHorizontal: 8 },
  indexTitle: { flex: 1, fontSize: size.small },
});
