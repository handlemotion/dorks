import type { CloudOrg, Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks, useOptionalDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActionSheetIOS, ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { HEADER, HeaderButton, PressableScale } from "@/components/HeaderChrome";
import { Icon, PrIcon } from "@/components/Icon";
import { ChevronDown, ChevronRight, Clock, GitCompareArrows, Plus, Puzzle, Search } from "@/components/icons";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import { dorkFaceState } from "@/lib/dorkState";
import { dorkPagesOf, faceSeedOf, isDork } from "@/lib/screenKind";
import { prColor, useColors } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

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
  onNewDork,
  onSearch,
  onClose,
}: {
  activeId?: string;
  creatingWorker?: boolean;
  onSelect: (id: string) => void;
  onNewWorker: (repo?: string) => void;
  onNewDork: () => void;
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
          onNewDork={onNewDork}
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
      creatingWorker={creatingWorker}
      onSelect={onSelect}
      onNewWorker={onNewWorker}
      onNewDork={onNewDork}
      onSearch={onSearch}
      onClose={onClose}
    />
  );
}

function SidebarContent({
  login,
  automations,
  activeId,
  creatingWorker,
  onSelect,
  onNewWorker,
  onNewDork,
  onSearch,
  onClose,
}: {
  login: string | null;
  automations: boolean;
  activeId?: string;
  creatingWorker?: boolean;
  onSelect: (id: string) => void;
  onNewWorker: (repo?: string) => void;
  onNewDork: () => void;
  onSearch: () => void;
  onClose: () => void;
}) {
  const c = useColors();
  const router = useRouter();
  const { top, bottom } = useSafeAreaInsets();
  const { org, orgs, user, select: selectOrg } = useWorkspace();
  const all = useDorks(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const { nerds, sections } = useMemo(() => {
    const live = (all ?? []).filter((d) => !d.archived);
    const nerdsList = dorkPagesOf(live);
    const nerdIds = new Set(nerdsList.map((d) => d.id));
    const standalone = live.filter((d) => !isDork(d) && !(d.parentId && nerdIds.has(d.parentId))).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    return { nerds: nerdsList, sections: repoSections(standalone) };
  }, [all]);

  const toggleGroup = (key: string) => {
    void Haptics.selectionAsync();
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const pickOrg = () => {
    const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
    if (sorted.length <= 1) {
      onClose();
      router.push("/account");
      return;
    }
    if (Platform.OS === "ios") {
      const labels = sorted.map((o) => `${workspaceName(o, user)}${o.id === org?.id ? " ✓" : ""}`);
      ActionSheetIOS.showActionSheetWithOptions({ title: "Workspaces", options: [...labels, "Cancel"], cancelButtonIndex: labels.length }, (idx) => {
        const picked: CloudOrg | undefined = sorted[idx];
        if (picked && picked.id !== org?.id) {
          void Haptics.selectionAsync();
          selectOrg(picked.id);
        }
      });
      return;
    }
    onClose();
    router.push("/account");
  };

  const openRoute = (path: "/customize" | "/automations" | "/account") => {
    onClose();
    router.push(path);
  };

  const bottomPad = Math.max(bottom, 16);
  const dockHeight = 48 + bottomPad + 24;

  return (
    <View style={[s.root, { backgroundColor: c.shell, paddingTop: top }]}>
      {/* Top bar aligned with the island header (60pt): workspace title + circular Search button */}
      <View style={s.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={org ? `Workspace ${workspaceName(org, user)}` : "Workspaces"}
          onPress={pickOrg}
          style={({ pressed }) => [s.orgButton, pressed && { opacity: 0.7 }]}
        >
          <Text numberOfLines={1} style={[s.orgName, { color: c.text }]}>
            {org ? workspaceName(org, user) : "Dorks"}
          </Text>
          {(orgs?.length ?? 0) > 1 && <Icon icon={ChevronDown} size={15} color={c.muted} />}
        </Pressable>
        <HeaderButton
          label="Search"
          onPress={() => {
            onClose();
            onSearch();
          }}
        >
          <Icon icon={Search} size={19} color={c.text} />
        </HeaderButton>
      </View>

      <ScrollView style={s.scroll} contentContainerStyle={[s.scrollContent, { paddingBottom: dockHeight }]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Dorks (top-level nerds) */}
        <View style={s.topBlock}>
          {nerds.map((dork) => (
            <ChatRow
              key={dork.id}
              chat={dork}
              dorkRow
              active={dork.id === activeId}
              onPress={() => {
                void Haptics.selectionAsync();
                onSelect(dork.id);
                onClose();
              }}
            />
          ))}
          <NavRow
            label="New dork"
            muted
            icon={<Icon icon={Plus} size={19} color={c.muted} />}
            onPress={() => {
              void Haptics.selectionAsync();
              onClose();
              onNewDork();
            }}
          />
          <NavRow label="Plugins" icon={<Icon icon={Puzzle} size={19} color={c.text} />} onPress={() => openRoute("/customize")} />
          {automations && <NavRow label="Automations" icon={<Icon icon={Clock} size={19} color={c.text} />} onPress={() => openRoute("/automations")} />}
        </View>

        {/* Quiet divider separating top nav & dorks from repository workers */}
        {sections.length > 0 && <View style={[s.divider, { backgroundColor: c.hairline }]} />}

        {/* Workers grouped by repository */}
        {sections.map((section) => {
          const isOpen = !collapsed.has(section.key);
          return (
            <View key={section.key} style={s.repoBlock}>
              <SectionHeader
                label={section.label}
                open={isOpen}
                onToggle={() => toggleGroup(section.key)}
                onAdd={
                  section.repo
                    ? () => {
                        void Haptics.selectionAsync();
                        onClose();
                        onNewWorker(section.repo);
                      }
                    : undefined
                }
                addLabel={section.repo ? `New worker in ${section.repo}` : undefined}
              />
              {isOpen && (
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
              )}
            </View>
          );
        })}
      </ScrollView>

      {/* Bottom dock: prominent "New worker" pill + circular Account avatar */}
      <View pointerEvents="box-none" style={[s.dock, { paddingBottom: bottomPad, backgroundColor: c.shell }]}>
        <PressableScale
          accessibilityLabel="New worker"
          accessibilityState={{ selected: !!creatingWorker }}
          onPress={() => {
            void Haptics.selectionAsync();
            onClose();
            onNewWorker();
          }}
          style={[s.newWorkerPill, { backgroundColor: c.text }]}
        >
          <Icon icon={Plus} size={18} color={c.island} />
          <Text style={[s.newWorkerLabel, { color: c.island }]}>New worker</Text>
        </PressableScale>

        <PressableScale accessibilityLabel="Account and settings" hitSlop={6} onPress={() => openRoute("/account")} style={[s.avatarBtn, { backgroundColor: c.headerButtonBg }]}>
          <OrgMark org={undefined} login={login} size={38} />
        </PressableScale>
      </View>
    </View>
  );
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

function SectionHeader({ label, open, onToggle, onAdd, addLabel }: { label: string; open: boolean; onToggle: () => void; onAdd?: () => void; addLabel?: string }) {
  const c = useColors();
  return (
    <View style={s.sectionHeader}>
      <Pressable accessibilityRole="button" onPress={onToggle} style={s.sectionTrigger}>
        <Text numberOfLines={1} style={[s.sectionLabel, { color: c.muted }]}>
          {label}
        </Text>
        <View style={open ? s.chevronOpen : undefined}>
          <Icon icon={ChevronRight} size={12} color={c.subtle} />
        </View>
      </Pressable>
      {onAdd && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={addLabel ?? `Add ${label}`}
          onPress={onAdd}
          hitSlop={10}
          style={({ pressed }) => [s.sectionAdd, pressed && { backgroundColor: c.selected }]}
        >
          <Icon icon={Plus} size={16} color={c.muted} />
        </Pressable>
      )}
    </View>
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
          <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={22} label="" />
        ) : (
          <DorkFace seed={faceSeedOf(chat)} state={state} size={20} label="" />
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
  // Exact 18pt left grid alignment across header, rows (10 + 8), section headers (10 + 8), divider (10 + 8), and bottom dock (18).
  header: { height: HEADER, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingLeft: 18, paddingRight: 14, gap: 10 },
  orgButton: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 6, height: 44 },
  orgName: { flexShrink: 1, fontSize: 22, lineHeight: 27, fontWeight: "500", letterSpacing: -0.35 },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 10, paddingTop: 2 },
  topBlock: { gap: 1 },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: 8, marginVertical: 12 },
  repoBlock: { marginBottom: 8 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 30, paddingLeft: 8, paddingRight: 2 },
  sectionTrigger: { flex: 1, flexDirection: "row", alignItems: "center", gap: 5, height: 30 },
  sectionLabel: { fontSize: 13, fontWeight: "500" },
  chevronOpen: { transform: [{ rotate: "90deg" }] },
  sectionAdd: { width: 30, height: 30, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  list: { gap: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, height: 40, paddingHorizontal: 8, borderRadius: 10, borderCurve: "continuous" },
  rowIcon: { width: 22, alignItems: "center", justifyContent: "center" },
  rowLabel: { flex: 1, minWidth: 0, fontSize: 16.5, lineHeight: 21, fontWeight: "400" },
  rowActive: { fontWeight: "500" },
  emoji: { fontSize: 17, lineHeight: 21 },
  badge: { flexDirection: "row", alignItems: "center", gap: 3 },
  badgeText: { fontSize: 13, fontVariant: ["tabular-nums"] },
  shipping: { transform: [{ scale: 0.7 }] },
  unreadDot: { width: 7, height: 7, borderRadius: 3.5 },
  dock: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 18,
    paddingTop: 10,
  },
  newWorkerPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 44,
    paddingHorizontal: 18,
    borderRadius: 22,
  },
  newWorkerLabel: { fontSize: 15.5, lineHeight: 20, fontWeight: "500" },
  avatarBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
});
