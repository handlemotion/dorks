import type { CreateDorkInput } from "@dorks/client";
import { useBuilds, useDorks, useDorksClient, useGithubRepos, useSettings } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useMemo, useState } from "react";
import { ActionSheetIOS, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { ChatPage, type DrawerPanGesture } from "@/components/ChatPage";
import { Composer } from "@/components/Composer";
import { Glyph } from "@/components/Glass";
import { ChevronDown, Cpu, FolderTree } from "@/components/icons";
import { repoName } from "@/lib/format";
import { type as size, useColors } from "@/lib/theme";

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

/**
 * New coding worker page inside the full-height White Island (matching web's NewSessionForm):
 * centered heading, repository/build and agent picker pills, and the same native Composer at the bottom.
 */
export function NewWorkerPage({ initialRepo, gesture, onCreated }: { initialRepo?: string; gesture?: DrawerPanGesture; onCreated: (id: string) => void }) {
  const c = useColors();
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
  const repo: string | null = pickedRepo === undefined ? (initialRepo ?? repos[0] ?? null) : pickedRepo;

  // Match the chosen repo to a built build if one exists (else default build / base machine).
  const buildId = useMemo<string | null | undefined>(() => {
    if (!repo) return null;
    const built = (builds ?? []).filter((b) => !!b.image && (b.repos?.length ?? 0) > 0);
    const exact = built.find((b) => b.repos?.some((r) => r.repo === repo));
    if (exact) return exact.id;
    if (settings?.defaultBuildId && built.some((b) => b.id === settings.defaultBuildId)) return settings.defaultBuildId;
    return undefined;
  }, [repo, builds, settings?.defaultBuildId]);

  const availableProviders = useMemo<Provider[]>(() => {
    const list: Provider[] = [];
    if (settings?.claudeToken || settings?.claudeInThread || !settings) list.push("claude");
    if (settings?.codexAccount && settings?.codexHosted !== false) list.push("codex");
    if (settings?.antigravityReady) list.push("antigravity");
    if (settings?.devinReady && settings?.devinAvailable) list.push("devin");
    return list.length ? list : ["claude"];
  }, [settings]);

  const [pickedProvider, setPickedProvider] = useState<Provider | undefined>(undefined);
  const provider: Provider = pickedProvider && availableProviders.includes(pickedProvider) ? pickedProvider : availableProviders[0];
  const [error, setError] = useState<string>();

  const chooseRepo = () => {
    const choices = [...repos.slice(0, 14), null];
    const labels = [...repos.slice(0, 14).map((r) => (r === repo ? `${r} ✓` : r)), repo === null ? "No repository ✓" : "No repository"];
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ title: "Repository", options: [...labels, "Cancel"], cancelButtonIndex: labels.length }, (idx) => {
        if (idx >= 0 && idx < choices.length) {
          void Haptics.selectionAsync();
          setPickedRepo(choices[idx]);
        }
      });
      return;
    }
    const nextIdx = (choices.indexOf(repo) + 1) % choices.length;
    setPickedRepo(choices[nextIdx]);
  };

  const chooseProvider = () => {
    if (availableProviders.length <= 1) return;
    const labels = availableProviders.map((p) => `${PROVIDER_LABELS[p] ?? p}${p === provider ? " ✓" : ""}`);
    if (Platform.OS === "ios") {
      ActionSheetIOS.showActionSheetWithOptions({ title: "Agent", options: [...labels, "Cancel"], cancelButtonIndex: labels.length }, (idx) => {
        const picked = availableProviders[idx];
        if (picked) {
          void Haptics.selectionAsync();
          setPickedProvider(picked);
        }
      });
      return;
    }
    const nextIdx = (availableProviders.indexOf(provider) + 1) % availableProviders.length;
    setPickedProvider(availableProviders[nextIdx]);
  };

  const handleSend = async (message: string, parts: { text: string }) => {
    setError(undefined);
    try {
      const { id } = await actions.createDork({
        mode: "code",
        repo: repo ?? undefined,
        buildId,
        provider,
        message,
        title: taskTitle(parts.text),
      });
      onCreated(id);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      Alert.alert("Could not start worker", msg);
      return false;
    }
  };

  return (
    <ChatPage
      background={c.island}
      topInset={0}
      gesture={gesture}
      composer={<Composer busy={false} placeholder="Ask the agent to change your code…" error={error} onSend={(message, parts) => handleSend(message, parts)} />}
    >
      {({ bottom }) => (
        <ScrollView style={s.scroll} contentContainerStyle={[s.body, { paddingBottom: bottom + 24 }]} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
          <View style={s.center}>
            <Text style={[s.heading, { color: c.text }]}>What should we work on?</Text>
            <View style={s.pills}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={repo ? `Repository ${repo}` : "No repository"}
                onPress={chooseRepo}
                style={({ pressed }) => [s.pill, { backgroundColor: c.fill, borderColor: c.hairline }, pressed && { backgroundColor: c.selected }]}
              >
                <Glyph symbol="folder" icon={FolderTree} size={14} color={c.muted} />
                <Text numberOfLines={1} style={[s.pillText, { color: c.text }]}>
                  {repo ? repoName(repo) : "No repository"}
                </Text>
                <Glyph symbol="chevron.down" icon={ChevronDown} size={10} color={c.muted} />
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Agent ${PROVIDER_LABELS[provider] ?? provider}`}
                onPress={chooseProvider}
                disabled={availableProviders.length <= 1}
                style={({ pressed }) => [s.pill, { backgroundColor: c.fill, borderColor: c.hairline }, pressed && { backgroundColor: c.selected }]}
              >
                <Glyph symbol="cpu" icon={Cpu} size={14} color={c.muted} />
                <Text numberOfLines={1} style={[s.pillText, { color: c.text }]}>
                  {PROVIDER_LABELS[provider] ?? provider}
                </Text>
                {availableProviders.length > 1 && <Glyph symbol="chevron.down" icon={ChevronDown} size={10} color={c.muted} />}
              </Pressable>
            </View>
          </View>
        </ScrollView>
      )}
    </ChatPage>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  body: { flexGrow: 1, justifyContent: "center", paddingHorizontal: 20 },
  center: { alignItems: "center", gap: 18, paddingBottom: 40 },
  heading: { fontSize: 26, lineHeight: 34, fontWeight: "400", textAlign: "center", letterSpacing: -0.4 },
  pills: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 220,
  },
  pillText: { flexShrink: 1, fontSize: size.small, fontWeight: "500" },
});
