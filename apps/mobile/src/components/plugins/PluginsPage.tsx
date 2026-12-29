import type { McpServerView, SkillView } from "@dorks/shared";
import { useDorksClient, useMcpServers, useSkills } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { Button as ActionButton } from "@/components/Button";
import type { DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace } from "@/components/DorkFace";
import { Icon } from "@/components/Icon";
import { Blocks, ChevronRight, Plus, Puzzle } from "@/components/icons";
import { PageSearchBar, PageSection, QuietBadge, SegmentedTabs, StatusDot } from "@/components/PagePrimitives";
import { CONNECTORS, isPresetServer, KINDS, type Connector } from "@/components/plugins/connectors";
import { PluginDetailSheet, PluginFormSheet, SkillInstallSheet, type PluginDetailTarget, type PluginFormMode } from "@/components/plugins/PluginSheets";
import { type as size, useColors, useIsDark } from "@/lib/theme";

type Tab = "plugins" | "skills";

/**
 * Plugins & Skills page inside the main center island (swipe right anywhere to reveal LeftSidebar).
 * Uses a native segmented toggle for Plugins (MCP servers + connector catalog) and Skills, with native iOS form sheets for details and installation.
 */
export function PluginsPage({ topInset, bottomInset, gesture, createTrigger }: { topInset: number; bottomInset: number; gesture: DrawerPanGesture; createTrigger: number }) {
  const c = useColors();
  const client = useDorksClient();
  const servers = useMcpServers();
  const skills = useSkills();

  const [tab, setTab] = useState<Tab>("plugins");
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const [detailTarget, setDetailTarget] = useState<PluginDetailTarget | null>(null);
  const [formMode, setFormMode] = useState<PluginFormMode | null>(null);
  const [skillInstallOpen, setSkillInstallOpen] = useState(false);

  const q = query.trim().toLowerCase();

  // Triggered when the user taps the top-right + button in IslandHeader.
  const prevTrigger = useRef(createTrigger);
  useEffect(() => {
    if (createTrigger !== prevTrigger.current) {
      prevTrigger.current = createTrigger;
      if (tab === "skills") setSkillInstallOpen(true);
      else setFormMode({ kind: "custom" });
    }
  }, [createTrigger, tab]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    client.mcpServers().invalidate();
    client.skills().invalidate();
    setTimeout(() => setRefreshing(false), 500);
  }, [client]);

  const customServers = useMemo(() => (servers ?? []).filter((s) => !isPresetServer(s)), [servers]);
  const presetMap = useMemo(() => new Map((servers ?? []).filter(isPresetServer).map((s) => [s.name, s])), [servers]);

  const installedItems = useMemo(() => {
    const out: { key: string; name: string; title: string; subtitle: string; accent?: string; server: McpServerView }[] = [];
    for (const conn of CONNECTORS) {
      const srv = presetMap.get(conn.id);
      if (srv) {
        out.push({ key: `preset:${conn.id}`, name: srv.name, title: conn.name, subtitle: conn.description, accent: conn.accent, server: srv });
      }
    }
    for (const srv of customServers) {
      const where = srv.transport === "http" ? (srv.url ?? "") : [srv.command, ...srv.args].filter(Boolean).join(" ");
      out.push({ key: `custom:${srv.name}`, name: srv.name, title: srv.name, subtitle: where, server: srv });
    }
    if (!q) return out;
    return out.filter((item) => item.title.toLowerCase().includes(q) || item.name.toLowerCase().includes(q) || item.subtitle.toLowerCase().includes(q));
  }, [presetMap, customServers, q]);

  const catalogGroups = useMemo(() => {
    const out: { id: string; title: string; items: Connector[] }[] = [];
    for (const kind of KINDS) {
      const items = CONNECTORS.filter((conn) => conn.kind === kind.id && !presetMap.has(conn.id))
        .filter((conn) => q || conn.featured !== false)
        .filter((conn) => !q || conn.name.toLowerCase().includes(q) || conn.description.toLowerCase().includes(q) || conn.by.toLowerCase().includes(q) || kind.title.toLowerCase().includes(q));
      if (items.length > 0) out.push({ id: kind.id, title: kind.title, items });
    }
    return out;
  }, [presetMap, q]);

  const skillGroups = useMemo(() => {
    const filtered = (skills ?? []).filter((k) => !q || k.name.toLowerCase().includes(q) || k.description.toLowerCase().includes(q) || k.source.repo.toLowerCase().includes(q));
    const map = new Map<string, SkillView[]>();
    for (const k of filtered) {
      const repo = k.source.repo || k.local || "Installed";
      map.set(repo, [...(map.get(repo) ?? []), k]);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([repo, items]) => ({ id: repo, title: repo, items }));
  }, [skills, q]);

  const openConnector = (conn: Connector) => {
    void Haptics.selectionAsync();
    const takenCustom = servers?.find((m) => m.name === conn.id && !isPresetServer(m));
    if (takenCustom) setFormMode({ kind: "custom", server: takenCustom });
    else setFormMode({ kind: "connector", connector: conn, connected: presetMap.has(conn.id) });
  };

  return (
    <View style={s.root}>
      <GestureDetector gesture={gesture}>
        <View style={s.root}>
          <ScrollView
            style={s.scroll}
            contentContainerStyle={[s.body, { paddingTop: topInset + 10, paddingBottom: bottomInset + 28 }]}
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} progressViewOffset={topInset} tintColor={c.muted} />}
          >
            <SegmentedTabs
              value={tab}
              onChange={(next) => {
                setTab(next);
                setQuery("");
              }}
              options={[
                { id: "plugins", label: "Plugins", count: servers?.length },
                { id: "skills", label: "Skills", count: skills?.length },
              ]}
            />

            <PageSearchBar value={query} onChange={setQuery} placeholder={tab === "plugins" ? "Search plugins…" : "Search skills…"} />

            {tab === "plugins" ? (
              servers === undefined ? (
                <ActivityIndicator style={s.spinner} color={c.muted} />
              ) : (
                <>
                  {installedItems.length > 0 && (
                    <PageSection title="Installed" count={installedItems.length}>
                      {installedItems.map((item) => {
                        const signedOut = item.server.oauth === "signed_out";
                        return (
                          <Pressable
                            key={item.key}
                            accessibilityRole="button"
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setDetailTarget({ kind: "server", name: item.name });
                            }}
                            style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                          >
                            <BrandTile label={item.title} accent={item.accent} />
                            <View style={s.rowText}>
                              <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                                {item.title}
                              </Text>
                              {item.subtitle ? (
                                <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                                  {item.subtitle}
                                </Text>
                              ) : null}
                            </View>
                            {signedOut ? <QuietBadge label="Sign in" tone="warning" /> : <StatusDot tone="success" />}
                            <Icon icon={ChevronRight} size={14} color={c.subtle} />
                          </Pressable>
                        );
                      })}
                    </PageSection>
                  )}

                  {catalogGroups.map((group) => (
                    <PageSection key={group.id} title={group.title} count={group.items.length}>
                      {group.items.map((conn) => (
                        <Pressable key={conn.id} accessibilityRole="button" onPress={() => openConnector(conn)} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}>
                          <BrandTile label={conn.name} accent={conn.accent} />
                          <View style={s.rowText}>
                            <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                              {conn.name}
                            </Text>
                            <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                              {conn.description}
                            </Text>
                          </View>
                          <View style={[s.addPill, { backgroundColor: c.fill }]}>
                            <Icon icon={Plus} size={15} color={c.text} />
                          </View>
                        </Pressable>
                      ))}
                    </PageSection>
                  ))}

                  {q && installedItems.length === 0 && catalogGroups.length === 0 ? (
                    <View style={s.emptyFilter}>
                      <DorkFace state="awake" mood="surprised" tone="grey" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={42} label="" />
                      <Text style={[s.emptyBody, { color: c.muted }]}>No plugins match “{query.trim()}”</Text>
                    </View>
                  ) : (
                    <PageSection>
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setFormMode({ kind: "custom" });
                        }}
                        style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                      >
                        <View style={[s.tile, { backgroundColor: c.fill }]}>
                          <Icon icon={Plus} size={17} color={c.brand} />
                        </View>
                        <View style={s.rowText}>
                          <Text style={[s.rowTitle, { color: c.brand }]}>Add custom MCP server</Text>
                          <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                            Connect any remote HTTP or local command server
                          </Text>
                        </View>
                        <Icon icon={ChevronRight} size={14} color={c.subtle} />
                      </Pressable>
                    </PageSection>
                  )}
                </>
              )
            ) : skills === undefined ? (
              <ActivityIndicator style={s.spinner} color={c.muted} />
            ) : skills.length === 0 ? (
              <View style={s.empty}>
                <DorkFace state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={52} label="" />
                <Text style={[s.emptyTitle, { color: c.text }]}>No skills installed</Text>
                <Text style={[s.emptyBody, { color: c.muted }]}>Install Agent Skills from GitHub so every worker can use them.</Text>
                <View style={s.emptyAction}>
                  <ActionButton size="md" intent="primary" label="Install skill" systemImage="plus" onPress={() => setSkillInstallOpen(true)} />
                </View>
              </View>
            ) : skillGroups.length === 0 ? (
              <View style={s.emptyFilter}>
                <DorkFace state="awake" mood="surprised" tone="grey" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={42} label="" />
                <Text style={[s.emptyBody, { color: c.muted }]}>No skills match “{query.trim()}”</Text>
              </View>
            ) : (
              <>
                {skillGroups.map((group) => (
                  <PageSection key={group.id} title={group.title} count={group.items.length}>
                    {group.items.map((skill) => (
                      <Pressable
                        key={skill.name}
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setDetailTarget({ kind: "skill", name: skill.name });
                        }}
                        style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                      >
                        <View style={[s.tile, { backgroundColor: c.fill }]}>
                          <Icon icon={Puzzle} size={17} color={c.muted} />
                        </View>
                        <View style={s.rowText}>
                          <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                            {skill.name}
                          </Text>
                          {skill.description ? (
                            <Text numberOfLines={2} style={[s.rowSub, { color: c.muted }]}>
                              {skill.description}
                            </Text>
                          ) : null}
                        </View>
                        <Icon icon={ChevronRight} size={14} color={c.subtle} />
                      </Pressable>
                    ))}
                  </PageSection>
                ))}

                <PageSection>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setSkillInstallOpen(true);
                    }}
                    style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                  >
                    <View style={[s.tile, { backgroundColor: c.fill }]}>
                      <Icon icon={Plus} size={17} color={c.brand} />
                    </View>
                    <View style={s.rowText}>
                      <Text style={[s.rowTitle, { color: c.brand }]}>Install skills</Text>
                      <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                        From a GitHub repo or npx skills add command
                      </Text>
                    </View>
                    <Icon icon={ChevronRight} size={14} color={c.subtle} />
                  </Pressable>
                </PageSection>
              </>
            )}
          </ScrollView>
        </View>
      </GestureDetector>

      <PluginDetailSheet
        target={detailTarget}
        onEditServer={(server) => setFormMode({ kind: "custom", server })}
        onReplaceKey={(conn) => setFormMode({ kind: "connector", connector: conn, connected: true })}
        onClose={() => setDetailTarget(null)}
      />
      <PluginFormSheet mode={formMode} onClose={() => setFormMode(null)} />
      <SkillInstallSheet visible={skillInstallOpen} onClose={() => setSkillInstallOpen(false)} />
    </View>
  );
}

function BrandTile({ label, accent }: { label: string; accent?: string }) {
  const c = useColors();
  const dark = useIsDark();
  const letter = (label.trim().charAt(0) || "?").toUpperCase();
  const bg = accent ? `${accent}${dark ? "28" : "18"}` : c.fill;
  return <View style={[s.tile, { backgroundColor: bg }]}>{accent ? <Text style={[s.tileLetter, { color: accent }]}>{letter}</Text> : <Icon icon={Blocks} size={17} color={c.muted} />}</View>;
}

const s = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 14, gap: 14 },
  spinner: { marginTop: 96 },
  empty: { alignItems: "center", justifyContent: "center", paddingTop: 64, paddingHorizontal: 24, gap: 10 },
  emptyTitle: { fontSize: 18, lineHeight: 24, fontWeight: "500", marginTop: 4 },
  emptyBody: { fontSize: size.ui, lineHeight: 21, textAlign: "center", maxWidth: 280 },
  emptyAction: { marginTop: 8, width: 180 },
  emptyFilter: { alignItems: "center", paddingTop: 48, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 60 },
  tile: { width: 34, height: 34, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  tileLetter: { fontSize: 15.5, fontWeight: "500" },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "500" },
  rowSub: { fontSize: 13, lineHeight: 17 },
  addPill: { width: 30, height: 30, borderRadius: 15, alignItems: "center", justifyContent: "center" },
});
