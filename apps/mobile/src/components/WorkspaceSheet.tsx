import type { BuildView, CreateDorkInput } from "@dorks/client";
type DorkLocation = NonNullable<CreateDorkInput["location"]>;
import * as Haptics from "expo-haptics";
import { useEffect } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { ReduceMotion, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { GlassSurface, LIQUID } from "@/components/Glass";
import { HEADER_BUTTON, PressableScale } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { Box, Check, FolderTree, Monitor, X } from "@/components/icons";
import { repoName } from "@/lib/format";
import { useColors } from "@/lib/theme";

type EnvChoice = { id: DorkLocation; label: string; subtitle: string };

/**
 * Rounded iOS bottom sheet for picking a new worker's Environment (Ubuntu / Mac / Local),
 * saved Builds, or a single Repository — inspired by card-based settings sheets in our Dorks design system.
 */
export function WorkspaceSheet({
  visible,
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
}: {
  visible: boolean;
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
}) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const sheetY = useSharedValue(440);
  const backdropOpacity = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      sheetY.set(440);
      backdropOpacity.set(0);
      backdropOpacity.set(withTiming(1, { duration: 180 }));
      sheetY.set(withSpring(0, { duration: 280, dampingRatio: 0.96, reduceMotion: ReduceMotion.System }));
    }
  }, [visible, sheetY, backdropOpacity]);

  const backdropStyle = useAnimatedStyle(() => ({ opacity: backdropOpacity.get() }));
  const sheetStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: sheetY.get() }],
  }));

  const envs: EnvChoice[] = [
    { id: "cloud", label: "Ubuntu", subtitle: "Cloud sandbox" },
    ...(macAvailable ? [{ id: "mac" as const, label: "Mac", subtitle: "macOS VM" }] : []),
    ...(localAvailable ? [{ id: "local" as const, label: "Local", subtitle: "Your Mac" }] : []),
  ];

  const readyBuilds = builds.filter((b) => !!b.image);

  return (
    <Modal visible={visible} transparent animationType="none" statusBarTranslucent onRequestClose={onClose}>
      <View style={s.modalRoot}>
        <Animated.View style={[s.backdrop, backdropStyle]}>
          <Pressable accessibilityRole="button" accessibilityLabel="Dismiss workspace picker" onPress={onClose} style={StyleSheet.absoluteFill} />
        </Animated.View>
        <Animated.View style={[s.sheet, { backgroundColor: c.shell, paddingBottom: Math.max(bottom, 16) + 8 }, sheetStyle]}>
          <View style={[s.grabber, { backgroundColor: c.hairline }]} />
          <View style={s.header}>
            <View style={s.headerSpacer} />
            <Text style={[s.title, { color: c.text }]}>Workspace</Text>
            <CloseButton onPress={onClose} />
          </View>

          <ScrollView style={s.scroll} contentContainerStyle={s.body} showsVerticalScrollIndicator={false}>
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
                          borderColor: active ? c.open : c.border,
                        },
                      ]}
                    >
                      <Icon icon={Monitor} size={18} color={active ? c.open : c.muted} />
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
                            borderColor: active ? c.open : c.border,
                          },
                        ]}
                      >
                        <Icon icon={Box} size={17} color={active ? c.open : c.muted} />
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
              <View style={[s.listCard, { backgroundColor: c.card }]}>
                <RepoRow
                  label="No repository"
                  selected={selectedRepo === null}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    onSelectRepo(null);
                    onClose();
                  }}
                />
                {repos.slice(0, 20).map((r) => (
                  <View key={r}>
                    <View style={[s.divider, { backgroundColor: c.hairline }]} />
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
              </View>
            </View>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

function CloseButton({ onPress }: { onPress: () => void }) {
  const c = useColors();
  return (
    <PressableScale onPress={onPress} accessibilityLabel="Close workspace picker" style={s.closeHit}>
      {LIQUID ? (
        <GlassSurface style={s.closeCircle}>
          <Icon icon={X} size={18} color={c.text} />
        </GlassSurface>
      ) : (
        <View style={[s.closeCircle, { backgroundColor: c.fill }]}>
          <Icon icon={X} size={18} color={c.text} />
        </View>
      )}
    </PressableScale>
  );
}

function RepoRow({ label, detail, selected, onPress }: { label: string; detail?: string; selected: boolean; onPress: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress} style={({ pressed }) => [s.repoRow, pressed && { backgroundColor: c.fill }]}>
      <Icon icon={FolderTree} size={16} color={selected ? c.open : c.muted} />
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
      {selected && <Icon icon={Check} size={17} color={c.open} />}
    </Pressable>
  );
}

const s = StyleSheet.create({
  modalRoot: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.42)" },
  sheet: {
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    borderCurve: "continuous",
    maxHeight: "82%",
    paddingTop: 10,
  },
  grabber: { alignSelf: "center", width: 38, height: 4, borderRadius: 2, marginBottom: 8 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  headerSpacer: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  closeHit: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  closeCircle: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    borderRadius: HEADER_BUTTON / 2,
    alignItems: "center",
    justifyContent: "center",
    overflow: "hidden",
  },
  title: { fontSize: 18, fontWeight: "500", letterSpacing: -0.2 },
  scroll: { flexGrow: 0 },
  body: { paddingHorizontal: 16, gap: 20, paddingBottom: 12 },
  section: { gap: 10 },
  sectionTitle: { fontSize: 14, fontWeight: "500", paddingHorizontal: 4 },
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
  repoName: { fontSize: 16, fontWeight: "500" },
  repoDetail: { fontSize: 12.5 },
});
