import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { HEADER, HeaderButton } from "@/components/HeaderChrome";
import { Icon, PrIcon, type AppIcon } from "@/components/Icon";
import { Activity, ChevronLeft, ChevronRight, CircleCheck, FolderTree, GitPullRequest, Layers, Monitor, Pin, Smartphone } from "@/components/icons";
import { SessionThread, type ActivePanel } from "@/components/SessionThread";
import { WorkerRow } from "@/components/WorkerRow";
import { dorkFaceState } from "@/lib/dorkState";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import { prColor, type as size, useColors } from "@/lib/theme";

type PanelItem = {
  key: string;
  label: string;
  icon: AppIcon;
  count?: number;
};

/**
 * Full-page Right Panel using the same surface (`c.island`) as the main thread:
 * - Hosts all worker details (PRs, Progress, Artifacts, Changes, Files, Computer, iPhone) ON the right panel
 *   so they never take over the main chat.
 * - Uses clean phone-scaled menu buttons instead of horizontal tabs; tapping a panel opens it inside the right
 *   panel with a back button returning to the menu.
 * - For a dork: shows its identity, its active Workers list (tapping opens that worker in the main chat), and Mark done.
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

  const panels = useMemo<PanelItem[]>(() => {
    if (!chat || dorkThread) return [];
    return [
      { key: "progress", label: "Progress", icon: Activity },
      { key: "artifacts", label: "Artifacts", icon: Layers, count: chat.images?.length || undefined },
      { key: "changes", label: prs.length ? "Working changes" : "Changes", icon: GitPullRequest },
      { key: "files", label: "Files", icon: FolderTree },
      { key: "computer", label: "Computer", icon: Monitor },
      { key: "simulator", label: "iPhone", icon: Smartphone },
    ];
  }, [chat, dorkThread, prs.length]);

  const openPanel = (key: string, title: string) => {
    void Haptics.selectionAsync();
    onSelectPanel({ key, title });
  };

  if (!chat) return <View style={[s.root, { backgroundColor: c.island }]} />;

  const isPrimary = primary?.id === chat.id;
  const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  const viewingPanel = !dorkThread && activePanel.key !== null;

  return (
    <View style={[s.root, { backgroundColor: c.island, paddingTop: top }]}>
      {/* Top header aligned with the main chat's 60pt header */}
      <View style={[s.header, { borderBottomColor: viewingPanel ? c.hairline : "transparent" }]}>
        <HeaderButton
          label={viewingPanel ? "Back to panels" : "Back to chat"}
          onPress={() => {
            if (viewingPanel) onSelectPanel({ key: null });
            else onClose();
          }}
        >
          <Icon icon={ChevronLeft} size={20} color={c.text} />
        </HeaderButton>
        <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
          {viewingPanel ? activePanel.title || "Details" : dorkThread ? chat.title || "Details" : "Details"}
        </Text>
        <View style={s.headerSpacer} />
      </View>

      {viewingPanel && activePanel.key ? (
        /* Render the chosen desktop panel right inside the full-page Right Panel (never taking over the chat) */
        <View style={s.panelHost}>
          <SessionThread
            key={`${chat.id}:${activePanel.key}`}
            id={chat.id}
            initialPanel={activePanel.key}
            insets={{ top: 0, bottom: Math.max(bottom, 12) }}
            focused={open}
            onSelectSession={(id) => {
              onSelectSession(id);
              onClose();
            }}
          />
        </View>
      ) : (
        <ScrollView style={s.scroll} contentContainerStyle={[s.body, { paddingBottom: Math.max(bottom, 20) + 16 }]} showsVerticalScrollIndicator={false}>
          {dorkThread ? (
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

              <View style={s.sectionTitleRow}>
                <Text style={[s.sectionLabel, { color: c.muted }]}>Workers</Text>
                {workers.length > 0 && <Text style={[s.sectionCount, { color: c.subtle }]}>{workers.length}</Text>}
              </View>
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
            </>
          ) : (
            <>
              {prs.length > 0 && (
                <>
                  <View style={s.sectionTitleRow}>
                    <Text style={[s.sectionLabel, { color: c.muted }]}>Pull requests</Text>
                  </View>
                  <View style={[s.card, { backgroundColor: c.fill }]}>
                    {prs.map((pr, i) => {
                      const url = pr.url ?? "";
                      const key = `pr:${url}`;
                      const label = pr.number ? `PR #${pr.number}` : "Pull request";
                      return (
                        <View key={url || i}>
                          {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
                          <MenuButton label={label} sublabel={pr.title} lead={<PrIcon state={pr.state} size={17} />} tint={prColor(c, pr.state)} onPress={() => openPanel(key, label)} />
                        </View>
                      );
                    })}
                  </View>
                </>
              )}

              <View style={s.sectionTitleRow}>
                <Text style={[s.sectionLabel, { color: c.muted }]}>Workspace</Text>
              </View>
              <View style={[s.card, { backgroundColor: c.fill }]}>
                {panels.map((item, i) => (
                  <View key={item.key}>
                    {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
                    <MenuButton label={item.label} count={item.count} lead={<Icon icon={item.icon} size={19} color={c.text} />} onPress={() => openPanel(item.key, item.label)} />
                  </View>
                ))}
              </View>
            </>
          )}

          {!isPrimary && (
            <View style={[s.card, s.dangerCard, { backgroundColor: c.fill }]}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                  onArchive(chat);
                  onClose();
                }}
                style={({ pressed }) => [s.menuRow, pressed && { backgroundColor: c.selected }]}
              >
                <View style={s.menuIcon}>
                  <Icon icon={CircleCheck} size={19} color={c.danger} />
                </View>
                <Text style={[s.menuLabel, { color: c.danger }]}>Mark done</Text>
              </Pressable>
            </View>
          )}
        </ScrollView>
      )}
    </View>
  );
}

function MenuButton({ label, sublabel, count, lead, tint, onPress }: { label: string; sublabel?: string; count?: number; lead: React.ReactNode; tint?: string; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={({ pressed }) => [s.menuRow, pressed && { backgroundColor: c.selected }]}>
      <View style={s.menuIcon}>{lead}</View>
      <View style={s.menuText}>
        <Text numberOfLines={1} style={[s.menuLabel, { color: tint ?? c.text }]}>
          {label}
        </Text>
        {sublabel ? (
          <Text numberOfLines={1} style={[s.menuSublabel, { color: c.muted }]}>
            {sublabel}
          </Text>
        ) : null}
      </View>
      {count !== undefined && <Text style={[s.count, { color: c.muted }]}>{count}</Text>}
      <Icon icon={ChevronRight} size={14} color={c.subtle} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  header: {
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    gap: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: { flex: 1, fontSize: 16, fontWeight: "500", textAlign: "center" },
  headerSpacer: { width: 44 },
  panelHost: { flex: 1, minHeight: 0 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 16, paddingTop: 8, gap: 12 },
  card: { borderRadius: 16, borderCurve: "continuous", overflow: "hidden" },
  dangerCard: { marginTop: 8 },
  identity: { flexDirection: "row", alignItems: "center", gap: 14, padding: 16 },
  identityText: { flex: 1, minWidth: 0, gap: 4, alignItems: "flex-start" },
  identityName: { fontSize: 17, lineHeight: 22, fontWeight: "500" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, height: 22, paddingHorizontal: 8, borderRadius: 11 },
  chipText: { fontSize: 12, fontWeight: "500" },
  sectionTitleRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 6, paddingTop: 6 },
  sectionLabel: { fontSize: 13, fontWeight: "500" },
  sectionCount: { fontSize: 13, fontVariant: ["tabular-nums"] },
  emptyWorkers: { padding: 16, fontSize: size.ui },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  menuRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10 },
  menuIcon: { width: 22, alignItems: "center", justifyContent: "center" },
  menuText: { flex: 1, minWidth: 0, gap: 2 },
  menuLabel: { fontSize: 16, lineHeight: 22, fontWeight: "400" },
  menuSublabel: { fontSize: 13, lineHeight: 18 },
  count: { fontSize: 13, fontVariant: ["tabular-nums"], marginRight: 2 },
});
