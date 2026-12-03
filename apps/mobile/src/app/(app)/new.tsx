import type { Dork, Settings } from "@dorks/client";
import { useBuilds, useConnection, useDorks, useDorksClient, useGithubRepos, useSettingsState } from "@dorks/client/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useState } from "react";
import { HStack, Picker, Section, Text as UIText } from "@expo/ui/swift-ui";
import { pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { ChatPage } from "@/components/ChatPage";
import { ChatTabs } from "@/components/ChatTabs";
import { WorkspaceSetup } from "@/components/WorkspaceSetup";
import { Composer } from "@/components/Composer";
import { BuildMenu, ModelMenu, ProviderMark, RepoMenu } from "@/components/ComposerMenus";
import { greeting } from "@/lib/format";
import { type as size, useColors } from "@/lib/theme";

/** A new chat, pushed from the home page; a group's + there picks its repository or build. Sending opens the session in its place. */
export default function NewChatScreen() {
  return (
    <ChatTabs>
      <NewChat />
    </ChatTabs>
  );
}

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

function useNewChatOptions(settings?: Settings) {
  const params = useLocalSearchParams<{ repo?: string; buildId?: string }>();
  const github = useGithubRepos();
  const builds = (useBuilds() ?? []).filter((b) => b.image);
  const recent = useDorks()?.[0]?.repo;
  const [repo, setRepo] = useState<string | undefined>(params.repo);
  const [pickedProvider, setProvider] = useState<Agent>();
  const provider = pickedProvider === "devin" && !settings?.devinReady ? defaultAgent(settings) : (pickedProvider ?? defaultAgent(settings));
  const [model, setModel] = useState<{ model: string | null; effort: string | null }>({ model: null, effort: null });
  const [buildId, setBuildId] = useState<string | undefined>(params.buildId);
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

function NewChat() {
  const c = useColors();
  const { actions } = useDorksClient();
  const router = useRouter();
  const { data: settings, error: settingsError } = useSettingsState();
  const { live } = useConnection();
  const { chosenRepo, chosenBuild, provider, model, menu, modelMenu } = useNewChatOptions(settings);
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
    router.replace({ pathname: "/chat/[id]", params: { id } });
  };

  return (
    <ChatPage>
      <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={s.center}>
        <View style={s.greeting}>
          <Text style={[s.hello, { color: c.text }]}>{greeting()} 👋</Text>
          <Text style={[s.hello, { color: c.muted }]}>What are we tackling today?</Text>
        </View>
        {error && (
          <Text accessibilityRole="alert" style={[s.error, { color: c.danger }]}>
            {error}
          </Text>
        )}
        {settings && <WorkspaceSetup settings={settings} />}
      </ScrollView>
      <Composer busy={false} onSend={start} menu={menu} modelMenu={modelMenu} />
    </ChatPage>
  );
}

const s = StyleSheet.create({
  center: { flexGrow: 1, justifyContent: "center", gap: 22, paddingHorizontal: 28, paddingVertical: 12 },
  greeting: { alignItems: "center", gap: 2 },
  hello: { fontSize: 20, lineHeight: 26, textAlign: "center" },
  error: { fontSize: size.small, paddingHorizontal: 10 },
});
