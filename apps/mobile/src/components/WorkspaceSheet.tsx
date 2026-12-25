import type { BuildView, CreateDorkInput } from "@dorks/client";
type DorkLocation = NonNullable<CreateDorkInput["location"]>;
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { Box, Check, FolderTree, Monitor, Search, X } from "@/components/icons";
import { SheetHeader } from "@/components/SheetChrome";
import { repoName } from "@/lib/format";
import { useNativeSheet } from "@/lib/sheetStore";
import { useColors } from "@/lib/theme";

type EnvChoice = { id: DorkLocation; label: string; subtitle: string };

export type WorkspaceSheetContentProps = {
  location: DorkLocation;
  macAvailable: boolean;
  localAvailable: boolean;
  builds: BuildView[];
  selectedBuildId: string | null | undefined;
  repos: string[];
  selectedRepo: string | null;
  onSelectLocation: (loc: DorkLocation) => void;
  onSelectBuild: (build: BuildView) => void;
  onSelectRepo: (repo: string | null) => void;
  onClose: () => void;
};

/**
 * Native iOS `formSheet` drawer for picking a new worker's Environment, saved Builds, or a single Repository.
 */
export function WorkspaceSheet({ visible, ...rest }: WorkspaceSheetContentProps & { visible: boolean }) {
  useNativeSheet("workspace", "/sheet/workspace", visible, rest);
  return null;
}

/**
 * Renders directly as a root ScrollView so react-native-screens sizes it to the exact `formSheet` detent
 * without overlapping the header or losing access to repositories further down the list.
 */
export function WorkspaceSheetContent({
  location,
  macAvailable,
  localAvailable,
  builds,
  selectedBuildId,
  repos,
  selectedRepo,
  onSelectLocation,
  onSelectBuild,
  onSelectRepo,
  onClose,
}: WorkspaceSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const [query, setQuery] = useState("");

  const envs: EnvChoice[] = [
    { id: "cloud", label: "Ubuntu", subtitle: "Cloud sandbox" },
    ...(macAvailable ? [{ id: "mac" as const, label: "Mac", subtitle: "macOS VM" }] : []),
    ...(localAvailable ? [{ id: "local" as const, label: "Local", subtitle: "Your Mac" }] : []),
  ];

  const readyBuilds = builds.filter((b) => !!b.image);
  const trimmed = query.trim().toLowerCase();
  const filteredRepos = useMemo(() => (trimmed ? repos.filter((r) => r.toLowerCase().includes(trimmed)) : repos), [repos, trimmed]);

  return (
    <ScrollView
      style={[s.scroll, { backgroundColor: c.shell }]}
      contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 16) + 12 }]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
    >
      <SheetHeader title="Workspace" closeLabel="Close workspace picker" onClose={onClose} />

      <View style={s.body}>
        <View style={s.section}>
          <Text style={[s.sectionTitle, { color: c.muted }]}>Environment</Text>
          <View style={s.envRow}>
            {envs.map((env) => {
              const active = env.id === location;
              return (
                <PressableScale
                  key={env.id}
                  accessibilityLabel={`${env.label}, ${env.subtitle}`}
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelectLocation(env.id);
                  }}
                  containerStyle={s.envCardWrap}
                  style={[
                    s.envCard,
                    {
                      backgroundColor: active ? c.selected : c.card,
                      borderColor: active ? c.brand : c.hairline,
                    },
                  ]}
                >
                  <Icon icon={Monitor} size={18} color={active ? c.brand : c.muted} />
                  <Text numberOfLines={1} style={[s.envLabel, { color: c.text }]}>
                    {env.label}
                  </Text>
                  <Text numberOfLines={1} style={[s.envSub, { color: c.muted }]}>
                    {env.subtitle}
                  </Text>
                </PressableScale>
              );
            })}
          </View>
        </View>

        {readyBuilds.length > 0 && (
          <View style={s.section}>
            <Text style={[s.sectionTitle, { color: c.muted }]}>Builds</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.buildsRow}>
              {readyBuilds.map((b) => {
                const active = selectedBuildId === b.id;
                const sub = b.repos?.length ? `${b.repos.length} ${b.repos.length === 1 ? "repo" : "repos"}` : "Custom image";
                return (
                  <PressableScale
                    key={b.id}
                    accessibilityLabel={b.name}
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      onSelectBuild(b);
                      onClose();
                    }}
                    style={[
                      s.buildCard,
                      {
                        backgroundColor: active ? c.selected : c.card,
                        borderColor: active ? c.brand : c.hairline,
                      },
                    ]}
                  >
                    <Icon icon={Box} size={17} color={active ? c.brand : c.muted} />
                    <Text numberOfLines={1} style={[s.envLabel, { color: c.text }]}>
                      {b.name}
                    </Text>
                    <Text numberOfLines={1} style={[s.envSub, { color: c.muted }]}>
                      {sub}
                    </Text>
                  </PressableScale>
                );
              })}
            </ScrollView>
          </View>
        )}

        <View style={s.section}>
          <Text style={[s.sectionTitle, { color: c.muted }]}>Repositories</Text>
          {repos.length > 8 && (
            <View style={[s.searchBox, { backgroundColor: c.card, borderColor: c.hairline }]}>
              <Icon icon={Search} size={15} color={c.muted} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="Filter repositories"
                placeholderTextColor={c.muted}
                autoCorrect={false}
                autoCapitalize="none"
                clearButtonMode="never"
                style={[s.searchInput, { color: c.text }]}
              />
              {query.length > 0 && (
                <Pressable accessibilityRole="button" accessibilityLabel="Clear filter" hitSlop={8} onPress={() => setQuery("")}>
                  <Icon icon={X} size={14} color={c.muted} />
                </Pressable>
              )}
            </View>
          )}
          <View style={[s.listCard, { backgroundColor: c.card }]}>
            {!trimmed && (
              <RepoRow
                label="No repository"
                selected={selectedRepo === null}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelectRepo(null);
                  onClose();
                }}
              />
            )}
            {filteredRepos.map((r, i) => (
              <View key={r}>
                {(!trimmed || i > 0) && <View style={[s.divider, { backgroundColor: c.hairline }]} />}
                <RepoRow
                  label={repoName(r)}
                  detail={r}
                  selected={selectedRepo === r}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelectRepo(r);
                    onClose();
                  }}
                />
              </View>
            ))}
            {trimmed.length > 0 && filteredRepos.length === 0 && <Text style={[s.emptyFilter, { color: c.muted }]}>No matching repositories</Text>}
          </View>
        </View>
      </View>
    </ScrollView>
  );
}

function RepoRow({ label, detail, selected, onPress }: { label: string; detail?: string; selected: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={({ pressed }) => [s.repoRow, pressed && { backgroundColor: c.fill }]}>
      <Icon icon={FolderTree} size={16} color={selected ? c.brand : c.muted} />
      <View style={s.repoText}>
        <Text numberOfLines={1} style={[s.repoName, { color: c.text }]}>
          {label}
        </Text>
        {detail && detail !== label && (
          <Text numberOfLines={1} style={[s.repoDetail, { color: c.muted }]}>
            {detail}
          </Text>
        )}
      </View>
      {selected && <Icon icon={Check} size={17} color={c.brand} />}
    </Pressable>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  body: { paddingHorizontal: 16, gap: 20 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 13.5, fontWeight: "500", paddingHorizontal: 4 },
  envRow: { flexDirection: "row", gap: 10 },
  envCardWrap: { flex: 1 },
  envCard: {
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: 1,
    padding: 14,
    gap: 5,
  },
  buildsRow: { gap: 10 },
  buildCard: {
    width: 148,
    borderRadius: 18,
    borderCurve: "continuous",
    borderWidth: 1,
    padding: 14,
    gap: 5,
  },
  envLabel: { fontSize: 15.5, fontWeight: "500" },
  envSub: { fontSize: 12.5, fontWeight: "400" },
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    height: 40,
    borderRadius: 14,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, minWidth: 0, fontSize: 15, paddingVertical: 0 },
  listCard: { borderRadius: 20, borderCurve: "continuous", overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 44 },
  repoRow: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
  },
  repoText: { flex: 1, minWidth: 0, gap: 1 },
  repoName: { fontSize: 15.5, fontWeight: "500" },
  repoDetail: { fontSize: 12.5 },
  emptyFilter: { padding: 16, fontSize: 14, textAlign: "center" },
});
