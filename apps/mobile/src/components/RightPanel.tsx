import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { HEADER, HEADER_BUTTON, PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon, type AppIcon } from "@/components/Icon";
import { Activity, ChevronLeft, CircleCheck, FolderTree, GitPullRequest, Layers, Monitor, Pin, Smartphone, Users } from "@/components/icons";
import { SessionThread, type ActivePanel, type SessionThreadHandle } from "@/components/SessionThread";
import { WorkerRow } from "@/components/WorkerRow";
import { dorkFaceState } from "@/lib/dorkState";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import { type as size, useColors } from "@/lib/theme";

type TabDef = {
  key: string;
  label: string;
  icon?: AppIcon;
  prState?: SessionPr["state"];
  count?: number;
};

const TAB_BAR = 48;

function workerTabsFor(chat: Dork | undefined, dorkThread: boolean): TabDef[] {
  if (!chat || dorkThread) return [];
  const prs: Partial<SessionPr>[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, number: Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined, state: chat.prState }] : [];
  const prTabs: TabDef[] = prs.map((pr, i) => ({
    key: `pr:${pr.url ?? i}`,
    label: pr.number ? `#${pr.number}` : "PR",
    prState: pr.state,
  }));
  return [
    ...prTabs,
    { key: "progress", label: "Progress", icon: Activity },
    { key: "artifacts", label: "Artifacts", icon: Layers, count: chat.images?.length || undefined },
    { key: "changes", label: prs.length ? "Working changes" : "Changes", icon: GitPullRequest },
    { key: "files", label: "Files", icon: FolderTree },
    { key: "computer", label: "Computer", icon: Monitor },
    { key: "simulator", label: "iPhone", icon: Smartphone },
  ];
}

/**
 * Full-page Right Panel with solid header + locked underlined tabs for every relevant page:
 * - Row 1 (`60pt`): `44pt` circular `<` Back button and a centered status pill showing the agent's current step (`statusNote`) or title.
 * - Row 2 (`42pt`): solid horizontal underlined tabs (`#N` PRs, Progress, Artifacts, Changes, Files, Computer, iPhone for workers;
 *   Workers + Details for dorks), switching in-place inside a single mounted `SessionThread`.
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

  const workerTabs = useMemo(() => workerTabsFor(chat, dorkThread), [chat, dorkThread]);
  const [dorkTab, setDorkTab] = useState<"workers" | "details">("workers");
  const selectedWorkerTab = activePanel.key && workerTabs.some((t) => t.key === activePanel.key) ? activePanel.key : (workerTabs[0]?.key ?? "progress");

  // Mount the worker details WebView once the panel is opened for this chat, and switch tabs in-place without reloading.
  const [mountedFor, setMountedFor] = useState<string | null>(null);
  const panelThread = useRef<SessionThreadHandle>(null);

  useEffect(() => {
    if (open && chat && !dorkThread && mountedFor !== chat.id) {
      setMountedFor(chat.id);
    }
  }, [open, chat, dorkThread, mountedFor]);

  useEffect(() => {
    if (!dorkThread && mountedFor === chat?.id && selectedWorkerTab) {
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
    : workerTabs;
  const activeKey = dorkThread ? dorkTab : selectedWorkerTab;

  const pickTab = (tab: TabDef) => {
    void Haptics.selectionAsync();
    if (dorkThread) setDorkTab(tab.key as "workers" | "details");
    else onSelectPanel({ key: tab.key, title: tab.label });
  };

  return (
    <View style={[s.root, { backgroundColor: c.island }]}>
      <View style={[s.solidHeader, { backgroundColor: c.island, paddingTop: top }]}>
        <View style={s.header}>
          <BackStatusPill chat={chat} dorkThread={dorkThread} onPress={onClose} />
        </View>
        {tabs.length > 0 && (
          <View style={[s.tabBar, { backgroundColor: c.island, borderBottomColor: c.hairline }]}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} alwaysBounceHorizontal={false} contentContainerStyle={s.tabStrip} style={s.tabScroll}>
              {tabs.map((tab) => (
                <TabItem key={tab.key} tab={tab} active={tab.key === activeKey} onPress={() => pickTab(tab)} />
              ))}
            </ScrollView>
          </View>
        )}
      </View>

      {dorkThread ? (
        <DorkPanelBody chat={chat} tab={dorkTab} workers={workers} isPrimary={isPrimary} state={state} bottom={bottom} onSelectSession={onSelectSession} onArchive={onArchive} onClose={onClose} />
      ) : (
        <View style={s.panelHost}>
          {mountedFor === chat.id && (
            <SessionThread
              key={chat.id}
              ref={panelThread}
              id={chat.id}
              initialPanel={selectedWorkerTab}
              insets={{ top: 0, bottom: Math.max(bottom, 12) }}
              focused={open}
              onSelectSession={(id) => {
                onSelectSession(id);
                onClose();
              }}
            />
          )}
        </View>
      )}
    </View>
  );
}

/** Merged 44pt Liquid Glass back + live agent status pill; tapping returns to chat. */
function BackStatusPill({ chat, dorkThread, onPress }: { chat: Dork; dorkThread: boolean; onPress: () => void }) {
  const c = useColors();
  const working = chat.state === "working" || chat.state === "creating" || chat.state === "waking";
  const stepText = chat.statusNote?.trim() || (working ? (chat.state === "working" ? "Working…" : "Starting…") : chat.title || (dorkThread ? "Dork" : "Worker"));
  const inner = (
    <View style={s.backPillInner}>
      <Icon icon={ChevronLeft} size={20} color={c.text} />
      {working && <View style={[s.statusDot, { backgroundColor: c.open }]} />}
      <Text numberOfLines={1} style={[s.statusText, { color: working ? c.text : c.muted }]}>
        {stepText}
      </Text>
    </View>
  );
  return (
    <PressableScale onPress={onPress} accessibilityLabel={`Back to chat · ${stepText}`} style={s.backPillHit}>
      {LIQUID ? (
        <GlassSurface style={s.backPillSurface}>{inner}</GlassSurface>
      ) : (
        <View style={[s.backPillSurface, { backgroundColor: c.fill, borderWidth: StyleSheet.hairlineWidth, borderColor: c.hairline }]}>{inner}</View>
      )}
    </PressableScale>
  );
}

function TabItem({ tab, active, onPress }: { tab: TabDef; active: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="tab" accessibilityState={{ selected: active }} onPress={onPress} style={({ pressed }) => [s.tab, pressed && !active && { opacity: 0.7 }]}>
      {tab.prState !== undefined ? <PrIcon state={tab.prState} size={16} /> : tab.icon ? <Icon icon={tab.icon} size={16} color={active ? c.text : c.muted} /> : null}
      <Text numberOfLines={1} style={[s.tabLabel, { color: active ? c.text : c.muted }, active && s.tabActive]}>
        {tab.label}
      </Text>
      {tab.count !== undefined && <Text style={[s.tabCount, { color: c.subtle }]}>{tab.count}</Text>}
      {active && <View style={[s.tabIndicator, { backgroundColor: c.text }]} />}
    </Pressable>
  );
}

function DorkPanelBody({
  chat,
  tab,
  workers,
  isPrimary,
  state,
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
  bottom: number;
  onSelectSession: (id: string) => void;
  onArchive: (dork: Dork) => void;
  onClose: () => void;
}) {
  const c = useColors();
  return (
    <ScrollView style={s.scroll} keyboardDismissMode="on-drag" contentContainerStyle={[s.body, { paddingTop: 14, paddingBottom: Math.max(bottom, 20) + 16 }]} showsVerticalScrollIndicator={false}>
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
  solidHeader: { zIndex: 2 },
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
  },
  backPillHit: { maxWidth: "100%", flexShrink: 1 },
  backPillSurface: {
    height: HEADER_BUTTON,
    borderRadius: HEADER_BUTTON / 2,
    overflow: "hidden",
    justifyContent: "center",
  },
  backPillInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 12,
    paddingRight: 16,
  },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { flexShrink: 1, fontSize: 15, lineHeight: 20, fontWeight: "500" },
  tabBar: { height: TAB_BAR, marginTop: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  tabScroll: { flex: 1 },
  tabStrip: { alignItems: "stretch", paddingHorizontal: 14, gap: 6 },
  tab: {
    position: "relative",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    height: TAB_BAR,
    paddingHorizontal: 14,
  },
  tabIndicator: { position: "absolute", left: 10, right: 10, bottom: 0, height: 2.5, borderRadius: 1.25 },
  tabLabel: { fontSize: 15.5, lineHeight: 20, fontWeight: "400" },
  tabActive: { fontWeight: "600" },
  tabCount: { fontSize: 14, fontVariant: ["tabular-nums"] },
  panelHost: { flex: 1, minHeight: 0 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, gap: 12 },
  card: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  identity: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16 },
  identityText: { flex: 1, minWidth: 0, gap: 4, alignItems: "flex-start" },
  identityName: { fontSize: 17, lineHeight: 22, fontWeight: "500" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, height: 22, paddingHorizontal: 8, borderRadius: 11 },
  chipText: { fontSize: 12, fontWeight: "500" },
  emptyWorkers: { padding: 16, fontSize: size.ui },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  actionRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16 },
  actionLabel: { fontSize: 16, lineHeight: 22 },
});
