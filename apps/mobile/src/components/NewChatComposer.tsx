import type { Dork, Settings } from "@dorks/client";
import { useBuilds, useConnection, useDorks, useDorksClient, useGithubRepos, useSettingsState } from "@dorks/client/react";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { HStack, Picker, Section, Text as UIText } from "@expo/ui/swift-ui";
import { pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { StyleSheet, Text } from "react-native";
import { Composer } from "@/components/Composer";
import { BuildMenu, ModelMenu, ProviderMark, RepoMenu } from "@/components/ComposerMenus";
import { WorkspaceSetup } from "@/components/WorkspaceSetup";
import { type as size, useColors } from "@/lib/theme";

/** Where a new chat starts: a group's + on the home page picks its repository or build. */
export type NewChatPreset = { repo?: string; buildId?: string; at: number };

const AGENTS = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", devin: "Devin" } as const;
type Agent = keyof typeof AGENTS;

function modelsFor(provider: Dork["provider"], settings?: Settings) {
  switch (provider) {
    case "claude":
      return settings?.claudeModels ?? [];
    case "codex":
      return settings?.codexModels ?? [];
    case "antigravity":
      return settings?.antigravityModels ?? [];
    default:
      return [];
  }
}

function defaultAgent(settings?: Settings): Agent {
  if (settings?.claudeToken) return "claude";
  if (settings?.codexAccount) return "codex";
  if (settings?.antigravityReady) return "antigravity";
  return settings?.devinReady ? "devin" : "claude";
}

function useNewChatOptions(settings?: Settings, preset?: NewChatPreset) {
  const github = useGithubRepos();
  const builds = (useBuilds() ?? []).filter((b) => b.image);
  const recent = useDorks()?.[0]?.repo;
  const [repo, setRepo] = useState<string | undefined>();
  const [pickedProvider, setProvider] = useState<Agent>();
  const provider = pickedProvider === "devin" && !settings?.devinReady ? defaultAgent(settings) : (pickedProvider ?? defaultAgent(settings));
  const [model, setModel] = useState<{ model: string | null; effort: string | null }>({ model: null, effort: null });
  const [buildId, setBuildId] = useState<string | undefined>();
  useEffect(() => {
    if (!preset) return;
    setRepo(preset.repo);
    setBuildId(preset.buildId);
  }, [preset]);
  const chosenRepo = repo ?? (recent && github?.repos.includes(recent) ? recent : "");
  const chosenBuild = buildId ?? settings?.defaultBuildId ?? "";
  const menu = (
    <>
      <RepoMenu repos={github?.repos ?? []} value={chosenRepo} onChange={setRepo} />
      <BuildMenu builds={builds} value={chosenBuild} onChange={setBuildId} />
    </>
  );
  const modelMenu = (
    <ModelMenu
      choices={modelsFor(provider, settings)}
      model={model.model ?? undefined}
      effort={model.effort ?? undefined}
      onChange={(m, e) => setModel({ model: m, effort: e })}
      agent={AGENTS[provider]}
      provider={provider}
      agentPicker={
        <AgentPicker
          provider={provider}
          devinReady={!!settings?.devinReady}
          onChange={(choice) => {
            setProvider(choice);
            setModel({ model: null, effort: null });
          }}
        />
      }
    />
  );
  return { provider, chosenRepo, chosenBuild, model, menu, modelMenu };
}

function AgentPicker({ provider, devinReady, onChange }: { provider: Agent; devinReady: boolean; onChange: (choice: Agent) => void }) {
  return (
    <Section title="Agent">
      <Picker modifiers={[pickerStyle("inline")]} selection={provider} onSelectionChange={onChange}>
        {(Object.keys(AGENTS) as Agent[])
          .filter((choice) => choice !== "devin" || devinReady)
          .map((choice) => (
            <HStack key={choice} spacing={10} modifiers={[tag(choice)]}>
              <ProviderMark provider={choice} />
              <UIText>{AGENTS[choice]}</UIText>
            </HStack>
          ))}
      </Picker>
    </Section>
  );
}

/**
 * The home page's composer: sending starts a session with the chosen agent, repository and build, then opens it. While the workspace
 * still needs setting up, its checklist sits above.
 */
export function NewChatComposer({ preset }: { preset?: NewChatPreset }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const router = useRouter();
  const { data: settings, error: settingsError } = useSettingsState();
  const { live } = useConnection();
  const { chosenRepo, chosenBuild, provider, model, menu, modelMenu } = useNewChatOptions(settings, preset);
  const error = settingsError?.message ?? (live === "offline" ? "Reconnecting to the workspace…" : undefined);

  const start = async (message: string) => {
    const { id } = await actions.createDork({
      message,
      provider,
      location: "cloud",
      ...(chosenRepo ? { repo: chosenRepo, mode: "code" as const } : { mode: "nerd" as const }),
      model: model.model ?? undefined,
      effort: model.effort ?? undefined,
      buildId: chosenBuild || null,
    });
    router.push({ pathname: "/chat/[id]", params: { id } });
  };

  return (
    <Composer
      busy={false}
      onSend={start}
      menu={menu}
      modelMenu={modelMenu}
      placeholder="New chat"
      focusKey={preset?.at}
      above={
        <>
          {error && (
            <Text accessibilityRole="alert" style={[s.error, { color: c.danger }]}>
              {error}
            </Text>
          )}
          {settings && <WorkspaceSetup settings={settings} />}
        </>
      }
    />
  );
}

const s = StyleSheet.create({
  error: { fontSize: size.small, paddingHorizontal: 10 },
});
