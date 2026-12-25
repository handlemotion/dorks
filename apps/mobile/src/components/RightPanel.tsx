import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { HEADER, HEADER_BUTTON, HeaderButton, PressableScale, TopFade } from "@/components/HeaderChrome";
import { Icon, PrIcon, type AppIcon } from "@/components/Icon";
import { Activity, ChevronLeft, CircleCheck, FolderTree, GitPullRequest, Layers, Monitor, Pin, Plus, Smartphone, Users, X } from "@/components/icons";
import { SessionThread, type ActivePanel, type SessionThreadHandle } from "@/components/SessionThread";
import { WorkerRow } from "@/components/WorkerRow";
import { dorkFaceState } from "@/lib/dorkState";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

type TabDef = {
  key: string;
  label: string;
  description?: string;
  icon?: AppIcon;
  prState?: SessionPr["state"];
  count?: number;
};

const NEW_TAB = "__new__";
const TAB_BAR = 42;

function workerCatalog(chat: Dork | undefined, dorkThread: boolean): TabDef[] {
  if (!chat || dorkThread) return [];
  const prs: Partial<SessionPr>[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, number: Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined, state: chat.prState }] : [];
  const prTabs: TabDef[] = prs.map((pr, i) => ({
    key: `pr:${pr.url ?? i}`,
    label: pr.number ? `#${pr.number}` : "PR",
    description: pr.title || (pr.state === "merged" ? "Merged pull request" : "Pull request"),
    prState: pr.state,
  }));
  return [
    ...prTabs,
    { key: "progress", label: "Progress", description: "Steps, commands, and live activity", icon: Activity },
    { key: "artifacts", label: "Artifacts", description: "Screenshots, images, and previews", icon: Layers, count: chat.images?.length || undefined },
    { key: "changes", label: prs.length ? "Working changes" : "Changes", description: "Uncommitted diff in the workspace", icon: GitPullRequest },
    { key: "files", label: "Files", description: "Browse files in the sandbox", icon: FolderTree },
    { key: "computer", label: "Computer", description: "Live sandbox desktop screen", icon: Monitor },
    { key: "simulator", label: "iPhone", description: "Hosted iOS simulator", icon: Smartphone },
  ];
}

/**
 * Full-page tab-based Right Panel matching desktop's user-chosen tab model:
 * - Top bar (`60pt`): `44pt` circular `<` back button, horizontal scrollable `44pt` tabs (same height as buttons),
 *   and a `44pt` circular `+` button on the far right to choose what tab to open next.
 * - For a worker: starts with open PR(s) or Progress; tapping `+` opens the New Tab chooser (PRs, Progress, Artifacts,
 *   Changes, Files, Computer, iPhone). Tabs switch in-place inside one mounted `SessionThread` on the Right Panel.
 * - For a dork: `Workers` and `Details` tabs at the same `44pt` button height.
 */
export function RightPanel({
  chat,
  open,
  activePanel,
  onSelectPanel,
  onSelectSession,
  onArchive,
  onClose,
}: {
  chat?: Dork;
  open: boolean;
  activePanel: ActivePanel;
  onSelectPanel: (panel: ActivePanel) => void;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const { top, bottom } = useSafeAreaInsets();
  const all = useDorks(false);
  const dorkThread = !!chat && isDork(chat);
  const primary = useMemo(() => primaryDorkOf(all), [all]);
  const workers = useMemo(
    () => (dorkThread && chat ? (all ?? []).filter((d) => d.parentId === chat.id && !d.archived).sort((a, b) => b.lastActivityAt - a.lastActivityAt) : []),
    [all, chat, dorkThread],
  );

  const catalog = useMemo(() => workerCatalog(chat, dorkThread), [chat, dorkThread]);

  const defaultKeys = useMemo(() => {
    const openPrKeys = catalog.filter((t) => t.key.startsWith("pr:") && t.prState !== "merged" && t.prState !== "closed").map((t) => t.key);
    if (openPrKeys.length) return openPrKeys;
    return catalog[0] ? [catalog[0].key] : [];
  }, [catalog]);

  // User-chosen open tabs per worker chat id.
  const [openKeysByChat, setOpenKeysByChat] = useState<Record<string, string[]>>({});
  const [choosingNewTab, setChoosingNewTab] = useState(false);
  const [dorkTab, setDorkTab] = useState<"workers" | "details">("workers");

  const openKeys = useMemo(() => {
    if (!chat || dorkThread) return [];
    const saved = openKeysByChat[chat.id];
    const base = saved ?? defaultKeys;
    const valid = base.filter((k) => catalog.some((t) => t.key === k));
    if (activePanel.key && catalog.some((t) => t.key === activePanel.key) && !valid.includes(activePanel.key)) {
      return [...valid, activePanel.key];
    }
    return valid;
  }, [chat, dorkThread, openKeysByChat, defaultKeys, catalog, activePanel.key]);

  const openTabs = useMemo(() => openKeys.map((k) => catalog.find((t) => t.key === k)).filter((t): t is TabDef => !!t), [openKeys, catalog]);
  const selectedWorkerTab = choosingNewTab ? NEW_TAB : activePanel.key && openKeys.includes(activePanel.key) ? activePanel.key : (openKeys[0] ?? NEW_TAB);

  // Mount the worker details WebView once the panel is opened for this chat, and switch tabs in-place without reloading.
  const [mountedFor, setMountedFor] = useState<string | null>(null);
  const panelThread = useRef<SessionThreadHandle>(null);

  useEffect(() => {
    setChoosingNewTab(false);
  }, [chat?.id]);

  useEffect(() => {
    if (open && chat && !dorkThread && selectedWorkerTab !== NEW_TAB && mountedFor !== chat.id) {
      setMountedFor(chat.id);
    }
  }, [open, chat, dorkThread, selectedWorkerTab, mountedFor]);

  useEffect(() => {
    if (!dorkThread && mountedFor === chat?.id && selectedWorkerTab && selectedWorkerTab !== NEW_TAB) {
      panelThread.current?.send({ kind: "selectPanel", key: selectedWorkerTab });
    }
  }, [dorkThread, mountedFor, chat?.id, selectedWorkerTab]);

  if (!chat) return <View style={[s.root, { backgroundColor: c.island }]} />;

  const isPrimary = primary?.id === chat.id;
  const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  const tabs: TabDef[] = dorkThread
    ? [
        { key: "workers", label: "Workers", icon: Users, count: workers.length || undefined },
        { key: "details", label: "Details", icon: Pin },
      ]
    : openTabs;
  const activeKey = dorkThread ? dorkTab : selectedWorkerTab;

  const pickTab = (tab: TabDef) => {
    void Haptics.selectionAsync();
    if (dorkThread) {
      setDorkTab(tab.key as "workers" | "details");
      return;
    }
    setChoosingNewTab(false);
    setOpenKeysByChat((prev) => {
      const cur = prev[chat.id] ?? openKeys;
      return cur.includes(tab.key) ? prev : { ...prev, [chat.id]: [...cur, tab.key] };
    });
    onSelectPanel({ key: tab.key, title: tab.label });
  };

  const closeTab = (key: string) => {
    void Haptics.selectionAsync();
    const next = openKeys.filter((k) => k !== key);
    setOpenKeysByChat((prev) => ({ ...prev, [chat.id]: next }));
    if (activeKey === key) {
      const fallback = next[next.length - 1];
      if (fallback) {
        const def = catalog.find((t) => t.key === fallback);
        onSelectPanel({ key: fallback, title: def?.label });
      } else {
        setChoosingNewTab(true);
      }
    }
  };

  const toggleNewTab = () => {
    void Haptics.selectionAsync();
    setChoosingNewTab((was) => (openKeys.length ? !was : true));
  };

  const hasTabs = tabs.length > 0;
  const topInset = top + HEADER + (hasTabs ? TAB_BAR : 0);
  return (
    <View style={[s.root, { backgroundColor: c.island }]}>
      {dorkThread ? (
        <DorkPanelBody
          chat={chat}
          tab={dorkTab}
          workers={workers}
          isPrimary={isPrimary}
          state={state}
          topInset={topInset}
          bottom={bottom}
          onSelectSession={onSelectSession}
          onArchive={onArchive}
          onClose={onClose}
        />
      ) : (
        <WorkerPanelBody
          chatId={chat.id}
          mounted={mountedFor === chat.id}
          panelThread={panelThread}
          selectedTab={selectedWorkerTab}
          openKeys={openKeys}
          catalog={catalog}
          open={open}
          topInset={topInset}
          bottom={bottom}
          onPick={pickTab}
          onSelectSession={onSelectSession}
          onClose={onClose}
        />
      )}

      <TopFade height={topInset + 24} />
      <View pointerEvents="box-none" style={[s.floatingHeader, { top }]}>
        <View style={s.header}>
          <HeaderButton label="Back to chat" onPress={onClose}>
            <Icon icon={ChevronLeft} size={20} color={c.text} />
          </HeaderButton>
          <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
            {chat.title || (dorkThread ? "Dork" : "Worker")}
          </Text>
          {!dorkThread ? (
            <HeaderButton label="New tab" background={choosingNewTab ? c.selected : undefined} onPress={toggleNewTab}>
              <Icon icon={Plus} size={19} color={c.text} />
            </HeaderButton>
          ) : (
            <View style={s.headerSpacer} />
          )}
        </View>
        {hasTabs && (
          <View style={[s.tabBar, { borderBottomColor: c.hairline }]}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} alwaysBounceHorizontal={false} contentContainerStyle={s.tabStrip} style={s.tabScroll}>
              {tabs.map((tab) => (
                <TabPill key={tab.key} tab={tab} active={tab.key === activeKey} closable={!dorkThread && tab.key === activeKey} onPress={() => pickTab(tab)} onClose={() => closeTab(tab.key)} />
              ))}
            </ScrollView>
          </View>
        )}
      </View>
    </View>
  );
}

function WorkerPanelBody({
  chatId,
  mounted,
  panelThread,
  selectedTab,
  openKeys,
  catalog,
  open,
  topInset,
  bottom,
  onPick,
  onSelectSession,
  onClose,
}: {
  chatId: string;
  mounted: boolean;
  panelThread: React.RefObject<SessionThreadHandle | null>;
  selectedTab: string;
  openKeys: string[];
  catalog: TabDef[];
  open: boolean;
  topInset: number;
  bottom: number;
  onPick: (tab: TabDef) => void;
  onSelectSession: (id: string) => void;
  onClose: () => void;
}) {
  const choosing = selectedTab === NEW_TAB;
  return (
    <View style={s.panelHost}>
      {mounted && (
        <View style={[s.panelHost, choosing && s.hidden]}>
          <SessionThread
            key={chatId}
            ref={panelThread}
            id={chatId}
            initialPanel={choosing ? (openKeys[0] ?? "progress") : selectedTab}
            insets={{ top: topInset, bottom: Math.max(bottom, 12) }}
            focused={open && !choosing}
            onSelectSession={(id) => {
              onSelectSession(id);
              onClose();
            }}
          />
        </View>
      )}
      {choosing && <NewTabChooser catalog={catalog} openKeys={openKeys} topInset={topInset} bottom={bottom} onPick={onPick} />}
    </View>
  );
}

function TabPill({ tab, active, closable, onPress, onClose }: { tab: TabDef; active: boolean; closable: boolean; onPress: () => void; onClose: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={onPress} style={({ pressed }) => [s.tab, pressed && !active && { opacity: 0.7 }]}>
      {tab.prState !== undefined ? <PrIcon state={tab.prState} size={14} /> : tab.icon ? <Icon icon={tab.icon} size={14} color={active ? c.text : c.muted} /> : null}
      <Text numberOfLines={1} style={[s.tabLabel, { color: active ? c.text : c.muted }, active && s.tabActive]}>
        {tab.label}
      </Text>
      {tab.count !== undefined && <Text style={[s.tabCount, { color: c.subtle }]}>{tab.count}</Text>}
      {closable && (
        <Pressable accessibilityLabel={`Close ${tab.label} tab`} hitSlop={8} onPress={onClose} style={s.tabClose}>
          <Icon icon={X} size={12} color={c.muted} />
        </Pressable>
      )}
      {active && <View style={[s.tabIndicator, { backgroundColor: c.text }]} />}
    </Pressable>
  );
}

function NewTabChooser({ catalog, openKeys, topInset, bottom, onPick }: { catalog: TabDef[]; openKeys: string[]; topInset: number; bottom: number; onPick: (tab: TabDef) => void }) {
  const c = useColors();
  const prItems = catalog.filter((t) => t.key.startsWith("pr:"));
  const toolItems = catalog.filter((t) => !t.key.startsWith("pr:"));
  return (
    <ScrollView
      style={s.scroll}
      keyboardDismissMode="on-drag"
      contentContainerStyle={[s.body, { paddingTop: topInset + 12, paddingBottom: Math.max(bottom, 20) + 16 }]}
      showsVerticalScrollIndicator={false}
    >
      <Text style={[s.chooserTitle, { color: c.text }]}>Open a tab</Text>
      {prItems.length > 0 && (
        <View style={[s.card, { backgroundColor: c.fill }]}>
          {prItems.map((tab, i) => (
            <ChooserRow key={tab.key} tab={tab} open={openKeys.includes(tab.key)} divider={i > 0} onPress={() => onPick(tab)} />
          ))}
        </View>
      )}
      <View style={[s.card, { backgroundColor: c.fill }]}>
        {toolItems.map((tab, i) => (
          <ChooserRow key={tab.key} tab={tab} open={openKeys.includes(tab.key)} divider={i > 0} onPress={() => onPick(tab)} />
        ))}
      </View>
    </ScrollView>
  );
}

function ChooserRow({ tab, open, divider, onPress }: { tab: TabDef; open: boolean; divider: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <View>
      {divider && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
      <PressableScale onPress={onPress} accessibilityLabel={`Open ${tab.label}`} style={s.chooserRow}>
        <View style={[s.chooserIcon, { backgroundColor: c.headerButtonBg }]}>
          {tab.prState !== undefined ? <PrIcon state={tab.prState} size={17} /> : tab.icon ? <Icon icon={tab.icon} size={17} color={c.text} /> : null}
        </View>
        <View style={s.chooserText}>
          <Text numberOfLines={1} style={[s.chooserLabel, { color: c.text }]}>
            {tab.label}
          </Text>
          {tab.description && (
            <Text numberOfLines={1} style={[s.chooserDesc, { color: c.muted }]}>
              {tab.description}
            </Text>
          )}
        </View>
        {open && <Text style={[s.openBadge, { color: c.subtle }]}>Open</Text>}
      </PressableScale>
    </View>
  );
}

function DorkPanelBody({
  chat,
  tab,
  workers,
  isPrimary,
  state,
  topInset,
  bottom,
  onSelectSession,
  onArchive,
  onClose,
}: {
  chat: Dork;
  tab: "workers" | "details";
  workers: Dork[];
  isPrimary: boolean;
  state: ReturnType<typeof dorkFaceState>;
  topInset: number;
  bottom: number;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
  onClose: () => void;
}) {
  const c = useColors();
  return (
    <ScrollView
      style={s.scroll}
      keyboardDismissMode="on-drag"
      contentContainerStyle={[s.body, { paddingTop: topInset + 12, paddingBottom: Math.max(bottom, 20) + 16 }]}
      showsVerticalScrollIndicator={false}
    >
      {tab === "workers" ? (
        <View style={[s.card, { backgroundColor: c.fill }]}>
          {workers.length > 0 ? (
            workers.map((worker, i) => (
              <View key={worker.id}>
                {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
                <WorkerRow
                  worker={worker}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelectSession(worker.id);
                    onClose();
                  }}
                />
              </View>
            ))
          ) : (
            <Text style={[s.emptyWorkers, { color: c.muted }]}>No workers yet.</Text>
          )}
        </View>
      ) : (
        <>
          <View style={[s.card, { backgroundColor: c.fill }]}>
            <View style={s.identity}>
              <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={40} label="" />
              <View style={s.identityText}>
                <Text numberOfLines={2} style={[s.identityName, { color: c.text }]}>
                  {chat.title || "New dork"}
                </Text>
                {isPrimary && (
                  <View style={[s.chip, { backgroundColor: c.selected }]}>
                    <Icon icon={Pin} size={11} color={c.muted} />
                    <Text style={[s.chipText, { color: c.muted }]}>Primary</Text>
                  </View>
                )}
              </View>
            </View>
          </View>
          {!isPrimary && (
            <View style={[s.card, { backgroundColor: c.fill }]}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  onArchive(chat);
                  onClose();
                }}
                style={({ pressed }) => [s.actionRow, pressed && { backgroundColor: c.selected }]}
              >
                <Icon icon={CircleCheck} size={19} color={c.danger} />
                <Text style={[s.actionLabel, { color: c.danger }]}>Mark done</Text>
              </Pressable>
            </View>
          )}
        </>
      )}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  floatingHeader: { position: "absolute", left: 0, right: 0 },
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    gap: 10,
  },
  headerTitle: { flex: 1, minWidth: 0, textAlign: "center", fontSize: 16, lineHeight: 20, fontWeight: "500" },
  headerSpacer: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  tabBar: { height: TAB_BAR, borderBottomWidth: StyleSheet.hairlineWidth },
  tabScroll: { flex: 1 },
  tabStrip: { alignItems: "stretch", paddingHorizontal: 14, gap: 4 },
  tab: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: TAB_BAR,
    paddingHorizontal: 12,
  },
  tabIndicator: { position: "absolute", left: 10, right: 10, bottom: 0, height: 2, borderRadius: 1 },
  tabLabel: { fontSize: 14.5, lineHeight: 19, fontWeight: "400" },
  tabActive: { fontWeight: "500" },
  tabCount: { fontSize: 13, fontVariant: ["tabular-nums"] },
  tabClose: { marginLeft: 2, padding: 2 },
  panelHost: { flex: 1, minHeight: 0 },
  hidden: { display: "none" },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 16, gap: 12 },
  chooserTitle: { fontSize: 20, fontWeight: "600", letterSpacing: -0.3, paddingHorizontal: 4, marginBottom: 2 },
  card: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  chooserRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  chooserIcon: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  chooserText: { flex: 1, minWidth: 0, gap: 1 },
  chooserLabel: { fontSize: 16, lineHeight: 20, fontWeight: "500" },
  chooserDesc: { fontSize: 13.5, lineHeight: 18 },
  openBadge: { fontSize: 12.5, fontWeight: "500" },
  identity: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16 },
  identityText: { flex: 1, minWidth: 0, gap: 4, alignItems: "flex-start" },
  identityName: { fontSize: 17, lineHeight: 22, fontWeight: "500" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, height: 22, paddingHorizontal: 8, borderRadius: 11 },
  chipText: { fontSize: 12, fontWeight: "500" },
  emptyWorkers: { padding: 16, fontSize: size.ui },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 62 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16 },
  actionLabel: { fontSize: 16, lineHeight: 22 },
});
