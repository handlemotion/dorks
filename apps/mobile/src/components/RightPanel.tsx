import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { HEADER, HeaderButton } from "@/components/HeaderChrome";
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

/**
 * Full-page tab-based Right Panel (matching desktop ChatDetails / CrewDetails in our mobile design language):
 * - Same `c.island` fill as the main chat, 60pt top bar with a 44pt circular `<` back button and horizontal
 *   scrollable pill tabs with Central Icons.
 * - For a worker: one tab per PR, plus Progress, Artifacts, Changes, Files, Computer, iPhone — rendered right
 *   inside one mounted `SessionThread` on the Right Panel (never taking over the main chat).
 * - For a dork: Workers (with count) and Details tabs.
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

  const prs = useMemo<Partial<SessionPr>[]>(() => {
    if (!chat || dorkThread) return [];
    if (chat.prs?.length) return chat.prs;
    if (chat.prUrl) {
      const number = Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined;
      return [{ url: chat.prUrl, number, state: chat.prState }];
    }
    return [];
  }, [chat, dorkThread]);

  const workerTabs = useMemo<TabDef[]>(() => {
    if (!chat || dorkThread) return [];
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
  }, [chat, dorkThread, prs]);

  const defaultWorkerTab = workerTabs[0]?.key ?? "progress";
  const selectedWorkerTab = activePanel.key ?? defaultWorkerTab;
  const [dorkTab, setDorkTab] = useState<"workers" | "details">("workers");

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
    <View style={[s.root, { backgroundColor: c.island, paddingTop: top }]}>
      {/* Top bar: 44pt circular Back button + horizontal scrollable desktop-style tab strip */}
      <View style={[s.header, { borderBottomColor: c.hairline }]}>
        <HeaderButton label="Back to chat" onPress={onClose}>
          <Icon icon={ChevronLeft} size={20} color={c.text} />
        </HeaderButton>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.tabStrip} style={s.tabScroll}>
          {tabs.map((tab) => {
            const active = tab.key === activeKey;
            return (
              <Pressable
                key={tab.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => pickTab(tab)}
                style={({ pressed }) => [s.tab, active && { backgroundColor: c.selected }, pressed && !active && { backgroundColor: c.fill }]}
              >
                {tab.prState !== undefined ? <PrIcon state={tab.prState} size={15} /> : tab.icon ? <Icon icon={tab.icon} size={15} color={active ? c.text : c.muted} /> : null}
                <Text numberOfLines={1} style={[s.tabLabel, { color: active ? c.text : c.muted }, active && s.tabActive]}>
                  {tab.label}
                </Text>
                {tab.count !== undefined && <Text style={[s.tabCount, { color: c.subtle }]}>{tab.count}</Text>}
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {dorkThread ? (
        <ScrollView style={s.scroll} contentContainerStyle={[s.body, { paddingBottom: Math.max(bottom, 20) + 16 }]} showsVerticalScrollIndicator={false}>
          {dorkTab === "workers" ? (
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

const s = StyleSheet.create({
  root: { flex: 1 },
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 14,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tabScroll: { flex: 1 },
  tabStrip: { alignItems: "center", gap: 4, paddingRight: 14 },
  tab: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
  },
  tabLabel: { fontSize: 14, lineHeight: 18, fontWeight: "400" },
  tabActive: { fontWeight: "500" },
  tabCount: { fontSize: 13, fontVariant: ["tabular-nums"] },
  panelHost: { flex: 1, minHeight: 0 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 14, gap: 12 },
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
