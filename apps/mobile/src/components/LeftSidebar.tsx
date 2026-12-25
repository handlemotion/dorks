import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks, useOptionalDorksClient } from "@dorks/client/react";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { DorkFace } from "@/components/DorkFace";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { HEADER, HEADER_BUTTON, PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { Blocks, Box, Clock, GitCompareArrows, Plus, Search, X } from "@/components/icons";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import { dorkFaceState } from "@/lib/dorkState";
import { faceSeedOf, isDork } from "@/lib/screenKind";
import { prColor, useColors, useIsDark } from "@/lib/theme";

/** The short name of an `owner/name` repository. */
const shortRepo = (repo: string) => repo.slice(repo.indexOf("/") + 1);

/**
 * Groups standalone active workers by repository (alphabetical by repo name, "Other" last),
 * matching desktop AppSidebar's `repoSections`.
 */
function repoSections(sessions: Dork[]) {
  const groups = new Map<string, Dork[]>();
  for (const chat of sessions) {
    const key = chat.repo ?? "";
    const list = groups.get(key);
    if (list) list.push(chat);
    else groups.set(key, [chat]);
  }
  const names = [...groups.keys()].map(shortRepo);
  const label = (repo: string) => (!repo ? "Other" : names.filter((n) => n === shortRepo(repo)).length > 1 ? repo : shortRepo(repo));
  return [...groups]
    .sort(([a], [b]) => (a === "" ? 1 : 0) - (b === "" ? 1 : 0) || shortRepo(a).localeCompare(shortRepo(b)) || a.localeCompare(b))
    .map(([repo, list]) => ({ key: repo || "other", repo, label: label(repo), list }));
}

/**
 * Phone-scaled left sidebar:
 * - Top row: workspace title + 44pt circular Search button (matching the island header's height & button language).
 * - Spacious 48pt rows (16pt type, 20pt Central Icons): Dorks, Plugins, Automations, a quiet hairline divider,
 *   then collapsible repository-grouped Workers with PR badges.
 * - Floating bottom dock: high-contrast "New worker" pill button on the left and circular Account avatar on the right.
 */
export function LeftSidebar({
  activeId,
  creatingWorker,
  onSelect,
  onNewWorker,
  onSearch,
  onClose,
}: {
  activeId?: string;
  creatingWorker?: boolean;
  onSelect: (id: string) => void;
  onNewWorker: (repo?: string) => void;
  onNewDork?: () => void;
  onSearch: () => void;
  onClose: () => void;
}) {
  const client = useOptionalDorksClient();
  return client ? (
    <WorkspaceExtras>
      {(login, automations) => (
        <SidebarContent
          login={login}
          automations={automations}
          activeId={activeId}
          creatingWorker={creatingWorker}
          onSelect={onSelect}
          onNewWorker={onNewWorker}
          onSearch={onSearch}
          onClose={onClose}
        />
      )}
    </WorkspaceExtras>
  ) : (
    <SidebarContent login={null} automations={false} activeId={activeId} creatingWorker={creatingWorker} onSelect={onSelect} onNewWorker={onNewWorker} onSearch={onSearch} onClose={onClose} />
  );
}

function SidebarContent({
  login,
  automations,
  activeId,
  creatingWorker,
  onSelect,
  onNewWorker,
  onSearch,
  onClose,
}: {
  login: string | null;
  automations: boolean;
  activeId?: string;
  creatingWorker?: boolean;
  onSelect: (id: string) => void;
  onNewWorker: (repo?: string) => void;
  onSearch: () => void;
  onClose: () => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  const router = useRouter();
  const { top, bottom } = useSafeAreaInsets();
  const all = useDorks(false);

  const sections = useMemo(() => {
    const live = (all ?? []).filter((d) => !d.archived);
    const nerdIds = new Set(live.filter((d) => isDork(d)).map((d) => d.id));
    const standalone = live.filter((d) => !isDork(d) && !(d.parentId && nerdIds.has(d.parentId))).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return repoSections(standalone);
  }, [all]);

  const openRoute = (path: "/builds" | "/customize" | "/automations" | "/account") => {
    onClose();
    router.push(path);
  };

  const bottomPad = Math.max(bottom, 16);
  const topFadeHeight = top + HEADER + 28;
  const dockHeight = 48 + bottomPad + 28;

  return (
    <View style={[s.root, { backgroundColor: c.shell }]}>
      <ScrollView
        style={s.scroll}
        contentContainerStyle={[s.scrollContent, { paddingTop: top + HEADER + 8, paddingBottom: dockHeight }]}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        keyboardShouldPersistTaps="handled"
      >
        {/* Desktop-matched pages: Builds, Plugins, Automations */}
        <View style={s.topBlock}>
          <NavRow label="Builds" icon={<Icon icon={Box} size={22} color={c.text} />} onPress={() => openRoute("/builds")} />
          <NavRow label="Plugins" icon={<Icon icon={Blocks} size={22} color={c.text} />} onPress={() => openRoute("/customize")} />
          {automations && <NavRow label="Automations" icon={<Icon icon={Clock} size={22} color={c.text} />} onPress={() => openRoute("/automations")} />}
        </View>

        {/* Workers grouped by repository — section title acts as the divider */}
        {sections.map((section) => (
          <View key={section.key} style={s.repoBlock}>
            <Text numberOfLines={1} style={[s.sectionLabel, { color: c.muted }]}>
              {section.label}
            </Text>
            <View style={s.list}>
              {section.list.map((chat) => (
                <ChatRow
                  key={chat.id}
                  chat={chat}
                  dorkRow={false}
                  active={chat.id === activeId}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelect(chat.id);
                    onClose();
                  }}
                />
              ))}
            </View>
          </View>
        ))}
      </ScrollView>

      {/* Top blur + gradient fade sits UNDER the Dorks title and top buttons */}
      <View pointerEvents="none" style={[s.topFade, { height: topFadeHeight }]}>
        <BlurView tint={dark ? "systemChromeMaterialDark" : "systemChromeMaterialLight"} intensity={24} style={[s.topBlur, { height: top + HEADER }]} />
        <Svg width="100%" height={topFadeHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            <LinearGradient id="sidebarTopFade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={c.shell} stopOpacity={1} />
              <Stop offset="62%" stopColor={c.shell} stopOpacity={0.92} />
              <Stop offset="100%" stopColor={c.shell} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height={topFadeHeight} fill="url(#sidebarTopFade)" />
        </Svg>
      </View>

      {/* Top bar aligned with the island header (60pt): plain "Dorks" title + avatar + joined Search / Close pill */}
      <View pointerEvents="box-none" style={[s.headerWrap, { paddingTop: top }]}>
        <View style={s.header}>
          <Text numberOfLines={1} style={[s.orgName, { color: c.text }]}>
            Dorks
          </Text>
          <View style={s.headerRight}>
            <PressableScale accessibilityLabel="Account and settings" hitSlop={6} onPress={() => openRoute("/account")} style={[s.avatarBtn, { backgroundColor: c.headerButtonBg }]}>
              <OrgMark org={undefined} login={login} size={36} />
            </PressableScale>
            <TopActionGroup
              onSearch={() => {
                onClose();
                onSearch();
              }}
              onClose={onClose}
            />
          </View>
        </View>
      </View>

      {/* Bottom fade sits UNDER the composer pill */}
      <View pointerEvents="none" style={[s.bottomFade, { height: dockHeight }]}>
        <Svg width="100%" height={dockHeight} style={StyleSheet.absoluteFill}>
          <Defs>
            <LinearGradient id="sidebarBottomFade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={c.shell} stopOpacity={0} />
              <Stop offset="45%" stopColor={c.shell} stopOpacity={0.92} />
              <Stop offset="100%" stopColor={c.shell} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect width="100%" height={dockHeight} fill="url(#sidebarBottomFade)" />
        </Svg>
      </View>

      {/* Bottom dock: composer pill only */}
      <View pointerEvents="box-none" style={[s.dock, { paddingBottom: bottomPad }]}>
        <PressableScale
          accessibilityLabel="New worker"
          accessibilityState={{ selected: !!creatingWorker }}
          onPress={() => {
            void Haptics.selectionAsync();
            onNewWorker();
          }}
          containerStyle={s.composerPillWrap}
          style={s.composerPillOuter}
        >
          {LIQUID ? (
            <GlassSurface interactive style={[s.composerPill, { borderColor: c.border }]}>
              <Text numberOfLines={1} style={[s.composerPlaceholder, { color: c.muted }]}>
                New worker…
              </Text>
              <View style={[s.composerPlus, { backgroundColor: c.selected }]}>
                <Icon icon={Plus} size={17} color={c.text} />
              </View>
            </GlassSurface>
          ) : (
            <View style={[s.composerPill, { backgroundColor: c.composerSurface, borderColor: c.border }]}>
              <Text numberOfLines={1} style={[s.composerPlaceholder, { color: c.muted }]}>
                New worker…
              </Text>
              <View style={[s.composerPlus, { backgroundColor: c.selected }]}>
                <Icon icon={Plus} size={17} color={c.text} />
              </View>
            </View>
          )}
        </PressableScale>
      </View>
    </View>
  );
}

function TopActionGroup({ onSearch, onClose }: { onSearch: () => void; onClose: () => void }) {
  const c = useColors();
  const inner = (
    <>
      <PressableScale accessibilityLabel="Search" hitSlop={6} onPress={onSearch} style={s.topGroupBtn}>
        <Icon icon={Search} size={19} color={c.text} />
      </PressableScale>
      <View style={[s.topGroupRule, { backgroundColor: c.hairline }]} />
      <PressableScale accessibilityLabel="Close sidebar" hitSlop={6} onPress={onClose} style={s.topGroupBtn}>
        <Icon icon={X} size={18} color={c.text} />
      </PressableScale>
    </>
  );
  if (LIQUID) {
    return (
      <GlassSurface interactive style={s.topGroup}>
        {inner}
      </GlassSurface>
    );
  }
  return <View style={[s.topGroup, { backgroundColor: c.headerButtonBg }]}>{inner}</View>;
}

function NavRow({ label, icon, muted, onPress }: { label: string; icon: React.ReactNode; muted?: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}>
      <View style={s.rowIcon}>{icon}</View>
      <Text numberOfLines={1} style={[s.rowLabel, { color: muted ? c.muted : c.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

function ChatRow({ chat, dorkRow, active, onPress }: { chat: Dork; dorkRow: boolean; active: boolean; onPress: () => void }) {
  const c = useColors();
  const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  const title = chat.title || (dorkRow ? "New dork" : "New worker");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [s.row, active && { backgroundColor: c.selected }, pressed && !active && { backgroundColor: c.fill }]}
    >
      <View style={s.rowIcon}>
        {chat.icon ? (
          <Text style={s.emoji}>{chat.icon}</Text>
        ) : dorkRow ? (
          <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={24} label="" />
        ) : (
          <DorkFace seed={faceSeedOf(chat)} state={state} size={22} label="" />
        )}
      </View>
      <Text numberOfLines={1} style={[s.rowLabel, { color: c.text }, active && s.rowActive]}>
        {title}
      </Text>
      {!dorkRow && <SidebarPrBadge chat={chat} />}
      {chat.unread && !active && <View style={[s.unreadDot, { backgroundColor: c.brand }]} />}
    </Pressable>
  );
}

function SidebarPrBadge({ chat }: { chat: Dork }) {
  const c = useColors();
  const prs: Partial<SessionPr>[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, number: Number(/\/pull\/(\d+)/.exec(chat.prUrl)?.[1]) || undefined, state: chat.prState }] : [];
  if (!prs.length) return null;
  const lead = prs.filter((p) => p.state === "open").pop() ?? prs[prs.length - 1];
  const color = prColor(c, lead.state);
  const conflict = prs.some((p) => p.state === "open" && p.conflict);
  const shipping = prs.some((p) => p.ship?.status === "watching");
  return (
    <View style={s.badge}>
      {conflict && <Icon icon={GitCompareArrows} size={12} color={c.closed} label="Merge conflicts" />}
      {prs.length === 1 && prs[0].number ? (
        <Text style={[s.badgeText, { color }]}>#{prs[0].number}</Text>
      ) : (
        <>
          <Text style={[s.badgeText, { color }]}>{prs.length}</Text>
          <PrIcon state={lead.state} size={12} />
        </>
      )}
      {shipping && <ActivityIndicator size="small" color={c.muted} style={s.shipping} />}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  topFade: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 1, overflow: "hidden" },
  topBlur: { position: "absolute", top: 0, left: 0, right: 0 },
  headerWrap: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 2 },
  // Exact 18pt left grid alignment across header, rows (8 + 10), and section headers (8 + 10).
  header: { height: HEADER, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 18, paddingRight: 14, gap: 10 },
  headerRight: { flexDirection: "row", alignItems: "center", gap: 8 },
  orgName: { flexShrink: 1, fontSize: 23, lineHeight: 28, fontWeight: "500", letterSpacing: -0.35 },
  topGroup: {
    height: HEADER_BUTTON,
    borderRadius: HEADER_BUTTON / 2,
    flexDirection: "row",
    alignItems: "center",
  },
  topGroupBtn: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    alignItems: "center",
    justifyContent: "center",
  },
  topGroupRule: { width: StyleSheet.hairlineWidth, height: 18 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 8 },
  topBlock: { gap: 2 },
  repoBlock: { marginTop: 26 },
  sectionLabel: { fontSize: 16, lineHeight: 21, fontWeight: "400", paddingHorizontal: 10, marginBottom: 12 },
  list: { gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 16, height: 48, paddingHorizontal: 10, borderRadius: 24, borderCurve: "continuous" },
  rowIcon: { width: 26, alignItems: "center", justifyContent: "center" },
  rowLabel: { flex: 1, minWidth: 0, fontSize: 17.5, lineHeight: 22, fontWeight: "400" },
  rowActive: { fontWeight: "500" },
  emoji: { fontSize: 19, lineHeight: 23 },
  badge: { flexDirection: "row", alignItems: "center", gap: 3 },
  badgeText: { fontSize: 13.5, fontVariant: ["tabular-nums"] },
  shipping: { transform: [{ scale: 0.7 }] },
  unreadDot: { width: 7, height: 7, borderRadius: 3.5 },
  bottomFade: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 1 },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 14,
    paddingTop: 10,
  },
  composerPillWrap: { flex: 1, minWidth: 0 },
  composerPillOuter: { width: "100%" },
  composerPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    height: 46,
    paddingLeft: 18,
    paddingRight: 5,
    borderRadius: 23,
    borderWidth: 1,
  },
  composerPlaceholder: { fontSize: 16, lineHeight: 21, fontWeight: "400" },
  composerPlus: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  avatarBtn: { width: HEADER_BUTTON, height: HEADER_BUTTON, borderRadius: HEADER_BUTTON / 2, alignItems: "center", justifyContent: "center" },
});
