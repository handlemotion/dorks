import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useBuilds, useDorks, useOptionalDorksClient, useUsage } from "@dorks/client/react";
import { Button as SwiftButton, ContextMenu, Divider, Group, Host, RNHostView } from "@expo/ui/swift-ui";
import { accessibilityLabel, background, contentShape, onTapGesture, shapes } from "@expo/ui/swift-ui/modifiers";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useMemo } from "react";
import { ActivityIndicator, Alert, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { DorkFace } from "@/components/DorkFace";
import { GlassSurface, Glyph, LIQUID } from "@/components/Glass";
import { HEADER, HEADER_BUTTON, PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { Blocks, Box, Clock, Gauge, GitCompareArrows, Plus, Search, X } from "@/components/icons";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import type { MainPage } from "@/components/PagePrimitives";
import { ShimmerTitle } from "@/components/ShimmerTitle";
import { dorkFaceState, isChatWorking } from "@/lib/dorkState";
import { faceSeedOf, isDork } from "@/lib/screenKind";
import { prColor, useColors, useIsDark } from "@/lib/theme";
import { usageSummaryStats } from "@/widgets/usageSnapshot";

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
  activePage,
  creatingWorker,
  open = true,
  onSelect,
  onSelectPage,
  onNewWorker,
  onArchive,
  onRename,
  onDelete,
  onSearch,
  onClose,
}: {
  activeId?: string;
  activePage?: MainPage | null;
  creatingWorker?: boolean;
  open?: boolean;
  onSelect: (id: string) => void;
  onSelectPage: (page: MainPage) => void;
  onNewWorker: (repo?: string) => void;
  onNewDork?: () => void;
  onArchive?: (chat: Dork) => void;
  onRename?: (chat: Dork, title: string) => void;
  onDelete?: (chat: Dork) => void;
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
          activePage={activePage}
          creatingWorker={creatingWorker}
          open={open}
          onSelect={onSelect}
          onSelectPage={onSelectPage}
          onNewWorker={onNewWorker}
          onArchive={onArchive}
          onRename={onRename}
          onDelete={onDelete}
          onSearch={onSearch}
          onClose={onClose}
        />
      )}
    </WorkspaceExtras>
  ) : (
    <SidebarContent
      login={null}
      automations={false}
      activeId={activeId}
      activePage={activePage}
      creatingWorker={creatingWorker}
      open={open}
      onSelect={onSelect}
      onSelectPage={onSelectPage}
      onNewWorker={onNewWorker}
      onArchive={onArchive}
      onRename={onRename}
      onDelete={onDelete}
      onSearch={onSearch}
      onClose={onClose}
    />
  );
}

function SidebarContent({
  login,
  automations,
  activeId,
  activePage,
  creatingWorker,
  open,
  onSelect,
  onSelectPage,
  onNewWorker,
  onArchive,
  onRename,
  onDelete,
  onSearch,
  onClose,
}: {
  login: string | null;
  automations: boolean;
  activeId?: string;
  activePage?: MainPage | null;
  creatingWorker?: boolean;
  open: boolean;
  onSelect: (id: string) => void;
  onSelectPage: (page: MainPage) => void;
  onNewWorker: (repo?: string) => void;
  onArchive?: (chat: Dork) => void;
  onRename?: (chat: Dork, title: string) => void;
  onDelete?: (chat: Dork) => void;
  onSearch: () => void;
  onClose: () => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  const router = useRouter();
  const { top, bottom } = useSafeAreaInsets();
  const client = useOptionalDorksClient();
  const all = useDorks(false);
  const builds = useBuilds();

  const buildAttentionCount = useMemo(() => (builds ?? []).reduce((n, b) => n + b.drafts.filter((d) => d.status === "submitted").length + b.vars.filter((v) => v.requested).length, 0), [builds]);

  const sections = useMemo(() => {
    const live = (all ?? []).filter((d) => !d.archived);
    const nerdIds = new Set(live.filter((d) => isDork(d)).map((d) => d.id));
    const standalone = live.filter((d) => !isDork(d) && !(d.parentId && nerdIds.has(d.parentId))).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return repoSections(standalone);
  }, [all]);

  const openAccount = () => {
    onClose();
    router.push("/account");
  };

  const openUsage = () => {
    void Haptics.selectionAsync();
    onClose();
    router.push("/usage");
  };

  const pickPage = (page: MainPage) => {
    void Haptics.selectionAsync();
    onSelectPage(page);
  };

  const bottomPad = Math.max(bottom, 16);
  const topFadeHeight = top + HEADER + 34;
  const dockHeight = 48 + bottomPad + 28;

  return (
    <View style={[s.root, { backgroundColor: c.shell }]}>
      <ScrollView
        style={s.scroll}
        contentContainerStyle={[s.scrollContent, { paddingTop: top + HEADER, paddingBottom: dockHeight }]}
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical
        keyboardShouldPersistTaps="handled"
      >
        {/* Main center-island pages: Builds, Plugins, Automations */}
        <View style={s.topBlock}>
          <NavRow label="Builds" active={activePage === "builds"} count={buildAttentionCount} icon={<Icon icon={Box} size={22} color={c.text} />} onPress={() => pickPage("builds")} />
          <NavRow label="Plugins" active={activePage === "plugins"} icon={<Icon icon={Blocks} size={22} color={c.text} />} onPress={() => pickPage("plugins")} />
          {automations && <NavRow label="Automations" active={activePage === "automations"} icon={<Icon icon={Clock} size={22} color={c.text} />} onPress={() => pickPage("automations")} />}
        </View>

        {/* Workers grouped by repository — section title matches link row height (44pt) */}
        {sections.map((section) => (
          <View key={section.key} style={s.repoBlock}>
            <View style={s.sectionRow}>
              <Text numberOfLines={1} style={[s.sectionLabel, { color: c.muted }]}>
                {section.label}
              </Text>
            </View>
            <View style={s.list}>
              {section.list.map((chat) => (
                <ChatRow
                  key={chat.id}
                  chat={chat}
                  dorkRow={false}
                  active={chat.id === activeId}
                  visible={open}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelect(chat.id);
                    onClose();
                  }}
                  onMarkDone={
                    onArchive
                      ? () => {
                          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                          onArchive(chat);
                        }
                      : undefined
                  }
                  onRename={
                    onRename
                      ? () =>
                          promptRename(chat.title ?? "", (next) => {
                            if (next !== chat.title) onRename(chat, next);
                          })
                      : undefined
                  }
                  onMarkRead={
                    chat.unread && client
                      ? () => {
                          void Haptics.selectionAsync();
                          void client.actions.markRead(chat.id).catch((e: unknown) => {
                            Alert.alert("Could not mark as read", e instanceof Error ? e.message : String(e));
                          });
                        }
                      : undefined
                  }
                  onStop={
                    chat.state === "working" && client
                      ? () => {
                          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                          void client.actions.interrupt(chat.id).catch((e: unknown) => {
                            Alert.alert("Could not stop worker", e instanceof Error ? e.message : String(e));
                          });
                        }
                      : undefined
                  }
                  onDelete={
                    onDelete
                      ? () =>
                          Alert.alert("Delete chat?", `Delete "${chat.title || "New worker"}" permanently?`, [
                            { text: "Cancel", style: "cancel" },
                            {
                              text: "Delete",
                              style: "destructive",
                              onPress: () => {
                                void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
                                onDelete(chat);
                              },
                            },
                          ])
                      : undefined
                  }
                />
              ))}
            </View>
          </View>
        ))}
      </ScrollView>

      {/* Top blur + gradient fade sits UNDER the Dorks title and top buttons */}
      <View pointerEvents="none" style={[s.topFade, { height: topFadeHeight }]}>
        <BlurView tint={dark ? "systemChromeMaterialDark" : "systemChromeMaterialLight"} intensity={24} style={[s.topBlur, { height: top + HEADER + 4 }]} />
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

      {/* Top bar aligned with the island header (60pt): plain "Dorks" title + joined Search / Close pill */}
      <View pointerEvents="box-none" style={[s.headerWrap, { paddingTop: top }]}>
        <View style={s.header}>
          <Text numberOfLines={1} style={[s.orgName, { color: c.text }]}>
            Dorks
          </Text>
          <TopActionGroup
            onSearch={() => {
              onClose();
              onSearch();
            }}
            onClose={onClose}
          />
        </View>
      </View>

      {/* Bottom fade sits UNDER the bottom controls */}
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

      {/* Bottom dock: user pfp + Usage button on the left, Liquid Glass "+ New" button on the right */}
      <View pointerEvents="box-none" style={[s.dock, { paddingBottom: bottomPad }]}>
        <View style={s.dockLeft}>
          <PressableScale accessibilityLabel="Account and settings" hitSlop={6} onPress={openAccount} style={[s.avatarBtn, { backgroundColor: c.headerButtonBg }]}>
            <OrgMark org={undefined} login={login} size={38} />
          </PressableScale>
          {client ? <UsageDockButton onPress={openUsage} /> : null}
        </View>

        <PressableScale
          accessibilityLabel="New worker"
          accessibilityState={{ selected: !!creatingWorker }}
          onPress={() => {
            void Haptics.selectionAsync();
            onNewWorker();
          }}
        >
          {LIQUID ? (
            <GlassSurface interactive tintColor="#1BC859" style={s.newBtn}>
              <Icon icon={Plus} size={20} color="#ffffff" />
              <Text style={s.newBtnText}>New</Text>
            </GlassSurface>
          ) : (
            <View style={[s.newBtn, { backgroundColor: "#1BC859" }]}>
              <Icon icon={Plus} size={20} color="#ffffff" />
              <Text style={s.newBtnText}>New</Text>
            </View>
          )}
        </PressableScale>
      </View>
    </View>
  );
}

function UsageDockButton({ onPress }: { onPress: () => void }) {
  const c = useColors();
  const usage = useUsage();
  const { tightestLeft, hasAlert } = usageSummaryStats(usage);
  const label = tightestLeft !== undefined ? `Usage, ${tightestLeft}% left` : "Usage";
  const content = (
    <>
      <Glyph symbol="gauge.with.dots.needle.33percent" icon={Gauge} size={18} color={c.text} />
      {hasAlert && <View style={[s.usageAlertDot, { backgroundColor: c.danger, borderColor: c.shell }]} />}
    </>
  );
  return (
    <PressableScale accessibilityLabel={label} hitSlop={6} onPress={onPress}>
      {LIQUID ? (
        <GlassSurface interactive style={s.usageBtn}>
          {content}
        </GlassSurface>
      ) : (
        <View style={[s.usageBtn, { backgroundColor: c.headerButtonBg }]}>{content}</View>
      )}
    </PressableScale>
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

function NavRow({ label, icon, active, count, muted, onPress }: { label: string; icon: React.ReactNode; active?: boolean; count?: number; muted?: boolean; onPress: () => void }) {
  const c = useColors();
  const dark = useIsDark();
  const activeBg = dark ? "#1a1a1a" : "#e0e1e0";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={active ? { selected: true } : undefined}
      onPress={onPress}
      style={({ pressed }) => [s.row, active && { backgroundColor: activeBg }, pressed && !active && { backgroundColor: c.selected }]}
    >
      <View style={s.rowIcon}>{icon}</View>
      <Text numberOfLines={1} style={[s.rowLabel, { color: muted ? c.muted : active ? c.text : dark ? "#c8c8c8" : "#3a3a3a" }]}>
        {label}
      </Text>
      {count !== undefined && count > 0 ? (
        <View style={[s.navCount, { backgroundColor: c.brand }]}>
          <Text style={s.navCountText}>{count}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function promptRename(current: string, then: (title: string) => void) {
  if (Platform.OS === "ios") {
    Alert.prompt(
      "Rename",
      undefined,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Save", isPreferred: true, onPress: (v?: string) => v?.trim() && then(v.trim()) },
      ],
      "plain-text",
      current,
    );
    return;
  }
  const next = globalThis.prompt?.("Rename", current)?.trim();
  if (next) then(next);
}

function leadPrUrlOf(chat: Dork): string | undefined {
  const prs: Partial<SessionPr>[] = chat.prs?.length ? chat.prs : chat.prUrl ? [{ url: chat.prUrl, state: chat.prState }] : [];
  const withUrl = prs.filter((p): p is Partial<SessionPr> & { url: string } => !!p.url);
  return (withUrl.filter((p) => p.state === "open").pop() ?? withUrl[withUrl.length - 1])?.url;
}

type ChatRowActions = {
  onMarkDone?: () => void;
  onRename?: () => void;
  onMarkRead?: () => void;
  onStop?: () => void;
  leadPrUrl?: string;
  onDelete?: () => void;
};

function ChatRowMenu({ title, backgroundColor, onPress, actions, children }: { title: string; backgroundColor: string; onPress: () => void; actions: ChatRowActions; children: React.ReactElement }) {
  const { onMarkDone, onRename, onMarkRead, onStop, leadPrUrl, onDelete } = actions;
  const pill = shapes.roundedRectangle({ cornerRadius: 22, roundedCornerStyle: "continuous" });
  return (
    <Host style={s.rowHost}>
      <ContextMenu>
        <ContextMenu.Trigger>
          <Group modifiers={[background(backgroundColor, pill), contentShape(pill, ["interaction", "contextMenuPreview"]), accessibilityLabel(title), onTapGesture(onPress)]}>
            <RNHostView>{children}</RNHostView>
          </Group>
        </ContextMenu.Trigger>
        <ContextMenu.Items>
          {onMarkDone && <SwiftButton label="Mark done" systemImage="checkmark.circle" onPress={onMarkDone} />}
          {onRename && <SwiftButton label="Rename" systemImage="pencil" onPress={onRename} />}
          {onMarkRead && <SwiftButton label="Mark as read" systemImage="envelope.open" onPress={onMarkRead} />}
          {onStop && <SwiftButton label="Stop worker" systemImage="stop.circle" onPress={onStop} />}
          {leadPrUrl && <SwiftButton label="Open pull request" systemImage="arrow.up.right.square" onPress={() => void Linking.openURL(leadPrUrl)} />}
          {onDelete && <Divider />}
          {onDelete && <SwiftButton label="Delete" systemImage="trash" role="destructive" onPress={onDelete} />}
        </ContextMenu.Items>
      </ContextMenu>
    </Host>
  );
}

function ChatRow({
  chat,
  dorkRow,
  active,
  visible,
  onPress,
  onMarkDone,
  onRename,
  onMarkRead,
  onStop,
  onDelete,
}: {
  chat: Dork;
  dorkRow: boolean;
  active: boolean;
  visible: boolean;
  onPress: () => void;
  onMarkDone?: () => void;
  onRename?: () => void;
  onMarkRead?: () => void;
  onStop?: () => void;
  onDelete?: () => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  const state = dorkFaceState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  const working = isChatWorking(chat);
  const title = chat.title || (dorkRow ? "New dork" : "New worker");
  const veilRgb = dark ? (active ? "26,26,26" : "0,0,0") : active ? "224,225,224" : "241,242,241";
  const leadPrUrl = leadPrUrlOf(chat);
  const labelColor = active ? c.text : dark ? "#c8c8c8" : "#3a3a3a";
  const content = (
    <>
      <View style={s.rowIcon}>
        {chat.icon ? (
          <Text style={s.emoji}>{chat.icon}</Text>
        ) : dorkRow ? (
          <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={24} label="" />
        ) : (
          <DorkFace seed={faceSeedOf(chat)} state={state} size={22} label="" />
        )}
      </View>
      <ShimmerTitle id={chat.id} text={title} working={working} veilRgb={veilRgb} visible={visible} style={[s.rowLabel, { color: labelColor }]} />
      {!dorkRow && <SidebarPrBadge chat={chat} />}
      {chat.unread && !active && <View style={[s.unreadDot, { backgroundColor: c.brand }]} />}
    </>
  );

  const actions: ChatRowActions = { onMarkDone, onRename, onMarkRead, onStop, leadPrUrl, onDelete };
  if (Platform.OS === "ios" && Object.values(actions).some(Boolean)) {
    // Opaque pill fill keeps the lifted context-menu row bright above the dim instead of letting the backdrop and platter shadow bleed through.
    // Handling tap in SwiftUI (with pointerEvents="none" on the hosted RN row) prevents Pressable from also opening the chat on long-press.
    const rowBg = active ? (dark ? "#1a1a1a" : "#e0e1e0") : c.shell;
    return (
      <ChatRowMenu title={title} backgroundColor={rowBg} onPress={onPress} actions={actions}>
        <View pointerEvents="none" style={[s.row, { backgroundColor: rowBg }]}>
          {content}
        </View>
      </ChatRowMenu>
    );
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [s.row, active && { backgroundColor: c.selected }, pressed && !active && { backgroundColor: c.fill }]}
    >
      {content}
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
  topBlock: { gap: 0 },
  repoBlock: { marginTop: 8 },
  sectionRow: { height: 44, justifyContent: "center", paddingHorizontal: 10 },
  sectionLabel: { fontSize: 16, lineHeight: 21, fontWeight: "400" },
  list: { gap: 1 },
  rowHost: { width: "100%", height: 44 },
  row: { flex: 1, flexDirection: "row", alignItems: "center", gap: 11, height: 44, paddingHorizontal: 10, borderRadius: 22, borderCurve: "continuous" },
  rowIcon: { width: 24, alignItems: "center", justifyContent: "center" },
  rowLabel: { flex: 1, minWidth: 0, fontSize: 17.5, lineHeight: 22, fontWeight: "400" },
  emoji: { fontSize: 19, lineHeight: 23 },
  badge: { flexDirection: "row", alignItems: "center", gap: 3 },
  badgeText: { fontSize: 13.5, fontVariant: ["tabular-nums"] },
  shipping: { transform: [{ scale: 0.7 }] },
  unreadDot: { width: 7, height: 7, borderRadius: 3.5 },
  navCount: { minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: "center", justifyContent: "center" },
  navCountText: { fontSize: 12, fontWeight: "500", color: "#ffffff", fontVariant: ["tabular-nums"] },
  bottomFade: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 1 },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 2,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  dockLeft: { flexDirection: "row", alignItems: "center", gap: 8 },
  usageBtn: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    borderRadius: HEADER_BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  usageAlertDot: {
    position: "absolute",
    top: 8,
    right: 8,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  newBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    height: HEADER_BUTTON,
    paddingHorizontal: 14,
    borderRadius: HEADER_BUTTON / 2,
    overflow: "hidden",
  },
  newBtnText: { fontSize: 16, lineHeight: 20, fontWeight: "500", color: "#ffffff" },
  avatarBtn: { width: HEADER_BUTTON, height: HEADER_BUTTON, borderRadius: HEADER_BUTTON / 2, alignItems: "center", justifyContent: "center" },
});
