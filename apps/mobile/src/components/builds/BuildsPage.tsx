import type { BuildView } from "@dorks/shared";
import { useBuilds, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { Button as ActionButton } from "@/components/Button";
import type { DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace } from "@/components/DorkFace";
import { Icon } from "@/components/Icon";
import { ChevronRight, KeyRound } from "@/components/icons";
import { BuildDetailSheet } from "@/components/builds/BuildDetailSheet";
import { buildStatusInfo, firstLineOf, sizeInfoOf } from "@/components/builds/buildFormat";
import { ErrorBanner, PageSearchBar, PageSection, QuietBadge, StatusDot, toneColor } from "@/components/PagePrimitives";
import { ago, errorText, repoName } from "@/lib/format";
import { type as size, useColors, useIsDark } from "@/lib/theme";

function matchesBuild(b: BuildView, q: string) {
  return !q || b.name.toLowerCase().includes(q) || b.repos.some((r) => r.repo.toLowerCase().includes(q));
}

function askBuildName(existing: readonly BuildView[] | undefined, then: (name: string) => void) {
  const taken = new Set((existing ?? []).map((b) => b.name.toLowerCase()));
  let fallback = "New build";
  for (let n = 2; taken.has(fallback.toLowerCase()); n++) fallback = `New build ${n}`;
  if (Platform.OS === "ios") {
    Alert.prompt(
      "New build",
      "Name this machine setup.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Create", isPreferred: true, onPress: (v?: string) => then(v?.trim() || fallback) },
      ],
      "plain-text",
      fallback,
    );
    return;
  }
  const next = globalThis.prompt?.("New build name", fallback)?.trim();
  if (next) then(next);
}

/**
 * Builds page inside the main center island (swipe right anywhere to reveal LeftSidebar).
 * Lists pending agent proposals / requested variables, all builds with live status, and opens a native iOS detail sheet on tap.
 */
export function BuildsPage({
  topInset,
  bottomInset,
  gesture,
  createTrigger,
  onSelectSession,
}: {
  topInset: number;
  bottomInset: number;
  gesture: DrawerPanGesture;
  createTrigger: number;
  onSelectSession: (id: string) => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  const client = useDorksClient();
  const { actions } = client;
  const builds = useBuilds();

  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();

  const q = query.trim().toLowerCase();
  const filtered = useMemo(() => (builds ?? []).filter((b) => matchesBuild(b, q)), [builds, q]);
  const reviews = useMemo(() => (builds ?? []).flatMap((b) => b.drafts.filter((d) => d.status === "submitted").map((d) => ({ b, d }))), [builds]);
  const requestedVars = useMemo(() => (builds ?? []).flatMap((b) => b.vars.filter((v) => v.requested).map((v) => ({ b, v }))), [builds]);
  const hasRequests = reviews.length + requestedVars.length > 0;

  const createBuild = useCallback(() => {
    askBuildName(builds, (name) => {
      void actions
        .createBuild({ name })
        .then(({ id }) => {
          setError(undefined);
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          setSelectedId(id);
        })
        .catch((e: unknown) => setError(errorText(e)));
    });
  }, [actions, builds]);

  // Triggered when the user taps the top-right + button in IslandHeader.
  const prevTrigger = useRef(createTrigger);
  useEffect(() => {
    if (createTrigger !== prevTrigger.current) {
      prevTrigger.current = createTrigger;
      createBuild();
    }
  }, [createTrigger, createBuild]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    client.builds().invalidate();
    setTimeout(() => setRefreshing(false), 500);
  }, [client]);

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
            {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

            {builds === undefined ? (
              <ActivityIndicator style={s.spinner} color={c.muted} />
            ) : builds.length === 0 ? (
              <View style={s.empty}>
                <DorkFace state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={52} label="" />
                <Text style={[s.emptyTitle, { color: c.text }]}>No builds yet</Text>
                <Text style={[s.emptyBody, { color: c.muted }]}>Save a machine setup with the tools and repositories your workers need.</Text>
                <View style={s.emptyAction}>
                  <ActionButton size="md" intent="primary" label="New build" systemImage="plus" onPress={createBuild} />
                </View>
              </View>
            ) : (
              <>
                {builds.length > 3 && <PageSearchBar value={query} onChange={setQuery} placeholder="Search builds…" />}

                {hasRequests && !q && (
                  <PageSection title="Needs you" count={reviews.length + requestedVars.length}>
                    {reviews.map(({ b, d }) => (
                      <Pressable
                        key={d.id}
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setSelectedId(b.id);
                        }}
                        style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                      >
                        <StatusDot tone="running" />
                        <View style={s.rowText}>
                          <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                            Changes proposed for {b.name}
                          </Text>
                          <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                            {[d.note ? firstLineOf(d.note) : undefined, d.dorkTitle || "worker", ago(d.updatedAt)].filter(Boolean).join(" · ")}
                          </Text>
                        </View>
                        <QuietBadge label="Review" tone="running" />
                        <Icon icon={ChevronRight} size={14} color={c.subtle} />
                      </Pressable>
                    ))}
                    {requestedVars.map(({ b, v }) => (
                      <Pressable
                        key={`${b.id}:${v.name}`}
                        accessibilityRole="button"
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setSelectedId(b.id);
                        }}
                        style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                      >
                        <Icon icon={KeyRound} size={16} color={toneColor("warning", c, dark)} />
                        <View style={s.rowText}>
                          <Text numberOfLines={1} style={[s.monoTitle, { color: c.text }]}>
                            {v.name}
                          </Text>
                          <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                            {b.name} needs a value{v.buildTime ? " to build" : ""}
                          </Text>
                        </View>
                        <QuietBadge label="Fill in" tone="warning" />
                        <Icon icon={ChevronRight} size={14} color={c.subtle} />
                      </Pressable>
                    ))}
                  </PageSection>
                )}

                {filtered.length > 0 ? (
                  <PageSection title={hasRequests ? "All builds" : undefined} count={hasRequests ? filtered.length : undefined}>
                    {filtered.map((b) => (
                      <BuildRow
                        key={b.id}
                        build={b}
                        onOpen={() => {
                          void Haptics.selectionAsync();
                          setSelectedId(b.id);
                        }}
                      />
                    ))}
                  </PageSection>
                ) : (
                  <View style={s.emptyFilter}>
                    <DorkFace state="awake" mood="surprised" tone="grey" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={42} label="" />
                    <Text style={[s.emptyBody, { color: c.muted }]}>No builds match “{query.trim()}”</Text>
                  </View>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </GestureDetector>

      <BuildDetailSheet buildId={selectedId} onSelectSession={onSelectSession} onClose={() => setSelectedId(null)} />
    </View>
  );
}

function BuildRow({ build: b, onOpen }: { build: BuildView; onOpen: () => void }) {
  const c = useColors();
  const dark = useIsDark();
  const status = buildStatusInfo(b);
  const repos = b.repos.map((r) => repoName(r.repo)).join(", ");
  const sizeShort = sizeInfoOf(b.machineType).short;
  const statusColor = status.tone === "idle" ? c.muted : toneColor(status.tone, c, dark);

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={b.name} onPress={onOpen} style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}>
      <View style={s.lead}>{b.activeRun ? <ActivityIndicator size="small" color={c.brand} style={s.miniSpin} /> : <StatusDot tone={status.tone} />}</View>
      <View style={s.rowText}>
        <View style={s.titleRow}>
          <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
            {b.name}
          </Text>
          {b.isDefault && <QuietBadge label="Default" />}
        </View>
        {repos ? (
          <Text numberOfLines={1} style={[s.repoLine, { color: c.muted }]}>
            {repos}
          </Text>
        ) : null}
        <View style={s.metaRow}>
          <Text numberOfLines={1} style={[s.rowSub, { color: statusColor }]}>
            {status.text}
          </Text>
          <Text style={[s.rowSub, { color: c.subtle }]}>·</Text>
          <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
            {sizeShort}
          </Text>
        </View>
      </View>
      <Icon icon={ChevronRight} size={14} color={c.subtle} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flex: 1 },
  body: { paddingHorizontal: 14, gap: 16 },
  spinner: { marginTop: 96 },
  empty: { alignItems: "center", justifyContent: "center", paddingTop: 72, paddingHorizontal: 24, gap: 10 },
  emptyTitle: { fontSize: 18, lineHeight: 24, fontWeight: "500", marginTop: 4 },
  emptyBody: { fontSize: size.ui, lineHeight: 21, textAlign: "center", maxWidth: 280 },
  emptyAction: { marginTop: 8, width: 180 },
  emptyFilter: { alignItems: "center", paddingTop: 48, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 13, minHeight: 64 },
  lead: { width: 16, alignItems: "center", justifyContent: "center" },
  miniSpin: { transform: [{ scale: 0.72 }] },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 7 },
  rowTitle: { fontSize: 16, lineHeight: 21, fontWeight: "500", flexShrink: 1 },
  monoTitle: { fontSize: 14.5, lineHeight: 20, fontFamily: size.mono, fontWeight: "500" },
  repoLine: { fontSize: 13, lineHeight: 17, fontFamily: size.mono },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 5 },
  rowSub: { fontSize: 13, lineHeight: 17 },
});
