import type { AutomationRunView, AutomationTrigger, AutomationView, GithubEvent, ScheduleEvery } from "@dorks/shared";
import { GITHUB_EVENTS, SCHEDULE_EVERY } from "@dorks/shared";
import { useAutomation, useAutomationRuns, useBuilds, useDorks, useDorksClient, useGithubRepos } from "@dorks/client/react";
import { Button as SwiftButton, Host, Menu } from "@expo/ui/swift-ui";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button as ActionButton } from "@/components/Button";
import { FormField } from "@/components/FormField";
import { Icon } from "@/components/Icon";
import { Check, ChevronRight, Clock, FolderTree, GitBranch, TriangleAlert } from "@/components/icons";
import { automationRunTone, formatNextRun, formatRunSource, formatTrigger, GITHUB_EVENT_LABELS, localTimezone, SCHEDULE_LABELS, WEEKDAYS } from "@/components/automations/automationFormat";
import { ErrorBanner, PageSection, SegmentedTabs, StatusDot, toneColor } from "@/components/PagePrimitives";
import { SheetHeader } from "@/components/SheetChrome";
import { ago, errorText, repoName } from "@/lib/format";
import { useNativeSheet } from "@/lib/sheetStore";
import { type as size, useColors, useIsDark } from "@/lib/theme";

// ---------------------------------------------------------------- Automation Detail Sheet

export type AutomationDetailSheetContentProps = {
  automationId: string;
  onEdit: (automation: AutomationView) => void;
  onSelectSession: (id: string) => void;
  onClose: () => void;
};

export function AutomationDetailSheet({
  automationId,
  onEdit,
  onSelectSession,
  onClose,
}: {
  automationId: string | null;
  onEdit: (automation: AutomationView) => void;
  onSelectSession: (id: string) => void;
  onClose: () => void;
}) {
  useNativeSheet("automationDetail", "/sheet/automation-detail", !!automationId, {
    automationId: automationId ?? "",
    onEdit,
    onSelectSession,
    onClose,
  });
  return null;
}

export function AutomationDetailSheetContent({ automationId, onEdit, onSelectSession, onClose }: AutomationDetailSheetContentProps) {
  const c = useColors();
  const dark = useIsDark();
  const { bottom } = useSafeAreaInsets();
  const { actions } = useDorksClient();
  const automation = useAutomation(automationId);
  const runs = useAutomationRuns(automationId);
  const builds = useBuilds();

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  const runAction = async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key);
    setError(undefined);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  if (automation === undefined || automation === null) {
    return (
      <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={s.content}>
        <SheetHeader title="Automation" closeLabel="Close automation" onClose={onClose} />
        {automation === undefined ? <ActivityIndicator style={s.spinner} color={c.muted} /> : <Text style={[s.goneText, { color: c.muted }]}>This automation no longer exists.</Text>}
      </ScrollView>
    );
  }

  const nextRun = automation.enabled ? formatNextRun(automation.nextRunAt) : undefined;
  const buildName = automation.buildId ? builds?.find((b) => b.id === automation.buildId)?.name : undefined;

  const openEdit = () => {
    void Haptics.selectionAsync();
    onClose();
    onEdit(automation);
  };

  const runNow = () =>
    void runAction("run", async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const result = await actions.runAutomation(automation.id);
      if (result.dork && !result.dork.archived) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    });

  const remove = () => {
    Alert.alert(`Delete "${automation.name}"?`, "Its schedule and run history will be removed.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          void runAction("delete", async () => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
            await actions.deleteAutomation(automation.id);
            onClose();
          }),
      },
    ]);
  };

  return (
    <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 20) + 20 }]} showsVerticalScrollIndicator={false}>
      <SheetHeader title={automation.name} closeLabel="Close automation" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <PageSection>
          <View style={s.switchRow}>
            <View style={s.rowText}>
              <Text style={[s.rowTitle, { color: c.text }]}>{automation.enabled ? "Active" : "Paused"}</Text>
              <Text style={[s.subText, { color: c.muted }]}>{nextRun ?? (automation.enabled ? `${automation.recentRuns} runs in the last 7 days` : "Turn on to run automatically")}</Text>
            </View>
            <Switch
              value={automation.enabled}
              disabled={busy === "toggle"}
              onValueChange={(enabled) =>
                void runAction("toggle", async () => {
                  void Haptics.selectionAsync();
                  await actions.updateAutomation(automation.id, { enabled });
                })
              }
            />
          </View>
          <View style={s.buttonCardPad}>
            <ActionButton label="Run now" intent="primary" systemImage="play.fill" isPending={busy === "run"} disabled={!!busy} onPress={runNow} />
          </View>
        </PageSection>

        {automation.problems.length > 0 && (
          <PageSection title="Needs attention">
            {automation.problems.map((p) => (
              <View key={`${p.repo}:${p.message}`} style={s.infoRow}>
                <Icon icon={TriangleAlert} size={16} color={toneColor("warning", c, dark)} />
                <View style={s.rowText}>
                  <Text style={[s.rowTitle, { color: c.text }]}>{p.repo}</Text>
                  <Text style={[s.subText, { color: toneColor("warning", c, dark) }]}>{p.message}</Text>
                </View>
              </View>
            ))}
          </PageSection>
        )}

        <AutomationTargetSection automation={automation} buildName={buildName} onOpenDork={(id) => (onClose(), onSelectSession(id))} />
        <AutomationTriggersSection triggers={automation.triggers} />

        <PageSection
          title="Instructions"
          action={
            <Pressable accessibilityRole="button" hitSlop={10} onPress={openEdit}>
              <Text style={[s.sectionAction, { color: c.brand }]}>Edit</Text>
            </Pressable>
          }
        >
          <View style={s.instructionsBox}>
            <Text selectable style={[s.instructionsText, { color: c.text }]}>
              {automation.instructions}
            </Text>
          </View>
        </PageSection>

        <AutomationRunsSection runs={runs} onOpenWorker={(id) => (onClose(), onSelectSession(id))} />

        <PageSection>
          <Pressable accessibilityRole="button" onPress={openEdit} style={({ pressed }) => [s.actionRow, pressed && { backgroundColor: c.fill }]}>
            <Text style={[s.actionRowLabel, { color: c.text }]}>Edit automation</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={remove} style={({ pressed }) => [s.actionRow, pressed && { backgroundColor: c.fill }]}>
            <Text style={[s.actionRowLabel, { color: c.danger }]}>Delete automation</Text>
          </Pressable>
        </PageSection>
      </View>
    </ScrollView>
  );
}

function AutomationTargetSection({ automation, buildName, onOpenDork }: { automation: AutomationView; buildName?: string; onOpenDork: (id: string) => void }) {
  const c = useColors();
  if (!automation.dork && !buildName) return null;
  return (
    <PageSection title="Target">
      {automation.dork && (
        <Pressable
          accessibilityRole="button"
          disabled={automation.dork.archived}
          onPress={() => {
            void Haptics.selectionAsync();
            onOpenDork(automation.dork!.id);
          }}
          style={({ pressed }) => [s.infoRow, pressed && { backgroundColor: c.fill }]}
        >
          <View style={s.rowText}>
            <Text style={[s.rowTitle, { color: c.text }]}>Wakes {automation.dork.title || "dork"}</Text>
            <Text style={[s.subText, { color: c.muted }]}>{automation.dork.archived ? "Archived" : "Tap to open chat"}</Text>
          </View>
          {!automation.dork.archived && <Icon icon={ChevronRight} size={14} color={c.subtle} />}
        </Pressable>
      )}
      {buildName && (
        <View style={s.infoRow}>
          <View style={s.rowText}>
            <Text style={[s.rowTitle, { color: c.text }]}>Build</Text>
            <Text style={[s.subText, { color: c.muted }]}>{buildName}</Text>
          </View>
        </View>
      )}
    </PageSection>
  );
}

function AutomationTriggersSection({ triggers }: { triggers: readonly AutomationTrigger[] }) {
  const c = useColors();
  return (
    <PageSection title="Triggers" count={triggers.length}>
      {triggers.map((t, idx) => {
        const sub =
          t.kind === "schedule"
            ? [t.timezone, t.branch ? `branch ${t.branch}` : undefined].filter(Boolean).join(" · ")
            : t.kind === "github" && t.authors.length > 0
              ? `Authors: ${t.authors.join(", ")}`
              : undefined;
        return (
          <View key={idx} style={s.infoRow}>
            <Icon icon={t.kind === "schedule" ? Clock : GitBranch} size={16} color={c.muted} />
            <View style={s.rowText}>
              <Text style={[s.rowTitle, { color: c.text }]}>{formatTrigger(t)}</Text>
              {sub ? <Text style={[s.subText, { color: c.muted }]}>{sub}</Text> : null}
            </View>
          </View>
        );
      })}
    </PageSection>
  );
}

function AutomationRunsSection({ runs, onOpenWorker }: { runs: AutomationRunView[] | undefined; onOpenWorker: (id: string) => void }) {
  const c = useColors();
  return (
    <PageSection title="Recent runs" count={runs?.length}>
      {runs === undefined ? (
        <View style={s.emptyRow}>
          <ActivityIndicator size="small" color={c.muted} />
        </View>
      ) : runs.length === 0 ? (
        <View style={s.emptyRow}>
          <Text style={[s.subText, { color: c.muted }]}>No runs yet. Tap Run now to try it.</Text>
        </View>
      ) : (
        runs.slice(0, 12).map((r) => {
          const liveWorker = r.dork && !r.dork.archived ? r.dork : null;
          return (
            <Pressable
              key={r.id}
              accessibilityRole="button"
              disabled={!liveWorker}
              onPress={() => {
                if (!liveWorker) return;
                void Haptics.selectionAsync();
                onOpenWorker(liveWorker.id);
              }}
              style={({ pressed }) => [s.runRow, pressed && liveWorker && { backgroundColor: c.fill }]}
            >
              <StatusDot tone={automationRunTone(r.status)} />
              <View style={s.rowText}>
                <View style={s.titleInline}>
                  <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                    {formatRunSource(r.source)}
                  </Text>
                  <Text style={[s.subText, { color: c.subtle }]}>{ago(r.createdAt)}</Text>
                </View>
                <Text numberOfLines={2} style={[s.subText, { color: r.status === "failed" ? c.danger : c.muted }]}>
                  {r.status === "started" ? r.summary || liveWorker?.title || "Worker started" : (r.error ?? r.status)}
                </Text>
              </View>
              {liveWorker && <Icon icon={ChevronRight} size={14} color={c.subtle} />}
            </Pressable>
          );
        })
      )}
    </PageSection>
  );
}

// ---------------------------------------------------------------- Create / Edit Automation Sheet

export type AutomationFormSheetContentProps = {
  editing?: AutomationView;
  onClose: () => void;
};

export function AutomationFormSheet({ visible, editing, onClose }: { visible: boolean; editing?: AutomationView; onClose: () => void }) {
  useNativeSheet("automationForm", "/sheet/automation-form", visible, { editing, onClose });
  return null;
}

type TriggerDraft = {
  kind: "schedule" | "github";
  every: ScheduleEvery;
  day: number;
  time: string;
  timezone: string;
  ghEvent: GithubEvent;
  authors: string;
  repo: string;
};

function initialTriggerDraft(editing: AutomationView | undefined, fallbackRepo: string): TriggerDraft {
  const first = editing?.triggers[0];
  return {
    kind: first?.kind === "github" ? "github" : "schedule",
    every: first?.kind === "schedule" ? first.every : "weekdays",
    day: first?.kind === "schedule" ? first.day : 1,
    time: first?.kind === "schedule" ? first.time : "09:00",
    timezone: first?.kind === "schedule" ? first.timezone : localTimezone(),
    ghEvent: first?.kind === "github" ? first.event : "pr_opened",
    authors: first?.kind === "github" ? first.authors.join(", ") : "",
    repo: first?.repo ?? fallbackRepo,
  };
}

function buildTrigger(d: TriggerDraft): AutomationTrigger {
  if (d.kind === "schedule") {
    return {
      kind: "schedule",
      every: d.every,
      day: d.day,
      time: d.time.trim(),
      timezone: d.timezone,
      ...(d.repo.trim() ? { repo: d.repo.trim() } : {}),
    };
  }
  return {
    kind: "github",
    event: d.ghEvent,
    repo: d.repo.trim(),
    authors: d.authors
      .split(",")
      .map((x) => x.trim().replace(/^@/, ""))
      .filter(Boolean),
  };
}

function isAutomationFormReady(name: string, instructions: string, draft: TriggerDraft, editing: AutomationView | undefined, timeValid: boolean) {
  const needsRepo = !editing?.dorkId || draft.kind === "github";
  return !!name.trim() && !!instructions.trim() && (!needsRepo || !!draft.repo.trim()) && (draft.kind !== "schedule" || timeValid);
}

export function AutomationFormSheetContent({ editing, onClose }: AutomationFormSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const { actions } = useDorksClient();
  const builds = useBuilds();
  const github = useGithubRepos();
  const dorks = useDorks(false);

  const repos = useMemo(() => {
    const recent = (dorks ?? []).map((d) => d.repo).filter((r): r is string => !!r);
    const buildRepos = (builds ?? []).flatMap((b) => b.repos.map((r) => r.repo));
    return [...new Set([...recent, ...buildRepos, ...(github?.repos ?? [])])];
  }, [dorks, builds, github]);

  const [name, setName] = useState(editing?.name ?? "");
  const [draft, setDraft] = useState<TriggerDraft>(() => initialTriggerDraft(editing, repos[0] ?? ""));
  const [buildId, setBuildId] = useState<string | null>(editing?.buildId ?? null);
  const [instructions, setInstructions] = useState(editing?.instructions ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const patchDraft = (patch: Partial<TriggerDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const timeValid = /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time.trim());
  const ready = isAutomationFormReady(name, instructions, draft, editing, timeValid);

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const trigger = buildTrigger(draft);
      const triggers = editing && editing.triggers.length > 1 ? [trigger, ...editing.triggers.slice(1)] : [trigger];
      if (editing) {
        await actions.updateAutomation(editing.id, { name: name.trim(), triggers, instructions: instructions.trim(), buildId });
      } else {
        await actions.createAutomation({ name: name.trim(), enabled: true, triggers, instructions: instructions.trim(), buildId });
      }
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  return (
    <ScrollView
      style={[s.scroll, { backgroundColor: c.shell }]}
      contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 20) + 20 }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
    >
      <SheetHeader title={editing ? "Edit automation" : "New automation"} closeLabel="Close" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <PageSection>
          <View style={s.fieldWrap}>
            <Text style={[s.fieldLabel, { color: c.muted }]}>Name</Text>
            <FormField label="Name" initial={name} placeholder="Morning PR review" autoFocus={!editing} onChange={setName} />
          </View>
        </PageSection>

        <SegmentedTabs
          value={draft.kind}
          onChange={(kind) => patchDraft({ kind })}
          options={[
            { id: "schedule", label: "Schedule" },
            { id: "github", label: "GitHub event" },
          ]}
        />

        <TriggerFormSection draft={draft} timeValid={timeValid} repos={repos} onPatch={patchDraft} />

        <PageSection title="Instructions">
          <View style={s.fieldWrap}>
            <TextInput
              value={instructions}
              onChangeText={setInstructions}
              multiline
              placeholder="What should the agent check or do when this runs?"
              placeholderTextColor={c.subtle}
              style={[s.instructionsInput, { color: c.text }]}
            />
          </View>
        </PageSection>

        <BuildPickerSection builds={builds} buildId={buildId} onSelect={setBuildId} />

        <ActionButton label={editing ? "Save changes" : "Create automation"} intent="primary" isPending={busy} disabled={!ready || busy} onPress={() => void submit()} />
      </View>
    </ScrollView>
  );
}

function BuildPickerSection({ builds, buildId, onSelect }: { builds: ReturnType<typeof useBuilds>; buildId: string | null; onSelect: (id: string | null) => void }) {
  if (!builds || builds.length === 0) return null;
  const label = buildId ? (builds.find((b) => b.id === buildId)?.name ?? "Default") : "Default";
  return (
    <PageSection title="Build">
      <PickerRow
        label="Machine build"
        value={label}
        selected={buildId ?? "__default__"}
        options={[{ value: "__default__", label: "Default build" }, ...builds.map((b) => ({ value: b.id, label: b.name }))]}
        onSelect={(v) => onSelect(v === "__default__" ? null : v)}
      />
    </PageSection>
  );
}

function TriggerFormSection({ draft, timeValid, repos, onPatch }: { draft: TriggerDraft; timeValid: boolean; repos: string[]; onPatch: (patch: Partial<TriggerDraft>) => void }) {
  const c = useColors();
  return (
    <PageSection title="Trigger">
      {draft.kind === "schedule" ? (
        <>
          <PickerRow
            label="Frequency"
            value={SCHEDULE_LABELS[draft.every]}
            selected={draft.every}
            options={SCHEDULE_EVERY.map((v) => ({ value: v, label: SCHEDULE_LABELS[v] }))}
            onSelect={(v) => onPatch({ every: v as ScheduleEvery })}
          />
          {draft.every === "week" && (
            <PickerRow
              label="Day"
              value={WEEKDAYS[draft.day] ?? "Monday"}
              selected={String(draft.day)}
              options={WEEKDAYS.map((d, idx) => ({ value: String(idx), label: d }))}
              onSelect={(v) => onPatch({ day: Number(v) })}
            />
          )}
          <View style={s.fieldWrap}>
            <Text style={[s.fieldLabel, { color: c.muted }]}>Time (24h HH:MM · {draft.timezone})</Text>
            <TextInput
              value={draft.time}
              onChangeText={(time) => onPatch({ time })}
              placeholder="09:00"
              placeholderTextColor={c.subtle}
              keyboardType="numbers-and-punctuation"
              autoCorrect={false}
              style={[s.singleInput, { color: timeValid ? c.text : c.danger }]}
            />
          </View>
        </>
      ) : (
        <>
          <PickerRow
            label="Event"
            value={GITHUB_EVENT_LABELS[draft.ghEvent]}
            selected={draft.ghEvent}
            options={GITHUB_EVENTS.map((v) => ({ value: v, label: GITHUB_EVENT_LABELS[v] }))}
            onSelect={(v) => onPatch({ ghEvent: v as GithubEvent })}
          />
          <View style={s.fieldWrap}>
            <Text style={[s.fieldLabel, { color: c.muted }]}>Authors (optional, comma-separated)</Text>
            <FormField label="Authors" initial={draft.authors} placeholder="anyone" onChange={(authors) => onPatch({ authors })} />
          </View>
        </>
      )}

      <RepoPickerField repo={draft.repo} repos={repos} onChange={(repo) => onPatch({ repo })} />
    </PageSection>
  );
}

function RepoPickerField({ repo, repos, onChange }: { repo: string; repos: string[]; onChange: (repo: string) => void }) {
  const c = useColors();
  return (
    <View style={s.fieldWrap}>
      <Text style={[s.fieldLabel, { color: c.muted }]}>Repository</Text>
      <TextInput
        value={repo}
        onChangeText={onChange}
        placeholder="owner/repository"
        placeholderTextColor={c.subtle}
        autoCapitalize="none"
        autoCorrect={false}
        style={[s.singleInput, { color: c.text }]}
      />
      {repos.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.repoChips}>
          {repos.slice(0, 8).map((r) => {
            const active = repo === r;
            return (
              <Pressable
                key={r}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onChange(r);
                }}
                style={[s.repoChip, { backgroundColor: active ? c.selected : c.fill, borderColor: active ? c.brand : "transparent" }]}
              >
                <Icon icon={FolderTree} size={12} color={active ? c.brand : c.muted} />
                <Text numberOfLines={1} style={[s.repoChipText, { color: c.text }]}>
                  {repoName(r)}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      )}
    </View>
  );
}

function PickerRow({ label, value, selected, options, onSelect }: { label: string; value: string; selected: string; options: { value: string; label: string }[]; onSelect: (value: string) => void }) {
  const c = useColors();
  const [open, setOpen] = useState(false);

  if (Platform.OS === "ios") {
    return (
      <View style={s.pickerRow}>
        <Text style={[s.rowTitle, { color: c.text }]}>{label}</Text>
        <Host matchContents>
          <Menu label={value}>
            {options.map((opt) => (
              <SwiftButton
                key={opt.value}
                label={opt.label}
                systemImage={opt.value === selected ? "checkmark" : undefined}
                onPress={() => {
                  void Haptics.selectionAsync();
                  onSelect(opt.value);
                }}
              />
            ))}
          </Menu>
        </Host>
      </View>
    );
  }

  return (
    <View>
      <Pressable onPress={() => setOpen((v) => !v)} style={({ pressed }) => [s.pickerRow, pressed && { backgroundColor: c.fill }]}>
        <Text style={[s.rowTitle, { color: c.text }]}>{label}</Text>
        <Text style={[s.valueText, { color: c.brand }]}>{value}</Text>
      </Pressable>
      {open && (
        <View style={[s.inlineOptions, { borderTopColor: c.hairline }]}>
          {options.map((opt) => (
            <Pressable
              key={opt.value}
              onPress={() => {
                onSelect(opt.value);
                setOpen(false);
              }}
              style={[s.optionRow, opt.value === selected && { backgroundColor: c.fill }]}
            >
              <Text style={[s.rowTitle, { color: c.text }]}>{opt.label}</Text>
              {opt.value === selected && <Icon icon={Check} size={15} color={c.brand} />}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  spinner: { marginTop: 48 },
  goneText: { textAlign: "center", marginTop: 48, fontSize: size.ui },
  body: { paddingHorizontal: 16, gap: 16 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 58, paddingHorizontal: 16, paddingVertical: 11 },
  buttonCardPad: { paddingHorizontal: 16, paddingBottom: 14, paddingTop: 2 },
  infoRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 11 },
  runRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 11 },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "500" },
  titleInline: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  subText: { fontSize: size.small, lineHeight: 18 },
  sectionAction: { fontSize: 14.5, fontWeight: "500" },
  instructionsBox: { padding: 16 },
  instructionsText: { fontSize: 15, lineHeight: 22 },
  emptyRow: { padding: 16 },
  actionRow: { minHeight: 50, justifyContent: "center", paddingHorizontal: 16 },
  actionRowLabel: { fontSize: 16, lineHeight: 22 },
  fieldWrap: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 8, gap: 6 },
  fieldLabel: { fontSize: size.small, lineHeight: 16 },
  singleInput: { height: 42, fontSize: 16, paddingVertical: 0 },
  instructionsInput: { minHeight: 112, fontSize: 16, lineHeight: 22, paddingVertical: 6, textAlignVertical: "top" },
  repoChips: { gap: 8, paddingTop: 4, paddingBottom: 4 },
  repoChip: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, borderCurve: "continuous", borderWidth: 1 },
  repoChipText: { fontSize: 13.5, fontWeight: "500", maxWidth: 150 },
  pickerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 52, paddingHorizontal: 16, gap: 12 },
  valueText: { fontSize: 15, fontWeight: "500" },
  inlineOptions: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  optionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, minHeight: 44 },
});
