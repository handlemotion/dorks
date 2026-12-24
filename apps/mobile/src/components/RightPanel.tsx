import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import type { SFSymbol } from "expo-symbols";
import { useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { Glyph } from "@/components/Glass";
import { PrIcon, type AppIcon } from "@/components/Icon";
import {
  Activity,
  Check,
  ChevronRight,
  CircleCheck,
  FolderTree,
  GitPullRequest,
  Layers,
  MessageCircle,
  Monitor,
  Pin,
  Smartphone,
  X,
} from "@/components/icons";
import { WorkerRow } from "@/components/WorkerRow";
import { dorkFaceState } from "@/lib/dorkState";
import { faceSeedOf, isDork, primaryDorkOf } from "@/lib/screenKind";
import { prColor, type as size, useColors } from "@/lib/theme";

type PanelItem = {
  key: string;
  label: string;
  symbol: SFSymbol;
  icon: AppIcon;
  count?: number;
};

/**
 * The right-side details panel, revealed by swiping left on a chat or tapping the top-right panel button.
 * Uses a clean button menu instead of horizontal tabs:
 * - For a worker: Chat, Pull Requests, Progress, Artifacts, Changes, Files, Computer, iPhone, and Mark done.
 * - For a dork: identity header, its active Workers list (tapping opens the worker in the same White Island), and Mark done.
 */
export function RightPanel({
  chat,
  activePanel,
  onSelectPanel,
  onSelectSession,
  onArchive,
  onClose,
}: {
  chat?: Dork;
  activePanel: string | null;
  onSelectPanel: (key: string | null) => void;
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
    const items: PanelItem[] = [
      { key: "progress", label: "Progress", symbol: "waveform.path.ecg", icon: Activity },
      { key: "artifacts", label: "Artifacts", symbol: "square.3.layers.3d", icon: Layers, count: chat.images?.length || undefined },
      { key: "changes", label: prs.length ? "Working changes" : "Changes", symbol: "arrow.triangle.pull", icon: GitPullRequest },
      { key: "files", label: "Files", symbol: "folder", icon: FolderTree },
      { key: "computer", label: "Computer", symbol: "display", icon: Monitor },
      { key: "simulator", label: "iPhone", symbol: "iphone", icon: Smartphone },
    ];
    return items;
  }, [chat, dorkThread, prs.length]);

  const choosePanel = (key: string | null) => {
    void Haptics.selectionAsync();
    onSelectPanel(key);
    onClose();
  };

  if (!chat) return <View style={[s.root, { backgroundColor: c.shell }]} />;

  const isPrimary = primary?.id === chat.id;
  const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });

  return (
    <View style={[s.root, { backgroundColor: c.shell, paddingTop: top }]}>
      {/* Header */}
      <View style={s.header}>
        <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
          {dorkThread ? "Details" : "Panels"}
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="Close panel" onPress={onClose} hitSlop={8} style={({ pressed }) => [s.closeBtn, pressed && { backgroundColor: c.selected }]}>
          <Glyph symbol="xmark" icon={X} size={15} color={c.muted} />
        </Pressable>
      </View>

      <ScrollView style={s.scroll} contentContainerStyle={[s.body, { paddingBottom: Math.max(bottom, 16) + 12 }]} showsVerticalScrollIndicator={false}>
        {dorkThread ? (
          <>
            {/* Dork identity */}
            <View style={[s.card, { backgroundColor: c.island, borderColor: c.islandBorder }]}>
              <View style={s.identity}>
                <DorkFace seed={faceSeedOf(chat)} state={state} size={44} label="" />
                <View style={s.identityText}>
                  <Text numberOfLines={2} style={[s.identityName, { color: c.text }]}>
                    {chat.title || "New dork"}
                  </Text>
                  {isPrimary && (
                    <View style={[s.chip, { backgroundColor: c.fill }]}>
                      <Glyph symbol="pin.fill" icon={Pin} size={10} color={c.muted} />
                      <Text style={[s.chipText, { color: c.muted }]}>Primary</Text>
                    </View>
                  )}
                </View>
              </View>
            </View>

            {/* Workers list */}
            <View style={s.sectionTitleRow}>
              <Text style={[s.sectionLabel, { color: c.muted }]}>Workers</Text>
              {workers.length > 0 && <Text style={[s.sectionCount, { color: c.subtle }]}>{workers.length}</Text>}
            </View>
            <View style={[s.card, { backgroundColor: c.island, borderColor: c.islandBorder }]}>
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
            {/* Worker: Back to chat button */}
            <View style={[s.card, { backgroundColor: c.island, borderColor: c.islandBorder }]}>
              <MenuButton
                label="Chat"
                active={activePanel === null}
                lead={<Glyph symbol="bubble.left" icon={MessageCircle} size={16} color={activePanel === null ? c.brand : c.muted} />}
                onPress={() => choosePanel(null)}
              />
            </View>

            {/* Worker: Pull requests as menu buttons */}
            {prs.length > 0 && (
              <>
                <View style={s.sectionTitleRow}>
                  <Text style={[s.sectionLabel, { color: c.muted }]}>Pull requests</Text>
                </View>
                <View style={[s.card, { backgroundColor: c.island, borderColor: c.islandBorder }]}>
                  {prs.map((pr, i) => {
                    const url = pr.url ?? "";
                    const key = `pr:${url}`;
                    const label = pr.number ? `PR #${pr.number}` : "Pull request";
                    const active = activePanel === key;
                    return (
                      <View key={url || i}>
                        {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
                        <MenuButton
                          label={label}
                          sublabel={pr.title}
                          active={active}
                          lead={<PrIcon state={pr.state} size={15} />}
                          tint={prColor(c, pr.state)}
                          onPress={() => choosePanel(key)}
                        />
                      </View>
                    );
                  })}
                </View>
              </>
            )}

            {/* Worker: Panels as menu buttons (no tabs) */}
            <View style={s.sectionTitleRow}>
              <Text style={[s.sectionLabel, { color: c.muted }]}>Workspace</Text>
            </View>
            <View style={[s.card, { backgroundColor: c.island, borderColor: c.islandBorder }]}>
              {panels.map((item, i) => {
                const active = activePanel === item.key;
                return (
                  <View key={item.key}>
                    {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
                    <MenuButton
                      label={item.label}
                      count={item.count}
                      active={active}
                      lead={<Glyph symbol={item.symbol} icon={item.icon} size={16} color={active ? c.brand : c.muted} />}
                      onPress={() => choosePanel(item.key)}
                    />
                  </View>
                );
              })}
            </View>
          </>
        )}

        {/* Archive / Mark done action */}
        {!isPrimary && (
          <View style={[s.card, s.dangerCard, { backgroundColor: c.island, borderColor: c.islandBorder }]}>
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
                <Glyph symbol="checkmark.circle" icon={CircleCheck} size={17} color={c.danger} />
              </View>
              <Text style={[s.menuLabel, { color: c.danger }]}>Mark done</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

function MenuButton({
  label,
  sublabel,
  count,
  active,
  lead,
  tint,
  onPress,
}: {
  label: string;
  sublabel?: string;
  count?: number;
  active: boolean;
  lead: React.ReactNode;
  tint?: string;
  onPress: () => void;
}) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [s.menuRow, active && { backgroundColor: c.fill }, pressed && { backgroundColor: c.selected }]}
    >
      <View style={s.menuIcon}>{lead}</View>
      <View style={s.menuText}>
        <Text numberOfLines={1} style={[s.menuLabel, { color: active ? c.text : (tint ?? c.text) }, active && s.menuActive]}>
          {label}
        </Text>
        {sublabel ? (
          <Text numberOfLines={1} style={[s.menuSublabel, { color: c.muted }]}>
            {sublabel}
          </Text>
        ) : null}
      </View>
      {count !== undefined && <Text style={[s.count, { color: c.muted }]}>{count}</Text>}
      {active ? (
        <Glyph symbol="checkmark" icon={Check} size={13} color={c.brand} weight="semibold" />
      ) : (
        <Glyph symbol="chevron.right" icon={ChevronRight} size={12} color={c.subtle} weight="semibold" />
      )}
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  header: { height: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 16, paddingRight: 10 },
  headerTitle: { fontSize: 15, fontWeight: "500" },
  closeBtn: { width: 34, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 12, gap: 10 },
  card: { borderRadius: 14, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  dangerCard: { marginTop: 6 },
  identity: { flexDirection: "row", alignItems: "center", gap: 12, padding: 14 },
  identityText: { flex: 1, minWidth: 0, gap: 4, alignItems: "flex-start" },
  identityName: { fontSize: 16, lineHeight: 21, fontWeight: "500" },
  chip: { flexDirection: "row", alignItems: "center", gap: 4, height: 22, paddingHorizontal: 8, borderRadius: 11 },
  chipText: { fontSize: 12, fontWeight: "500" },
  sectionTitleRow: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4, paddingTop: 4 },
  sectionLabel: { fontSize: 12, fontWeight: "500" },
  sectionCount: { fontSize: 12, fontVariant: ["tabular-nums"] },
  emptyWorkers: { padding: 14, fontSize: size.small },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 44 },
  menuRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 46, paddingHorizontal: 14, paddingVertical: 8 },
  menuIcon: { width: 20, alignItems: "center", justifyContent: "center" },
  menuText: { flex: 1, minWidth: 0, gap: 1 },
  menuLabel: { fontSize: size.ui - 1, lineHeight: 20, fontWeight: "400" },
  menuActive: { fontWeight: "500" },
  menuSublabel: { fontSize: 12, lineHeight: 16 },
  count: { fontSize: 12, fontVariant: ["tabular-nums"], marginRight: 2 },
});
