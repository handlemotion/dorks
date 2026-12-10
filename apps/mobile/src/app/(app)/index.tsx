import type { Dork } from "@dorks/client";
import type { SessionPr } from "@dorks/shared";
import { useAutomations, useBuilds, useDorks, useDorksClient } from "@dorks/client/react";
import { type Href, useRouter } from "expo-router";
import Blocks from "lucide-react-native/icons/blocks";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ClockFading from "lucide-react-native/icons/clock-fading";
import GitCompareArrows from "lucide-react-native/icons/git-compare-arrows";
import Laptop from "lucide-react-native/icons/laptop";
import Plus from "lucide-react-native/icons/plus";
import Settings from "lucide-react-native/icons/settings";
import { memo, useCallback, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, SectionList, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatRowsSkeleton } from "@/components/Bones";
import { ChatPage } from "@/components/ChatPage";
import { NewChatComposer, type NewChatPreset } from "@/components/NewChatComposer";
import { DorkIcon, dorkIconState } from "@/components/DorkIcon";
import { Icon, PrIcon, type LucideIcon } from "@/components/Icon";
import { OrgSwitcher } from "@/components/OrgSwitcher";
import { SwipeToArchive } from "@/components/SwipeToArchive";
import { DorkRow } from "@/components/DorkRow";
import { isDork } from "@/lib/screenKind";
import { prColor, radius, type as size, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

// The home page is the desktop sidebar on a phone (apps/web/src/components/AppSidebar.tsx): where you work and the app's pages, then
// the dorks as a messaging inbox (each with its face, name, last message and time, as in Messages), then the code sessions grouped by
// build or repository, with the composer that starts a new chat at the bottom. A chat opens as its own page, pushed on top.

const DORKS = "dorks";

type Section = { key: string; label: string; local?: boolean; add?: { repo?: string; buildId?: string }; data: Dork[] };

const nameOf = (repo: string) => repo.slice(repo.indexOf("/") + 1);

/** A chat's repository, or "" for none: a chat with no repository (a nerd) can come with `repo: null`. */
const repoOf = (chat: Dork) => chat.repo || "";

/** Builds first (by name), then repositories (by name, cloud before this Mac), Other last; the desktop's order. */
function sections(chats: Dork[], builds: { id: string; name: string; image?: unknown; repos: unknown[] }[]): Section[] {
  const listed = new Map(builds.map((b) => [b.id, b]));
  const byBuild = new Map<string, Section>();
  const byRepo = new Map<string, Section & { repo: string }>();
  for (const chat of chats) {
    const build = chat.location !== "local" && chat.buildId ? listed.get(chat.buildId) : undefined;
    // The first chat of a build is its newest, so the group's + starts in the repository it last worked in.
    if (build) {
      const section = byBuild.get(build.id) ?? {
        key: `build:${build.id}`,
        label: build.name,
        add: build.image && build.repos.length ? { buildId: build.id, repo: chat.repo || undefined } : undefined,
        data: [],
      };
      section.data.push(chat);
      byBuild.set(build.id, section);
      continue;
    }
    const local = chat.location === "local";
    const repo = repoOf(chat);
    const key = `${local ? "local:" : ""}${repo || "other"}`;
    const section = byRepo.get(key) ?? { key, repo, label: "", local, add: repo && !local ? { repo } : undefined, data: [] };
    section.data.push(chat);
    byRepo.set(key, section);
  }
  const repos = [...byRepo.values()];
  const names = new Map<string, number>();
  for (const { repo } of repos) {
    const name = nameOf(repo);
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  for (const r of repos) r.label = !r.repo ? "Other" : (names.get(nameOf(r.repo)) ?? 0) > 1 ? r.repo : nameOf(r.repo);
  repos.sort((a, b) => Number(!a.repo) - Number(!b.repo) || nameOf(a.repo).localeCompare(nameOf(b.repo)) || a.repo.localeCompare(b.repo) || Number(a.local) - Number(b.local));
  return [...[...byBuild.values()].sort((a, b) => a.label.localeCompare(b.label)), ...repos];
}

export default function Home() {
  const c = useColors();
  const router = useRouter();
  const { top } = useSafeAreaInsets();
  const { org } = useWorkspace();
  const dorks = useDorks();
  const builds = useBuilds();
  const automations = useAutomations();
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [preset, setPreset] = useState<NewChatPreset>();
  const groups = useMemo(() => {
    // Newest first by creation, as on desktop: a row stays where it is while its chat works. Workers live inside their nerd.
    const chats = (dorks ?? []).filter((d) => !d.parentId).sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    const nerds = chats.filter(isDork);
    const groups = sections(
      chats.filter((d) => !isDork(d)),
      builds ?? [],
    );
    if (nerds.length) groups.unshift({ key: DORKS, label: "Dorks", data: nerds });
    return groups;
  }, [dorks, builds]);
  const visible = useMemo(() => groups.map((group) => (collapsed.has(group.key) ? { ...group, data: [] } : group)), [groups, collapsed]);
  // Automations are a team's (a personal workspace has no always-on server); a personal one keeps the page while it still has some.
  const showAutomations = (!!org && !org.personal && org.plan === "teams") || (automations?.length ?? 0) > 0;
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const open = (href: Href) => router.push(href);
  const openChat = useCallback((id: string) => router.push({ pathname: "/chat/[id]", params: { id } }), [router]);

  return (
    <ChatPage background={c.background}>
      <View style={[s.top, { paddingTop: top + 2 }]}>
        <OrgSwitcher />
      </View>
      <SectionList<Dork, Section>
        style={s.fill}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={s.body}
        sections={visible}
        stickySectionHeadersEnabled={false}
        initialNumToRender={18}
        windowSize={7}
        keyExtractor={(chat) => chat.id}
        renderItem={({ item, section }) => (section.key === DORKS ? <DorkRow chat={item} openChat={openChat} /> : <ChatRow chat={item} openChat={openChat} />)}
        renderSectionHeader={({ section: g }) => (
          <Group label={g.label} local={g.local} open={!collapsed.has(g.key)} onToggle={() => toggle(g.key)} onAdd={g.add ? () => setPreset({ ...g.add, at: Date.now() }) : undefined} />
        )}
        renderSectionFooter={() => <View style={s.sectionGap} />}
        ItemSeparatorComponent={RowGap}
        ListHeaderComponent={
          <View style={s.listHeader}>
            <View style={s.rows}>
              {showAutomations && <NavRow icon={ClockFading} label="Automations" onPress={() => open("/automations")} />}
              <NavRow icon={Blocks} label="Plugins" onPress={() => open("/customize")} />
              <NavRow icon={Settings} label="Settings" onPress={() => open("/settings")} />
            </View>
            {dorks === undefined && <ChatRowsSkeleton />}
          </View>
        }
      />
      <NewChatComposer preset={preset} />
    </ChatPage>
  );
}

function RowGap() {
  return <View style={s.rowGap} />;
}

function NavRow({ icon, label, onPress }: { icon: LucideIcon; label: string; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}>
      <View style={s.icon}>
        <Icon icon={icon} size={18} color={c.text} />
      </View>
      <Text numberOfLines={1} style={[s.label, { color: c.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A section that folds shut from its label, with a + that starts a session in it (its repository or build). */
function Group({ label, local, open, onToggle, onAdd }: { label: string; local?: boolean; open: boolean; onToggle: () => void; onAdd?: () => void }) {
  const c = useColors();
  return (
    <View style={s.groupHead}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={local ? `${label}, on your Mac` : label}
        onPress={onToggle}
        hitSlop={{ top: 6, bottom: 6 }}
        style={s.groupToggle}
      >
        {local && <Icon icon={Laptop} size={13} color={c.muted} />}
        <Text numberOfLines={1} style={[s.groupLabel, { color: c.muted }]}>
          {label}
        </Text>
        <Icon icon={ChevronRight} size={12} color={c.muted} style={open && s.turned} />
      </Pressable>
      {onAdd && (
        <Pressable accessibilityRole="button" accessibilityLabel={`New worker in ${label}`} onPress={onAdd} hitSlop={6} style={({ pressed }) => [s.add, pressed && { backgroundColor: c.selected }]}>
          <Icon icon={Plus} size={14} color={c.muted} />
        </Pressable>
      )}
    </View>
  );
}

const ChatRow = memo(function ChatRow({ chat, openChat }: { chat: Dork; openChat: (id: string) => void }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const state = dorkIconState(chat.state, { attention: chat.needsAttention, unread: chat.unread });
  return (
    <SwipeToArchive label={chat.title || "New worker"} onArchive={() => void actions.archiveDork(chat.id, true)}>
      <Pressable accessibilityRole="button" onPress={() => openChat(chat.id)} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}>
        <View style={s.icon}>{chat.icon ? <Text style={s.emoji}>{chat.icon}</Text> : <DorkIcon state={state} size={15} />}</View>
        <Text numberOfLines={1} style={[s.label, { color: c.text }]}>
          {chat.title || "New worker"}
        </Text>
        <PrBadge chat={chat} />
      </Pressable>
    </SwipeToArchive>
  );
});

/** The chat's pull requests at the row's end, as on desktop: `#227` for one, a count for several, coloured by the one in flight. */
function PrBadge({ chat }: { chat: Dork }) {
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
  fill: { flex: 1 },
  top: { paddingHorizontal: 18, paddingBottom: 4, flexDirection: "row", alignItems: "center" },
  body: { paddingHorizontal: 8, paddingTop: 4 },
  listHeader: { gap: 18, marginBottom: 18 },
  sectionGap: { height: 18 },
  rowGap: { height: 2 },
  rows: { gap: 2 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 44, paddingHorizontal: 10, borderRadius: radius.control },
  icon: { width: 22, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 15, lineHeight: 18 },
  label: { flex: 1, fontSize: size.ui },
  groupHead: { flexDirection: "row", alignItems: "center", height: 30, marginBottom: 2, paddingLeft: 10, paddingRight: 4 },
  groupToggle: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5, height: "100%" },
  groupLabel: { flexShrink: 1, fontSize: size.small },
  turned: { transform: [{ rotate: "90deg" }] },
  add: { width: 30, height: 30, alignItems: "center", justifyContent: "center", borderRadius: radius.control },
  badge: { flexDirection: "row", alignItems: "center", gap: 4 },
  badgeText: { fontSize: size.small, fontVariant: ["tabular-nums"] },
  shipping: { transform: [{ scale: 0.7 }] },
});
