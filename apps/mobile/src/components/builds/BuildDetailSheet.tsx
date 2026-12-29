import type { BuildVarView, BuildView, DraftView, MachineType, RunView } from "@dorks/shared";
import { oneSizeUp, RUN_STEPS } from "@dorks/shared";
import { useBuild, useDorksClient, useGithubRepos, useRuns } from "@dorks/client/react";
import { Button as SwiftButton, Host, Menu } from "@expo/ui/swift-ui";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button as ActionButton } from "@/components/Button";
import { FormField } from "@/components/FormField";
import { Icon } from "@/components/Icon";
import {
  buildStatusInfo,
  canStartBuild,
  firstLineOf,
  growSizeChoices,
  largestSizeOf,
  MACHINE_SIZES,
  missingBuildVars,
  runDurationLabel,
  runStarterLabel,
  runStatusLabel,
  runStatusTone,
  sizeInfoOf,
  stepIndexOf,
} from "@/components/builds/buildFormat";
import { Check, ChevronDown, ChevronRight, FolderTree, KeyRound, Plus, Trash2Fallback, X } from "@/components/builds/buildIcons";
import { ErrorBanner, PageSection, QuietBadge, StatusDot, toneColor } from "@/components/PagePrimitives";
import { SheetHeader } from "@/components/SheetChrome";
import { ago, errorText, repoName } from "@/lib/format";
import { useNativeSheet } from "@/lib/sheetStore";
import { type as size, useColors, useIsDark } from "@/lib/theme";

export type BuildDetailSheetContentProps = {
  buildId: string;
  onSelectSession: (id: string) => void;
  onClose: () => void;
};

type RunAction = (key: string, fn: () => Promise<unknown>) => Promise<void>;

/** Native iOS `formSheet` for inspecting and managing one build (status, drafts, machine size, repos, vars, setup script, runs & logs). */
export function BuildDetailSheet({ buildId, onSelectSession, onClose }: { buildId: string | null; onSelectSession: (id: string) => void; onClose: () => void }) {
  useNativeSheet("buildDetail", "/sheet/build-detail", !!buildId, {
    buildId: buildId ?? "",
    onSelectSession,
    onClose,
  });
  return null;
}

export function BuildDetailSheetContent({ buildId, onSelectSession, onClose }: BuildDetailSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const { actions } = useDorksClient();
  const build = useBuild(buildId);
  const runs = useRuns(buildId);
  const github = useGithubRepos();

  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const runAction: RunAction = async (key, fn) => {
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

  if (build === undefined) {
    return (
      <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={s.loadingWrap}>
        <SheetHeader title="Build" closeLabel="Close build" onClose={onClose} />
        <ActivityIndicator style={s.spinner} color={c.muted} />
      </ScrollView>
    );
  }

  if (build === null) {
    return (
      <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={s.loadingWrap}>
        <SheetHeader title="Build" closeLabel="Close build" onClose={onClose} />
        <Text style={[s.goneText, { color: c.muted }]}>This build no longer exists.</Text>
      </ScrollView>
    );
  }

  const submittedDrafts = build.drafts.filter((d) => d.status === "submitted");

  const renameBuild = () => {
    const save = (next?: string) => {
      const trimmed = next?.trim();
      if (trimmed && trimmed !== build.name) void runAction("rename", () => actions.updateBuild(build.id, { name: trimmed }));
    };
    if (Platform.OS === "ios") {
      Alert.prompt(
        "Rename build",
        undefined,
        [
          { text: "Cancel", style: "cancel" },
          { text: "Save", isPreferred: true, onPress: save },
        ],
        "plain-text",
        build.name,
      );
      return;
    }
    save(globalThis.prompt?.("Rename build", build.name) ?? undefined);
  };

  const deleteBuild = () => {
    Alert.alert(`Delete "${build.name}"?`, "Its saved image and build history will be removed.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: () =>
          void runAction("delete", async () => {
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
            await actions.deleteBuild(build.id);
            onClose();
          }),
      },
    ]);
  };

  return (
    <ScrollView
      style={[s.scroll, { backgroundColor: c.shell }]}
      contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 20) + 20 }]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
    >
      <SheetHeader title={build.name} closeLabel="Close build" onClose={onClose} />

      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <BuildStatusSection build={build} busy={busy} runAction={runAction} onStartedRun={setExpandedRunId} />

        {submittedDrafts.length > 0 && (
          <PageSection title="Proposed changes" count={submittedDrafts.length}>
            {submittedDrafts.map((draft) => (
              <DraftCard
                key={draft.id}
                build={build}
                draft={draft}
                busy={busy === `draft:${draft.id}`}
                onOpenWorker={() => {
                  onClose();
                  onSelectSession(draft.dorkId);
                }}
                onApprove={() =>
                  void runAction(`draft:${draft.id}`, async () => {
                    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                    await actions.approveDraft(build.id, draft.id, build.rev, true);
                  })
                }
                onReject={() =>
                  Alert.alert("Reject proposed changes?", "The agent's draft will be discarded.", [
                    { text: "Cancel", style: "cancel" },
                    { text: "Reject", style: "destructive", onPress: () => void runAction(`draft:${draft.id}`, () => actions.rejectDraft(build.id, draft.id)) },
                  ])
                }
              />
            ))}
          </PageSection>
        )}

        <BuildMachineSection build={build} busy={busy} runAction={runAction} />
        <BuildReposSection build={build} githubRepos={github?.repos ?? []} busy={busy} runAction={runAction} />
        <BuildVarsSection build={build} busy={busy} runAction={runAction} />
        <BuildScriptSection build={build} busy={busy} runAction={runAction} />

        {build.services.length > 0 && (
          <PageSection title="Services" count={build.services.length}>
            {build.services.map((svc) => (
              <View key={svc.name} style={s.infoRow}>
                <View style={s.rowText}>
                  <View style={s.titleInline}>
                    <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                      {svc.name}
                    </Text>
                    {svc.port ? <QuietBadge label={`:${svc.port}`} /> : null}
                    {svc.preview ? <QuietBadge label="Preview" tone="running" /> : null}
                  </View>
                  <Text numberOfLines={1} style={[s.monoSmall, { color: c.muted }]}>
                    {svc.command}
                  </Text>
                </View>
              </View>
            ))}
          </PageSection>
        )}

        <BuildRunsSection buildId={build.id} runs={runs} expandedRunId={expandedRunId} onToggleRun={(id) => setExpandedRunId((prev) => (prev === id ? null : id))} />

        <PageSection>
          <Pressable accessibilityRole="button" onPress={renameBuild} style={({ pressed }) => [s.actionRow, pressed && { backgroundColor: c.fill }]}>
            <Text style={[s.actionRowLabel, { color: c.text }]}>Rename build</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={deleteBuild} style={({ pressed }) => [s.actionRow, pressed && { backgroundColor: c.fill }]}>
            <Text style={[s.actionRowLabel, { color: c.danger }]}>Delete build</Text>
          </Pressable>
        </PageSection>
      </View>
    </ScrollView>
  );
}

function BuildStatusSection({ build, busy, runAction, onStartedRun }: { build: BuildView; busy: string | null; runAction: RunAction; onStartedRun: (id: string) => void }) {
  const c = useColors();
  const dark = useIsDark();
  const { actions } = useDorksClient();
  const status = buildStatusInfo(build);
  const missing = missingBuildVars(build);
  const canBuild = canStartBuild(build, missing);
  const activeStep = build.activeRun ? stepIndexOf(build.activeRun.step) : 0;

  const subtitle =
    build.image?.stale && build.image.staleReason
      ? { text: build.image.staleReason, color: c.muted }
      : !build.activeRun && build.lastRun?.status === "failed" && build.lastRun.error
        ? { text: firstLineOf(build.lastRun.error), color: c.danger }
        : missing.length > 0
          ? { text: `Fill in ${missing.join(", ")} before building.`, color: toneColor("warning", c, dark) }
          : null;

  const startBuild = () =>
    void runAction("run", async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      const { id } = await actions.startRun(build.id, "image");
      onStartedRun(id);
    });

  const cancelBuild = () => {
    const active = build.activeRun;
    if (!active) return;
    void runAction("cancel", async () => {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      await actions.cancelRun(build.id, active.id);
    });
  };

  return (
    <PageSection>
      <View style={s.statusCard}>
        <View style={s.statusTop}>
          {build.activeRun ? <ActivityIndicator size="small" color={c.brand} /> : <StatusDot tone={status.tone} size={10} />}
          <View style={s.statusTextWrap}>
            <Text style={[s.statusTitle, { color: status.tone === "danger" ? c.danger : c.text }]}>{status.text}</Text>
            {subtitle ? (
              <Text numberOfLines={3} style={[s.subText, { color: subtitle.color }]}>
                {subtitle.text}
              </Text>
            ) : null}
          </View>
        </View>

        {build.activeRun && (
          <View style={s.progressWrap}>
            <View style={[s.progressTrack, { backgroundColor: c.fill }]}>
              <View style={[s.progressFill, { backgroundColor: c.brand, width: `${Math.max(8, Math.round((activeStep / RUN_STEPS.length) * 100))}%` }]} />
            </View>
            <Text style={[s.progressText, { color: c.muted }]}>
              Step {Math.max(1, activeStep)} of {RUN_STEPS.length}
            </Text>
          </View>
        )}

        <View style={s.actionBar}>
          {build.activeRun ? (
            <ActionButton label="Cancel build" intent="outline" isPending={busy === "cancel"} disabled={!!busy} onPress={cancelBuild} />
          ) : (
            <ActionButton
              label={build.image ? "Rebuild image" : "Build image"}
              intent="primary"
              systemImage="arrow.clockwise"
              isPending={busy === "run"}
              disabled={!canBuild || !!busy}
              onPress={startBuild}
            />
          )}
        </View>
      </View>
    </PageSection>
  );
}

function BuildMachineSection({ build, busy, runAction }: { build: BuildView; busy: string | null; runAction: RunAction }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const sizeInfo = sizeInfoOf(build.machineType);
  const growOptions = growSizeChoices(build.machineType);
  const canGrow = growOptions.length > 0;
  const growOn = build.growOnDemand === true && canGrow;

  return (
    <PageSection title="Machine">
      <MachineSizeRow
        label="Size"
        detail={`${sizeInfo.specs} · ${sizeInfo.price}`}
        value={sizeInfo.label}
        options={MACHINE_SIZES.map((m) => ({ value: m.value, label: `${m.label} (${m.specs})` }))}
        selected={build.machineType}
        onSelect={(next) =>
          void runAction("size", async () => {
            void Haptics.selectionAsync();
            await actions.updateBuild(build.id, { machineType: next as MachineType });
          })
        }
      />
      <View style={s.switchRow}>
        <View style={s.rowText}>
          <Text style={[s.rowTitle, { color: c.text }]}>Default build</Text>
          <Text style={[s.subText, { color: c.muted }]}>Used when starting new workers.</Text>
        </View>
        <Switch
          value={build.isDefault}
          disabled={busy === "default"}
          onValueChange={(next) =>
            void runAction("default", async () => {
              void Haptics.selectionAsync();
              await actions.setDefaultBuild(build.id, next);
            })
          }
        />
      </View>
      {build.autoRefresh !== undefined && (
        <View style={s.switchRow}>
          <View style={s.rowText}>
            <Text style={[s.rowTitle, { color: c.text }]}>Auto-rebuild</Text>
            <Text style={[s.subText, { color: c.muted }]}>Rebuild when merged PRs change setup files.</Text>
          </View>
          <Switch
            value={build.autoRefresh}
            disabled={busy === "autoRefresh"}
            onValueChange={(next) =>
              void runAction("autoRefresh", async () => {
                void Haptics.selectionAsync();
                await actions.updateBuild(build.id, { autoRefresh: next });
              })
            }
          />
        </View>
      )}
      {build.growOnDemand !== undefined && (
        <>
          <View style={s.switchRow}>
            <View style={s.rowText}>
              <Text style={[s.rowTitle, { color: c.text }]}>Grow on demand</Text>
              <Text style={[s.subText, { color: c.muted }]}>{canGrow ? "Scale up when a worker runs low on memory." : "Already on the largest machine size."}</Text>
            </View>
            <Switch
              value={growOn}
              disabled={!canGrow || busy === "grow"}
              onValueChange={(next) =>
                void runAction("grow", async () => {
                  void Haptics.selectionAsync();
                  await actions.updateBuild(build.id, { growOnDemand: next });
                })
              }
            />
          </View>
          {growOn && (
            <MachineSizeRow
              label="Largest size"
              detail="Maximum size a worker may grow to."
              value={sizeInfoOf(largestSizeOf(build)).label}
              options={growOptions}
              selected={largestSizeOf(build)}
              onSelect={(next) =>
                void runAction("maxSize", async () => {
                  void Haptics.selectionAsync();
                  const picked = next as MachineType;
                  await actions.updateBuild(build.id, { maxMachineType: picked === oneSizeUp(build.machineType) ? null : picked });
                })
              }
            />
          )}
        </>
      )}
    </PageSection>
  );
}

function BuildReposSection({ build, githubRepos, busy, runAction }: { build: BuildView; githubRepos: string[]; busy: string | null; runAction: RunAction }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [addingRepo, setAddingRepo] = useState(false);
  const [customRepo, setCustomRepo] = useState("");
  const existing = new Set(build.repos.map((r) => r.repo));
  const available = githubRepos.filter((r) => !existing.has(r));

  const addRepo = (repo: string) => {
    const trimmed = repo.trim();
    if (!trimmed || existing.has(trimmed)) return;
    void runAction("repo", async () => {
      void Haptics.selectionAsync();
      await actions.updateBuild(build.id, { repos: [...build.repos, { repo: trimmed }] });
      setCustomRepo("");
      setAddingRepo(false);
    });
  };

  const removeRepo = (repo: string) => {
    Alert.alert(`Remove ${repoName(repo)}?`, "It will no longer be cloned into this build.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => void runAction("repo", () => actions.updateBuild(build.id, { repos: build.repos.filter((r) => r.repo !== repo) })),
      },
    ]);
  };

  return (
    <PageSection
      title="Repositories"
      count={build.repos.length}
      action={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add repository"
          hitSlop={10}
          onPress={() => {
            void Haptics.selectionAsync();
            setAddingRepo((v) => !v);
          }}
        >
          <Text style={[s.sectionAction, { color: c.brand }]}>{addingRepo ? "Done" : "Add"}</Text>
        </Pressable>
      }
    >
      {build.repos.length === 0 && !addingRepo ? (
        <View style={s.emptyRow}>
          <Text style={[s.subText, { color: c.muted }]}>No repositories attached yet.</Text>
        </View>
      ) : null}
      {build.repos.map((r) => (
        <View key={r.repo} style={s.infoRow}>
          <Icon icon={FolderTree} size={17} color={c.muted} />
          <View style={s.rowText}>
            <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
              {repoName(r.repo)}
            </Text>
            <Text numberOfLines={1} style={[s.subText, { color: c.muted }]}>
              {[r.repo, r.branch ? `branch ${r.branch}` : undefined].filter(Boolean).join(" · ")}
            </Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${r.repo}`} hitSlop={10} onPress={() => removeRepo(r.repo)} style={s.iconBtn}>
            <Icon icon={X} size={15} color={c.muted} />
          </Pressable>
        </View>
      ))}
      {addingRepo && (
        <View style={s.inlineForm}>
          <View style={s.inlineInputRow}>
            <TextInput
              value={customRepo}
              onChangeText={setCustomRepo}
              placeholder="owner/repository"
              placeholderTextColor={c.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="done"
              onSubmitEditing={() => addRepo(customRepo)}
              style={[s.textInput, { color: c.text, backgroundColor: c.fill }]}
            />
            <Pressable
              accessibilityRole="button"
              disabled={!customRepo.trim() || busy === "repo"}
              onPress={() => addRepo(customRepo)}
              style={[s.inlineSaveBtn, { backgroundColor: c.brand, opacity: !customRepo.trim() ? 0.45 : 1 }]}
            >
              <Text style={s.inlineSaveText}>Add</Text>
            </Pressable>
          </View>
          {available.length > 0 && (
            <View style={s.repoSuggestions}>
              {available.slice(0, 8).map((r) => (
                <Pressable key={r} onPress={() => addRepo(r)} style={({ pressed }) => [s.repoChip, { backgroundColor: pressed ? c.selected : c.fill }]}>
                  <Icon icon={Plus} size={13} color={c.muted} />
                  <Text numberOfLines={1} style={[s.repoChipText, { color: c.text }]}>
                    {repoName(r)}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}
        </View>
      )}
    </PageSection>
  );
}

function BuildVarsSection({ build, busy, runAction }: { build: BuildView; busy: string | null; runAction: RunAction }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [editingVar, setEditingVar] = useState<{ name: string; secret: boolean; buildTime: boolean; isNew: boolean } | null>(null);

  return (
    <PageSection
      title="Variables & secrets"
      count={build.vars.length}
      action={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Add variable"
          hitSlop={10}
          onPress={() => {
            void Haptics.selectionAsync();
            setEditingVar((prev) => (prev?.isNew ? null : { name: "", secret: true, buildTime: false, isNew: true }));
          }}
        >
          <Text style={[s.sectionAction, { color: c.brand }]}>{editingVar?.isNew ? "Cancel" : "Add"}</Text>
        </Pressable>
      }
    >
      {build.vars.length === 0 && !editingVar ? (
        <View style={s.emptyRow}>
          <Text style={[s.subText, { color: c.muted }]}>No environment variables configured.</Text>
        </View>
      ) : null}
      {build.vars.map((v) => (
        <VarRow
          key={v.name}
          item={v}
          onEdit={() => setEditingVar({ name: v.name, secret: v.secret, buildTime: v.buildTime, isNew: false })}
          onDelete={() =>
            Alert.alert(`Remove ${v.name}?`, undefined, [
              { text: "Cancel", style: "cancel" },
              { text: "Remove", style: "destructive", onPress: () => void runAction(`var:${v.name}`, () => actions.deleteBuildVar(build.id, v.name)) },
            ])
          }
        />
      ))}
      {editingVar && (
        <VarEditor
          initial={editingVar}
          busy={busy === "var-save"}
          onCancel={() => setEditingVar(null)}
          onSave={(name, value, secret, buildTime) =>
            void runAction("var-save", async () => {
              await actions.setBuildVar(build.id, name, { value, secret, buildTime });
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setEditingVar(null);
            })
          }
        />
      )}
    </PageSection>
  );
}

function BuildScriptSection({ build, busy, runAction }: { build: BuildView; busy: string | null; runAction: RunAction }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [editingScript, setEditingScript] = useState(false);
  const [scriptDraft, setScriptDraft] = useState("");

  return (
    <PageSection
      title="Setup script"
      action={
        <Pressable
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => {
            void Haptics.selectionAsync();
            if (!editingScript) {
              setScriptDraft(build.setupScript);
              setEditingScript(true);
            } else {
              setEditingScript(false);
            }
          }}
        >
          <Text style={[s.sectionAction, { color: c.brand }]}>{editingScript ? "Cancel" : "Edit"}</Text>
        </Pressable>
      }
    >
      {editingScript ? (
        <View style={s.inlineForm}>
          <TextInput
            value={scriptDraft}
            onChangeText={setScriptDraft}
            multiline
            placeholder="pnpm install"
            placeholderTextColor={c.muted}
            autoCapitalize="none"
            autoCorrect={false}
            style={[s.scriptInput, { color: c.text, backgroundColor: c.fill }]}
          />
          <ActionButton
            size="sm"
            label="Save setup script"
            isPending={busy === "script"}
            disabled={busy === "script"}
            onPress={() =>
              void runAction("script", async () => {
                await actions.updateBuild(build.id, { setupScript: scriptDraft });
                void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                setEditingScript(false);
              })
            }
          />
        </View>
      ) : (
        <View style={s.scriptPreview}>
          <Text numberOfLines={6} style={[s.monoText, { color: build.setupScript.trim() ? c.text : c.muted }]}>
            {build.setupScript.trim() || "No setup script configured."}
          </Text>
        </View>
      )}
    </PageSection>
  );
}

function BuildRunsSection({ buildId, runs, expandedRunId, onToggleRun }: { buildId: string; runs: RunView[] | undefined; expandedRunId: string | null; onToggleRun: (id: string) => void }) {
  const c = useColors();
  return (
    <PageSection title="Recent runs" count={runs?.length}>
      {runs === undefined ? (
        <View style={s.emptyRow}>
          <ActivityIndicator size="small" color={c.muted} />
        </View>
      ) : runs.length === 0 ? (
        <View style={s.emptyRow}>
          <Text style={[s.subText, { color: c.muted }]}>No runs yet.</Text>
        </View>
      ) : (
        runs.slice(0, 10).map((run) => {
          const expanded = expandedRunId === run.id;
          return (
            <View key={run.id}>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  void Haptics.selectionAsync();
                  onToggleRun(run.id);
                }}
                style={({ pressed }) => [s.runRow, pressed && { backgroundColor: c.fill }]}
              >
                <StatusDot tone={runStatusTone(run)} />
                <View style={s.rowText}>
                  <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                    {run.kind === "trial" ? "Trial" : "Image"} · {runStatusLabel(run)}
                  </Text>
                  <Text numberOfLines={1} style={[s.subText, { color: run.status === "failed" ? c.danger : c.muted }]}>
                    {[runStarterLabel(run), runDurationLabel(run), ago(run.createdAt)].filter(Boolean).join(" · ")}
                  </Text>
                </View>
                <Icon icon={expanded ? ChevronDown : ChevronRight} size={14} color={c.muted} />
              </Pressable>
              {expanded && <RunLogViewer buildId={buildId} run={run} />}
            </View>
          );
        })
      )}
    </PageSection>
  );
}

function MachineSizeRow({
  label,
  detail,
  value,
  options,
  selected,
  onSelect,
}: {
  label: string;
  detail: string;
  value: string;
  options: { value: string; label: string }[];
  selected: string;
  onSelect: (value: string) => void;
}) {
  const c = useColors();
  const [open, setOpen] = useState(false);

  if (Platform.OS === "ios") {
    return (
      <View style={s.switchRow}>
        <View style={s.rowText}>
          <Text style={[s.rowTitle, { color: c.text }]}>{label}</Text>
          <Text style={[s.subText, { color: c.muted }]}>{detail}</Text>
        </View>
        <Host matchContents>
          <Menu label={value}>
            {options.map((opt) => (
              <SwiftButton key={opt.value} label={opt.label} systemImage={opt.value === selected ? "checkmark" : undefined} onPress={() => onSelect(opt.value)} />
            ))}
          </Menu>
        </Host>
      </View>
    );
  }

  return (
    <View>
      <Pressable onPress={() => setOpen((v) => !v)} style={({ pressed }) => [s.switchRow, pressed && { backgroundColor: c.fill }]}>
        <View style={s.rowText}>
          <Text style={[s.rowTitle, { color: c.text }]}>{label}</Text>
          <Text style={[s.subText, { color: c.muted }]}>{detail}</Text>
        </View>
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

function DraftCard({
  build,
  draft,
  busy,
  onOpenWorker,
  onApprove,
  onReject,
}: {
  build: BuildView;
  draft: DraftView;
  busy: boolean;
  onOpenWorker: () => void;
  onApprove: () => void;
  onReject: () => void;
}) {
  const c = useColors();
  const changes: string[] = [];
  if (draft.spec.machineType !== build.machineType) changes.push(`Size → ${sizeInfoOf(draft.spec.machineType).label}`);
  if (draft.spec.setupScript !== build.setupScript) changes.push("Setup script updated");
  if (JSON.stringify(draft.spec.repos) !== JSON.stringify(build.repos)) changes.push(`${draft.spec.repos.length} repositories`);
  if (JSON.stringify(draft.spec.services) !== JSON.stringify(build.services)) changes.push(`${draft.spec.services.length} services`);
  if (draft.vars.length > 0) changes.push(`${draft.vars.length} ${draft.vars.length === 1 ? "variable" : "variables"}`);

  return (
    <View style={s.draftWrap}>
      <View style={s.draftHead}>
        <Text style={[s.rowTitle, { color: c.text }]}>{draft.note ? firstLineOf(draft.note) : "Proposed machine update"}</Text>
        <Pressable accessibilityRole="button" hitSlop={8} onPress={onOpenWorker}>
          <Text style={[s.subText, { color: c.brand }]}>From {draft.dorkTitle || "worker"} →</Text>
        </Pressable>
      </View>
      {changes.length > 0 && (
        <View style={s.badgeWrap}>
          {changes.map((item) => (
            <QuietBadge key={item} label={item} />
          ))}
        </View>
      )}
      {draft.stale && <Text style={[s.subText, { color: c.danger }]}>Build changed since this draft was started.</Text>}
      <View style={s.draftActions}>
        <View style={s.flexBtn}>
          <ActionButton size="sm" intent="outline" label="Reject" disabled={busy} onPress={onReject} />
        </View>
        <View style={s.flexBtn}>
          <ActionButton size="sm" intent="primary" label="Approve & build" isPending={busy} disabled={busy || draft.stale} onPress={onApprove} />
        </View>
      </View>
    </View>
  );
}

function VarRow({ item, onEdit, onDelete }: { item: BuildVarView; onEdit: () => void; onDelete: () => void }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" onPress={onEdit} style={({ pressed }) => [s.infoRow, pressed && { backgroundColor: c.fill }]}>
      <Icon icon={KeyRound} size={16} color={item.requested ? c.danger : c.muted} />
      <View style={s.rowText}>
        <View style={s.titleInline}>
          <Text numberOfLines={1} style={[s.monoTitle, { color: c.text }]}>
            {item.name}
          </Text>
          {item.requested ? <QuietBadge label="Needed" tone="warning" /> : null}
          {item.secret ? <QuietBadge label="Secret" /> : null}
          {item.buildTime ? <QuietBadge label="Build-time" /> : null}
        </View>
        <Text numberOfLines={1} style={[s.subText, { color: c.muted }]}>
          {item.requested ? "Tap to fill in value" : item.secret ? "•••••••• (tap to replace)" : (item.value ?? "")}
        </Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={`Delete ${item.name}`} hitSlop={10} onPress={onDelete} style={s.iconBtn}>
        <Icon icon={Trash2Fallback} size={15} color={c.muted} />
      </Pressable>
    </Pressable>
  );
}

function VarEditor({
  initial,
  busy,
  onCancel,
  onSave,
}: {
  initial: { name: string; secret: boolean; buildTime: boolean; isNew: boolean };
  busy: boolean;
  onCancel: () => void;
  onSave: (name: string, value: string, secret: boolean, buildTime: boolean) => void;
}) {
  const c = useColors();
  const [name, setName] = useState(initial.name);
  const [value, setValue] = useState("");
  const [secret, setSecret] = useState(initial.secret);
  const [buildTime, setBuildTime] = useState(initial.buildTime);
  const cleanName = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]/g, "_");
  const valid = /^[A-Z_][A-Z0-9_]*$/.test(cleanName) && value.length > 0;

  return (
    <View style={s.inlineForm}>
      <Text style={[s.formHeading, { color: c.text }]}>{initial.isNew ? "New variable" : `Update ${initial.name}`}</Text>
      {initial.isNew && (
        <View style={[s.fieldBox, { backgroundColor: c.fill }]}>
          <FormField label="Variable name" initial={name} placeholder="API_KEY" autoFocus onChange={setName} />
        </View>
      )}
      <View style={[s.fieldBox, { backgroundColor: c.fill }]}>
        <FormField label="Value" placeholder={secret ? "Secret value" : "Value"} secure={secret} autoFocus={!initial.isNew} onChange={setValue} />
      </View>
      <View style={s.toggleMiniRow}>
        <Text style={[s.subText, { color: c.text }]}>Secret (masked & encrypted)</Text>
        <Switch value={secret} onValueChange={setSecret} />
      </View>
      <View style={s.toggleMiniRow}>
        <Text style={[s.subText, { color: c.text }]}>Available during build</Text>
        <Switch value={buildTime} onValueChange={setBuildTime} />
      </View>
      <View style={s.draftActions}>
        <View style={s.flexBtn}>
          <ActionButton size="sm" intent="outline" label="Cancel" disabled={busy} onPress={onCancel} />
        </View>
        <View style={s.flexBtn}>
          <ActionButton size="sm" intent="primary" label="Save" isPending={busy} disabled={!valid || busy} onPress={() => onSave(cleanName, value, secret, buildTime)} />
        </View>
      </View>
    </View>
  );
}

function RunLogViewer({ buildId, run }: { buildId: string; run: RunView }) {
  const dark = useIsDark();
  const client = useDorksClient();
  const [logText, setLogText] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [logError, setLogError] = useState<string>();

  const active = run.status === "running" || run.status === "queued";

  useEffect(() => {
    let live = true;
    let offset = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const poll = async () => {
      try {
        const res = await client.runLog(buildId, run.id, offset);
        if (!live) return;
        if (res.text) {
          setLogText((prev) => (offset === 0 ? res.text : prev + res.text));
        }
        offset = res.next;
        setLoading(false);
        if (active && !res.done) {
          timer = setTimeout(() => void poll(), 1800);
        }
      } catch (e) {
        if (!live) return;
        setLogError(errorText(e));
        setLoading(false);
      }
    };

    void poll();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [client, buildId, run.id, active]);

  const lines = useMemo(() => {
    const trimmed = logText.trim();
    if (!trimmed) return "";
    const all = trimmed.split("\n");
    return all.length > 120 ? all.slice(-120).join("\n") : trimmed;
  }, [logText]);

  return (
    <View style={[s.logBox, { backgroundColor: dark ? "#050505" : "#151618" }]}>
      {run.error ? <Text style={[s.logErrorText, { color: "#fca5a5" }]}>{run.error}</Text> : null}
      {loading ? (
        <ActivityIndicator size="small" color="#9ca3af" />
      ) : logError ? (
        <Text style={s.logMuted}>{logError}</Text>
      ) : lines ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Text selectable style={s.logMono}>
            {lines}
          </Text>
        </ScrollView>
      ) : (
        <Text style={s.logMuted}>No log output yet.</Text>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  loadingWrap: { flexGrow: 1 },
  spinner: { marginTop: 48 },
  goneText: { textAlign: "center", marginTop: 48, fontSize: size.ui },
  body: { paddingHorizontal: 16, gap: 18 },
  statusCard: { padding: 16, gap: 14 },
  statusTop: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  statusTextWrap: { flex: 1, minWidth: 0, gap: 3 },
  statusTitle: { fontSize: 16, lineHeight: 21, fontWeight: "500" },
  subText: { fontSize: size.small, lineHeight: 18 },
  progressWrap: { gap: 6 },
  progressTrack: { height: 5, borderRadius: 2.5, overflow: "hidden" },
  progressFill: { height: "100%", borderRadius: 2.5 },
  progressText: { fontSize: 12, fontVariant: ["tabular-nums"] },
  actionBar: { gap: 8 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 11 },
  infoRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10 },
  runRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 54, paddingHorizontal: 16, paddingVertical: 10 },
  rowText: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "500" },
  titleInline: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  monoTitle: { fontSize: 14, lineHeight: 19, fontFamily: size.mono, fontWeight: "500" },
  monoText: { fontSize: 13, lineHeight: 19, fontFamily: size.mono },
  monoSmall: { fontSize: 12.5, lineHeight: 17, fontFamily: size.mono },
  valueText: { fontSize: 15, fontWeight: "500" },
  sectionAction: { fontSize: 14.5, fontWeight: "500" },
  emptyRow: { padding: 16 },
  iconBtn: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  inlineForm: { padding: 14, gap: 10 },
  inlineInputRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  textInput: { flex: 1, height: 42, borderRadius: 12, borderCurve: "continuous", paddingHorizontal: 12, fontSize: 16 },
  inlineSaveBtn: { height: 42, paddingHorizontal: 16, borderRadius: 12, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  inlineSaveText: { color: "#ffffff", fontSize: 15, fontWeight: "500" },
  repoSuggestions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  repoChip: { flexDirection: "row", alignItems: "center", gap: 5, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, borderCurve: "continuous" },
  repoChipText: { fontSize: 13.5, fontWeight: "500", maxWidth: 160 },
  formHeading: { fontSize: 14.5, fontWeight: "500" },
  fieldBox: { borderRadius: 12, borderCurve: "continuous", paddingHorizontal: 12, overflow: "hidden" },
  toggleMiniRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 2 },
  scriptInput: { minHeight: 112, borderRadius: 12, borderCurve: "continuous", padding: 12, fontSize: 14, lineHeight: 20, fontFamily: size.mono, textAlignVertical: "top" },
  scriptPreview: { padding: 14 },
  draftWrap: { padding: 14, gap: 10 },
  draftHead: { gap: 3 },
  badgeWrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  draftActions: { flexDirection: "row", gap: 10 },
  flexBtn: { flex: 1 },
  inlineOptions: { borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  optionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, minHeight: 44 },
  actionRow: { minHeight: 50, justifyContent: "center", paddingHorizontal: 16 },
  actionRowLabel: { fontSize: 16, lineHeight: 22 },
  logBox: { marginHorizontal: 12, marginBottom: 12, borderRadius: 14, borderCurve: "continuous", padding: 12, gap: 8 },
  logMono: { fontFamily: size.mono, fontSize: 11.5, lineHeight: 17, color: "#e5e7eb" },
  logErrorText: { fontSize: 12.5, lineHeight: 18 },
  logMuted: { fontSize: 12.5, color: "#9ca3af" },
});
