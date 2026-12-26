import type { BuildView, CreateDorkInput } from "@dorks/client";
type DorkLocation = NonNullable<CreateDorkInput["location"]>;
import { useBuilds, useDorks, useDorksClient, useGithubRepos, useSettings } from "@dorks/client/react";
import { claudeModelChoices } from "@dorks/shared";
import { BlurView } from "expo-blur";
import { useEffect, useMemo, useState } from "react";
import { Alert, Keyboard, ScrollView, StyleSheet, Text, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChatPage, useDockLift, type DrawerPanGesture } from "@/components/ChatPage";
import { Composer } from "@/components/Composer";
import { HEADER, HEADER_BUTTON, HeaderButton } from "@/components/HeaderChrome";
import { Icon } from "@/components/Icon";
import { X } from "@/components/icons";
import { ModelSheet, splitModelLabel } from "@/components/ModelSheet";
import { WorkspaceSheet } from "@/components/WorkspaceSheet";
import { repoName } from "@/lib/format";
import { isRememberableProvider, readLastModel, writeLastModel, type LastModel } from "@/lib/lastModel";
import { recordPendingMessage } from "@/lib/pendingMessages";
import { closePhotoSheet } from "@/lib/photos";
import { useColors, useIsDark } from "@/lib/theme";
import type { ThreadModel } from "@/lib/threadProtocol";
import { useWorkspace } from "@/lib/workspaces";

type Provider = NonNullable<CreateDorkInput["provider"]>;

const PROVIDER_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  devin: "Devin",
  opencode: "OpenCode",
};

/** The worker's title when the prompt spans multiple lines: its first line alone, matching web NewSessionForm. */
function taskTitle(text: string): string | undefined {
  const at = text.indexOf("\n");
  if (at < 0 || !text.slice(at + 1).trim()) return undefined;
  return text.slice(0, at).trim() || undefined;
}

function resolveBuildId(pickedBuildId: string | null | undefined, repo: string | null, builds: BuildView[] | undefined, defaultBuildId?: string | null) {
  if (pickedBuildId !== undefined) return pickedBuildId;
  if (!repo) return null;
  const built = (builds ?? []).filter((b) => !!b.image && (b.repos?.length ?? 0) > 0);
  const exact = built.find((b) => b.repos?.some((r) => r.repo === repo));
  if (exact) return exact.id;
  if (defaultBuildId && built.some((b) => b.id === defaultBuildId)) return defaultBuildId;
  return undefined;
}

function availableProvidersOf(settings: ReturnType<typeof useSettings>): Provider[] {
  const list: Provider[] = [];
  if (settings?.claudeToken || settings?.claudeInThread || !settings) list.push("claude");
  if (settings?.codexAccount && settings?.codexHosted !== false) list.push("codex");
  if (settings?.antigravityReady) list.push("antigravity");
  if (settings?.devinReady && settings?.devinAvailable) list.push("devin");
  return list.length ? list : ["claude"];
}

function providerChoicesOf(provider: Provider, settings: ReturnType<typeof useSettings>) {
  if (provider === "claude") return claudeModelChoices(settings?.claudeModels);
  if (provider === "antigravity") return settings?.antigravityModels ?? [];
  if (provider === "codex") return settings?.codexModels ?? [];
  return [];
}

function resolveModelChoice(providerChoices: ReturnType<typeof providerChoicesOf>, saved: LastModel | undefined) {
  const matched = saved?.model ? providerChoices.find((x) => x.model === saved.model) : undefined;
  // Drop a stale model id once this provider's real list has loaded; keep it while the list is still loading.
  const pickedModel = matched ? matched.model : providerChoices.length === 0 ? saved?.model : undefined;
  const activeChoice = matched ?? providerChoices[0];
  const pickedEffort = saved?.effort && (!activeChoice?.efforts?.length || activeChoice.efforts.some((e) => e === saved.effort)) ? saved.effort : undefined;
  return { pickedModel, pickedEffort, activeChoice };
}

function useNewWorkerModel(userId: string, settings: ReturnType<typeof useSettings>) {
  const availableProviders = useMemo(() => availableProvidersOf(settings), [settings]);
  const [selection, setSelection] = useState<LastModel | undefined>(() => readLastModel(userId));
  useEffect(() => {
    setSelection(readLastModel(userId));
  }, [userId]);

  // Keep the saved provider while settings are still loading so the chip does not flash back to Claude.
  const provider: Provider = selection?.provider && (!settings || availableProviders.includes(selection.provider)) ? selection.provider : availableProviders[0];
  const providerChoices = useMemo(() => providerChoicesOf(provider, settings), [provider, settings]);
  const { pickedModel, pickedEffort, activeChoice } = resolveModelChoice(providerChoices, selection?.provider === provider ? selection : undefined);

  const threadModel = useMemo<ThreadModel | undefined>(() => {
    if (!providerChoices.length) return undefined;
    return { provider, model: pickedModel, effort: pickedEffort, choices: providerChoices };
  }, [provider, pickedModel, pickedEffort, providerChoices]);
  const chipParts = activeChoice ? splitModelLabel(activeChoice.name, pickedEffort) : { label: PROVIDER_LABELS[provider] ?? provider, detail: undefined };

  const selectProvider = (next: string) => {
    if (!isRememberableProvider(next)) return;
    const saved: LastModel = { provider: next };
    setSelection(saved);
    writeLastModel(userId, saved);
  };

  const selectModel = (m: string, e?: string) => {
    const saved: LastModel = {
      provider: isRememberableProvider(provider) ? provider : "claude",
      model: m || undefined,
      effort: e,
    };
    setSelection(saved);
    writeLastModel(userId, saved);
  };

  return { availableProviders, provider, pickedModel, pickedEffort, threadModel, chipParts, selectProvider, selectModel };
}

/**
 * New coding worker page inside the full-height White Island (matching web's NewSessionForm):
 * centered heading, repository/build and agent picker pills, and the same native Composer at the bottom.
 */
export function NewWorkerPage({
  initialRepo,
  gesture,
  overlay,
  onClose,
  onCreated,
}: {
  initialRepo?: string;
  gesture?: DrawerPanGesture;
  /** Renders as a minimal blurred overlay over the full-page navbar with a top-right X button and auto-focused composer. */
  overlay?: boolean;
  onClose?: () => void;
  onCreated: (id: string) => void;
}) {
  const dark = useIsDark();
  const insets = useSafeAreaInsets();
  const [focusKey, setFocusKey] = useState<number>();
  useEffect(() => {
    if (!overlay) return;
    const timer = setTimeout(() => setFocusKey(Date.now()), 80);
    return () => clearTimeout(timer);
  }, [overlay]);
  const { user, org } = useWorkspace();
  const { actions } = useDorksClient();
  const dorks = useDorks(false);
  const builds = useBuilds();
  const github = useGithubRepos();
  const settings = useSettings();

  // Available repositories: recent chats first, then builds' repos, then GitHub repos.
  const repos = useMemo<string[]>(() => {
    const recent = (dorks ?? []).map((d) => d.repo).filter((r): r is string => !!r);
    const buildRepos = (builds ?? []).flatMap((b) => (b.repos ?? []).map((r) => r.repo));
    return [...new Set([...recent, ...buildRepos, ...(github?.repos ?? [])])];
  }, [dorks, builds, github]);

  const [pickedRepo, setPickedRepo] = useState<string | null | undefined>(initialRepo);
  const [pickedBuildId, setPickedBuildId] = useState<string | null | undefined>(undefined);
  const [location, setLocation] = useState<DorkLocation>("cloud");
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const repo: string | null = pickedRepo === undefined ? (initialRepo ?? repos[0] ?? null) : pickedRepo;

  const buildId = useMemo(() => resolveBuildId(pickedBuildId, repo, builds, settings?.defaultBuildId), [pickedBuildId, repo, builds, settings?.defaultBuildId]);

  const activeBuild = useMemo(() => (builds ?? []).find((b) => b.id === buildId), [builds, buildId]);
  const targetLabel = activeBuild?.name ?? (repo ? repoName(repo) : "a workspace");

  const { availableProviders, provider, pickedModel, pickedEffort, threadModel, chipParts, selectProvider, selectModel } = useNewWorkerModel(user.id, settings);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [error, setError] = useState<string>();

  const openWorkspaceSheet = () => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    closePhotoSheet();
    setWorkspaceOpen(true);
  };

  const openModelSheet = () => {
    Keyboard.dismiss();
    void KeyboardController.dismiss();
    closePhotoSheet();
    setModelSheetOpen(true);
  };

  const handleSelectBuild = (build: BuildView) => {
    setPickedBuildId(build.id);
    if (build.repos?.[0]?.repo) setPickedRepo(build.repos[0].repo);
  };

  const handleSelectRepo = (next: string | null) => {
    setPickedBuildId(undefined);
    setPickedRepo(next);
  };

  const handleSend = async (message: string, parts: { text: string }) => {
    setError(undefined);
    try {
      const { id } = await actions.createDork({
        mode: "code",
        repo: repo ?? undefined,
        buildId,
        location,
        provider,
        model: pickedModel || undefined,
        effort: pickedEffort || undefined,
        message,
        title: taskTitle(parts.text),
      });
      if (isRememberableProvider(provider)) {
        writeLastModel(user.id, { provider, model: pickedModel || undefined, effort: pickedEffort || undefined });
      }
      recordPendingMessage(user.id, id, message);
      onCreated(id);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      Alert.alert("Could not start worker", msg);
      return false;
    }
  };

  const topHeader = <NewWorkerHeader top={insets.top} onClose={onClose} />;

  const body = (
    <ChatPage
      background="transparent"
      topInset={0}
      gesture={gesture}
      composer={
        <Composer
          // Per workspace: an uploaded image belongs to the one it went to.
          draftKey={`new.${org?.id ?? ""}`}
          busy={false}
          focusKey={focusKey}
          placeholder="Ask anything, or start a worker…"
          error={error}
          modelChip={{ label: chipParts.label, detail: chipParts.detail, onPress: openModelSheet }}
          onSend={(message, parts) => handleSend(message, parts)}
        />
      }
    >
      {({ bottom }) => <NewWorkerPrompt topInset={insets.top + HEADER} bottomInset={bottom} targetLabel={targetLabel} onPressWorkspace={openWorkspaceSheet} />}
    </ChatPage>
  );

  const sheet = (
    <>
      <WorkspaceSheet
        visible={workspaceOpen}
        location={location}
        macAvailable={!!settings?.mac?.available}
        localAvailable={!!settings?.local?.available}
        builds={builds ?? []}
        selectedBuildId={buildId}
        repos={repos}
        selectedRepo={repo}
        onSelectLocation={setLocation}
        onSelectBuild={handleSelectBuild}
        onSelectRepo={handleSelectRepo}
        onClose={() => setWorkspaceOpen(false)}
      />
      <ModelSheet
        visible={modelSheetOpen}
        model={threadModel}
        providers={{
          list: availableProviders.map((id) => ({ id, label: PROVIDER_LABELS[id] ?? id })),
          active: provider,
          onPick: selectProvider,
        }}
        onPick={selectModel}
        onClose={() => setModelSheetOpen(false)}
      />
    </>
  );

  if (!overlay) {
    return (
      <View style={s.scroll}>
        {body}
        {onClose && topHeader}
        {sheet}
      </View>
    );
  }
  return (
    <View style={StyleSheet.absoluteFill}>
      <BlurView tint={dark ? "systemUltraThinMaterialDark" : "systemUltraThinMaterialLight"} intensity={88} style={StyleSheet.absoluteFill} />
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: dark ? "rgba(10,10,10,0.68)" : "rgba(255,255,255,0.72)" }]} />
      {body}
      {topHeader}
      {sheet}
    </View>
  );
}

function NewWorkerPrompt({ topInset, bottomInset, targetLabel, onPressWorkspace }: { topInset: number; bottomInset: number; targetLabel: string; onPressWorkspace: () => void }) {
  const c = useColors();
  const dockLift = useDockLift();
  const liftStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: -(dockLift ? dockLift.get() * 0.5 : 0) }],
  }));
  return (
    <ScrollView style={s.scroll} contentContainerStyle={[s.body, { paddingTop: topInset, paddingBottom: bottomInset + 24 }]} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
      <Animated.View style={[s.center, liftStyle]}>
        <Text style={[s.heading, { color: c.text }]}>
          What are we working on in{" "}
          <Text accessibilityRole="button" accessibilityLabel={`Change workspace: ${targetLabel}`} onPress={onPressWorkspace} style={[s.targetWord, { color: c.muted, textDecorationColor: c.muted }]}>
            {targetLabel}
          </Text>
          ?
        </Text>
      </Animated.View>
    </ScrollView>
  );
}

function NewWorkerHeader({ top, onClose }: { top: number; onClose?: () => void }) {
  const c = useColors();
  return (
    <View pointerEvents="box-none" style={[s.topBar, { top }]}>
      <View style={s.headerSpacer} />
      <Text numberOfLines={1} style={[s.headerTitle, { color: c.text }]}>
        New worker
      </Text>
      {onClose ? (
        <HeaderButton
          label="Close new worker"
          onPress={() => {
            Keyboard.dismiss();
            void KeyboardController.dismiss();
            closePhotoSheet();
            onClose();
          }}
        >
          <Icon icon={X} size={19} color={c.text} />
        </HeaderButton>
      ) : (
        <View style={s.headerSpacer} />
      )}
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  topBar: {
    position: "absolute",
    left: 0,
    right: 0,
    height: HEADER,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    zIndex: 20,
    gap: 10,
  },
  headerSpacer: { width: HEADER_BUTTON, height: HEADER_BUTTON },
  headerTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: "500", textAlign: "center", letterSpacing: -0.2 },
  body: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 24 },
  center: { alignItems: "center", paddingBottom: 40 },
  heading: { fontSize: 26, lineHeight: 35, fontWeight: "400", textAlign: "center", letterSpacing: -0.4 },
  targetWord: { textDecorationLine: "underline", fontWeight: "400" },
});
