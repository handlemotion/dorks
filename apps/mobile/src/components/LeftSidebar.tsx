import type { CloudOrg, Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useDorks, useOptionalDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ActionSheetIOS, ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DorkFace } from "@/components/DorkFace";
import { Glyph } from "@/components/Glass";
import { Icon, PrIcon } from "@/components/Icon";
import { ChevronDown, ChevronRight, Clock, GitCompareArrows, Plus, Puzzle, Search, Settings } from "@/components/icons";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import { dorkFaceState } from "@/lib/dorkState";
import { dorkPagesOf, faceSeedOf, isDork } from "@/lib/screenKind";
import { prColor, type as size, useColors } from "@/lib/theme";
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
 * Desktop-matched left sidebar (AppSidebar on phones): org switcher and search at the top,
 * primary nav (New dork, Plugins, Automations), collapsible Dorks list, collapsible repo-grouped
 * Workers list, and Account/Settings footer. Sits on the shell fill (`c.shell`) behind the White Island.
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
    // Standalone workers (matching desktop AppSidebar: a dork's workers live in its right-side Workers panel).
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

  const openRoute = (path: "/customize" | "/automations" | "/account" | "/settings") => {
    onClose();
    router.push(path);
  };

  return (
    <View style={[s.root, { backgroundColor: c.shell, paddingTop: top }]}>
      {/* Top bar: Org switcher + Search button */}
      <View style={s.header}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={org ? `Workspace ${workspaceName(org, user)}` : "Workspaces"}
          onPress={pickOrg}
          style={({ pressed }) => [s.orgButton, pressed && { backgroundColor: c.selected }]}
        >
          <OrgMark org={org} login={login} size={22} />
          <Text numberOfLines={1} style={[s.orgName, { color: c.text }]}>
            {org ? workspaceName(org, user) : user.name || user.email}
          </Text>
          {(orgs?.length ?? 0) > 1 && <Glyph symbol="chevron.down" icon={ChevronDown} size={11} color={c.muted} />}
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Search"
          onPress={() => {
            onClose();
            onSearch();
          }}
          hitSlop={6}
          style={({ pressed }) => [s.iconBtn, pressed && { backgroundColor: c.selected }]}
        >
          <Glyph symbol="magnifyingglass" icon={Search} size={16} color={c.muted} />
        </Pressable>
      </View>

      <ScrollView style={s.scroll} contentContainerStyle={s.scrollContent} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* App navigation (matching desktop AppSidebar: New worker first, then Plugins & Automations) */}
        <View style={s.navGroup}>
          <NavRow
            label="New worker"
            active={!!creatingWorker}
            icon={<Glyph symbol="plus" icon={Plus} size={15} color={c.muted} />}
            onPress={() => {
              void Haptics.selectionAsync();
              onClose();
              onNewWorker();
            }}
          />
          <NavRow label="Plugins" icon={<Glyph symbol="puzzlepiece.extension" icon={Puzzle} size={15} color={c.muted} />} onPress={() => openRoute("/customize")} />
          {automations && <NavRow label="Automations" icon={<Glyph symbol="clock.arrow.circlepath" icon={Clock} size={15} color={c.muted} />} onPress={() => openRoute("/automations")} />}
        </View>

        {/* Dorks (Nerds) section */}
        <SectionHeader
          label="Dorks"
          open={!collapsed.has("nerds")}
          onToggle={() => toggleGroup("nerds")}
          onAdd={() => {
            onClose();
            onNewDork();
          }}
          addLabel="New dork"
        />
        {!collapsed.has("nerds") && (
          <View style={s.list}>
            {nerds.length > 0 ? (
              nerds.map((dork) => (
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
              ))
            ) : (
              <NavRow
                label="New dork"
                muted
                icon={<Glyph symbol="plus" icon={Plus} size={15} color={c.subtle} />}
                onPress={() => {
                  onClose();
                  onNewDork();
                }}
              />
            )}
          </View>
        )}

        {/* Standalone workers grouped by repository */}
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

      {/* Footer: Account & Settings */}
      <View style={[s.footer, { borderTopColor: c.hairline, paddingBottom: Math.max(bottom, 12) }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Account and settings"
          onPress={() => openRoute("/account")}
          style={({ pressed }) => [s.accountRow, pressed && { backgroundColor: c.selected }]}
        >
          <OrgMark org={undefined} login={login} size={28} />
          <View style={s.accountText}>
            <Text numberOfLines={1} style={[s.accountName, { color: c.text }]}>
              {user.name || user.email}
            </Text>
            {user.name ? (
              <Text numberOfLines={1} style={[s.accountEmail, { color: c.muted }]}>
                {user.email}
              </Text>
            ) : null}
          </View>
          <Glyph symbol="gearshape" icon={Settings} size={16} color={c.muted} />
        </Pressable>
      </View>
    </View>
  );
}

function NavRow({ label, icon, muted, active, onPress }: { label: string; icon: React.ReactNode; muted?: boolean; active?: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [s.row, active && { backgroundColor: c.selected }, pressed && !active && { backgroundColor: c.selected }]}
    >
      <View style={s.rowIcon}>{icon}</View>
      <Text numberOfLines={1} style={[s.rowLabel, { color: muted ? c.muted : c.text }, active && s.rowActive]}>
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
          <Glyph symbol="chevron.right" icon={ChevronRight} size={10} color={c.subtle} />
        </View>
      </Pressable>
      {onAdd && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={addLabel ?? `Add ${label}`}
          onPress={onAdd}
          hitSlop={8}
          style={({ pressed }) => [s.sectionAdd, pressed && { backgroundColor: c.selected }]}
        >
          <Glyph symbol="plus" icon={Plus} size={14} color={c.muted} />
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
          <DorkFace fill="none" seed={faceSeedOf(chat)} state={state} size={18} label="" />
        ) : (
          <DorkFace seed={faceSeedOf(chat)} state={state} size={18} label="" />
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
      {conflict && <Icon icon={GitCompareArrows} size={11} color={c.closed} label="Merge conflicts" />}
      {prs.length === 1 && prs[0].number ? (
        <Text style={[s.badgeText, { color }]}>#{prs[0].number}</Text>
      ) : (
        <>
          <Text style={[s.badgeText, { color }]}>{prs.length}</Text>
          <PrIcon state={lead.state} size={11} />
        </>
      )}
      {shipping && <ActivityIndicator size="small" color={c.muted} style={s.shipping} />}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  header: { height: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 10, gap: 6 },
  orgButton: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, height: 34, paddingHorizontal: 8, borderRadius: 8 },
  orgName: { flexShrink: 1, fontSize: 14, fontWeight: "500" },
  iconBtn: { width: 34, height: 34, borderRadius: 8, alignItems: "center", justifyContent: "center" },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: 8, paddingBottom: 16 },
  navGroup: { gap: 2, marginBottom: 12 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 30, paddingLeft: 8, paddingRight: 2, marginTop: 4 },
  sectionTrigger: { flex: 1, flexDirection: "row", alignItems: "center", gap: 5, height: 30 },
  sectionLabel: { fontSize: 12, fontWeight: "500" },
  chevronOpen: { transform: [{ rotate: "90deg" }] },
  sectionAdd: { width: 28, height: 28, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  list: { gap: 2 },
  repoBlock: { marginTop: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 9, height: 38, paddingHorizontal: 8, borderRadius: 8 },
  rowIcon: { width: 22, alignItems: "center", justifyContent: "center" },
  rowLabel: { flex: 1, minWidth: 0, fontSize: size.ui - 1, lineHeight: 20, fontWeight: "400" },
  rowActive: { fontWeight: "500" },
  emoji: { fontSize: 15, lineHeight: 18 },
  badge: { flexDirection: "row", alignItems: "center", gap: 3 },
  badgeText: { fontSize: 12, fontVariant: ["tabular-nums"] },
  shipping: { transform: [{ scale: 0.65 }] },
  unreadDot: { width: 7, height: 7, borderRadius: 3.5 },
  footer: { borderTopWidth: StyleSheet.hairlineWidth, paddingHorizontal: 8, paddingTop: 8 },
  accountRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 8, paddingVertical: 8, borderRadius: 10 },
  accountText: { flex: 1, minWidth: 0 },
  accountName: { fontSize: 14, fontWeight: "500" },
  accountEmail: { fontSize: 12 },
});
