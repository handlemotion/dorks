import type { AutomationView } from "@dorks/shared";
import { useAutomations, useDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { Button as ActionButton } from "@/components/Button";
import type { DrawerPanGesture } from "@/components/ChatPage";
import { DorkFace } from "@/components/DorkFace";
import { Icon } from "@/components/Icon";
import { TriangleAlert } from "@/components/icons";
import { automationRunTone, formatNextRun, formatTriggersSummary } from "@/components/automations/automationFormat";
import { AutomationDetailSheet, AutomationFormSheet } from "@/components/automations/AutomationSheets";
import { ErrorBanner, PageSearchBar, PageSection, StatusDot, toneColor } from "@/components/PagePrimitives";
import { ago, errorText } from "@/lib/format";
import { type as size, useColors, useIsDark } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

function matchesAutomation(a: AutomationView, q: string) {
  return !q || a.name.toLowerCase().includes(q) || a.instructions.toLowerCase().includes(q) || a.triggers.some((t) => (t.repo ?? "").toLowerCase().includes(q));
}

/**
 * Automations page inside the main center island (swipe right anywhere to reveal LeftSidebar).
 * Shows suggested routines (Add / Dismiss), active and paused automations with inline switches, trigger summaries, and native detail/editor sheets.
 */
export function AutomationsPage({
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
  const { org } = useWorkspace();
  const automations = useAutomations();

  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formState, setFormState] = useState<{ open: boolean; editing?: AutomationView }>({ open: false });
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string>();

  const q = query.trim().toLowerCase();
  const suggested = useMemo(() => (automations ?? []).filter((a) => a.suggested && matchesAutomation(a, q)), [automations, q]);
  const added = useMemo(() => (automations ?? []).filter((a) => !a.suggested && matchesAutomation(a, q)), [automations, q]);
  const total = automations?.length ?? 0;

  // Triggered when the user taps the top-right + button in IslandHeader.
  const prevTrigger = useRef(createTrigger);
  useEffect(() => {
    if (createTrigger !== prevTrigger.current) {
      prevTrigger.current = createTrigger;
      setFormState({ open: true });
    }
  }, [createTrigger]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    client.automations().invalidate();
    setTimeout(() => setRefreshing(false), 500);
  }, [client]);

  const toggleEnabled = (a: AutomationView, enabled: boolean) => {
    void Haptics.selectionAsync();
    void actions.updateAutomation(a.id, { enabled }).then(
      () => setError(undefined),
      (e: unknown) => setError(errorText(e)),
    );
  };

  const decide = (a: AutomationView, add: boolean) => {
    setBusyId(a.id);
    setError(undefined);
    void actions
      .decideRoutine(a.id, add)
      .then(() => {
        void Haptics.notificationAsync(add ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning);
      })
      .catch((e: unknown) => setError(errorText(e)))
      .finally(() => setBusyId(null));
  };

  const canCreate = org?.plan === "teams" || total > 0;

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

            {automations === undefined ? (
              <ActivityIndicator style={s.spinner} color={c.muted} />
            ) : total === 0 ? (
              <View style={s.empty}>
                <DorkFace state="asleep" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={52} label="" />
                <Text style={[s.emptyTitle, { color: c.text }]}>No automations yet</Text>
                <Text style={[s.emptyBody, { color: c.muted }]}>
                  {canCreate ? "Run instructions on a schedule or when pull requests and issues happen." : "Hosted automations run around the clock on Dorks Teams."}
                </Text>
                {canCreate && (
                  <View style={s.emptyAction}>
                    <ActionButton size="md" intent="primary" label="New automation" systemImage="plus" onPress={() => setFormState({ open: true })} />
                  </View>
                )}
              </View>
            ) : (
              <>
                {total > 4 && <PageSearchBar value={query} onChange={setQuery} placeholder="Search automations…" />}

                {suggested.length > 0 && (
                  <PageSection title="Suggested" count={suggested.length}>
                    {suggested.map((a) => (
                      <View key={a.id} style={s.suggestedRow}>
                        <View style={s.rowText}>
                          <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                            {a.name}
                          </Text>
                          <Text numberOfLines={1} style={[s.rowSub, { color: c.muted }]}>
                            {formatTriggersSummary(a.triggers)}
                          </Text>
                          <Text numberOfLines={2} style={[s.rowSub, { color: c.muted }]}>
                            {a.instructions}
                          </Text>
                        </View>
                        <View style={s.suggestedActions}>
                          <View style={s.flexBtn}>
                            <ActionButton size="sm" intent="outline" label="Dismiss" disabled={busyId === a.id} onPress={() => decide(a, false)} />
                          </View>
                          <View style={s.flexBtn}>
                            <ActionButton size="sm" intent="primary" label="Add" isPending={busyId === a.id} disabled={busyId === a.id} onPress={() => decide(a, true)} />
                          </View>
                        </View>
                      </View>
                    ))}
                  </PageSection>
                )}

                {added.length > 0 ? (
                  <PageSection title={suggested.length > 0 ? "Routines" : undefined} count={suggested.length > 0 ? added.length : undefined}>
                    {added.map((a) => {
                      const last = a.lastRun;
                      const nextText = a.enabled ? formatNextRun(a.nextRunAt) : undefined;
                      const hasProblem = a.problems.length > 0;
                      const lastLine = last
                        ? [last.status === "started" ? last.summary || "Started" : (last.error ?? last.status), ago(last.createdAt)].filter(Boolean).join(" · ")
                        : (nextText ?? (a.enabled ? "Waiting for trigger" : "Paused"));

                      return (
                        <View key={a.id} style={s.rowWrap}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={a.name}
                            onPress={() => {
                              void Haptics.selectionAsync();
                              setSelectedId(a.id);
                            }}
                            style={({ pressed }) => [s.row, pressed && { backgroundColor: c.fill }]}
                          >
                            <View style={s.rowText}>
                              <View style={s.titleRow}>
                                <Text numberOfLines={1} style={[s.rowTitle, { color: a.enabled ? c.text : c.muted }]}>
                                  {a.name}
                                </Text>
                                {hasProblem && <Icon icon={TriangleAlert} size={14} color={toneColor("warning", c, dark)} />}
                              </View>
                              <Text numberOfLines={1} style={[s.triggerLine, { color: c.muted }]}>
                                {formatTriggersSummary(a.triggers)}
                              </Text>
                              <View style={s.metaRow}>
                                {last ? <StatusDot tone={automationRunTone(last.status)} size={7} /> : null}
                                <Text numberOfLines={1} style={[s.rowSub, { color: last?.status === "failed" ? c.danger : hasProblem ? toneColor("warning", c, dark) : c.muted }]}>
                                  {hasProblem ? a.problems[0]!.message : lastLine}
                                </Text>
                              </View>
                            </View>
                          </Pressable>
                          <View style={s.switchWrap}>
                            <Switch value={a.enabled} onValueChange={(enabled) => toggleEnabled(a, enabled)} />
                          </View>
                        </View>
                      );
                    })}
                  </PageSection>
                ) : q && suggested.length === 0 ? (
                  <View style={s.emptyFilter}>
                    <DorkFace state="awake" mood="surprised" tone="grey" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={42} label="" />
                    <Text style={[s.emptyBody, { color: c.muted }]}>No automations match “{query.trim()}”</Text>
                  </View>
                ) : null}
              </>
            )}
          </ScrollView>
        </View>
      </GestureDetector>

      <AutomationDetailSheet automationId={selectedId} onEdit={(a) => setFormState({ open: true, editing: a })} onSelectSession={onSelectSession} onClose={() => setSelectedId(null)} />
      <AutomationFormSheet visible={formState.open} editing={formState.editing} onClose={() => setFormState({ open: false })} />
    </View>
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
  emptyAction: { marginTop: 8, width: 196 },
  emptyFilter: { alignItems: "center", paddingTop: 48, gap: 10 },
  suggestedRow: { padding: 16, gap: 12 },
  suggestedActions: { flexDirection: "row", gap: 10 },
  flexBtn: { flex: 1 },
  rowWrap: { flexDirection: "row", alignItems: "center" },
  row: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 16, paddingRight: 8, paddingVertical: 13, minHeight: 68 },
  switchWrap: { paddingRight: 14, paddingLeft: 4, justifyContent: "center" },
  rowText: { flex: 1, minWidth: 0, gap: 3 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowTitle: { fontSize: 16, lineHeight: 21, fontWeight: "500", flexShrink: 1 },
  triggerLine: { fontSize: 13.5, lineHeight: 18 },
  metaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowSub: { fontSize: 13, lineHeight: 17, flexShrink: 1 },
});
