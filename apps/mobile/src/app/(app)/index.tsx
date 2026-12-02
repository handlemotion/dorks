import type { Dork, Settings } from "@dorks/client";
import { useBuilds, useConnection, useDork, useDorks, useDorksClient, useGithubRepos, useSettingsState } from "@dorks/client/react";
import { useState, type ReactNode } from "react";
import { Picker, Section, Text as UIText } from "@expo/ui/swift-ui";
import { pickerStyle, tag } from "@expo/ui/swift-ui/modifiers";
import { GlassView } from "expo-glass-effect";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChatTabs, SessionTabs } from "@/components/ChatTabs";
import { WorkspaceSetup } from "@/components/WorkspaceSetup";
import { Composer } from "@/components/Composer";
import { BuildMenu, ModelMenu, RepoMenu } from "@/components/ComposerMenus";
import { SessionThread } from "@/components/SessionThread";
import { useCurrentChat } from "@/lib/chat";
import { greeting } from "@/lib/format";
import { type as size, useColors } from "@/lib/theme";

/** Reserve the space the system keyboard occupies as it moves so the transcript ends above the composer. */
function ChatPage({ children }: { children: ReactNode }) {
  return (
    <SafeAreaView edges={["bottom"]} style={s.fill}>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={s.fill}>
        {children}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export default function ChatScreen() {
  const { dorkId } = useCurrentChat();
  return dorkId ? (
    <SessionScreen key={dorkId} dorkId={dorkId} />
  ) : (
    <ChatTabs>
      <NewChat />
    </ChatTabs>
  );
}

function SessionScreen({ dorkId }: { dorkId: string }) {
  const dork = useDork(dorkId);
  return (
    <SessionTabs dorkId={dorkId} dork={dork}>
      <ChatPage>
        <SessionThread id={dorkId} />
      </ChatPage>
    </SessionTabs>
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
  const github = useGithubRepos();
  const builds = (useBuilds() ?? []).filter((b) => b.image);
  const recent = useDorks()?.[0]?.repo;
  const [repo, setRepo] = useState<string>();
  const [pickedProvider, setProvider] = useState<Agent>();
  const provider = pickedProvider === "devin" && !settings?.devinReady ? defaultAgent(settings) : (pickedProvider ?? defaultAgent(settings));
  const [model, setModel] = useState<{ model: string | null; effort: string | null }>({ model: null, effort: null });
  const [buildId, setBuildId] = useState<string>();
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
            <UIText key={choice} modifiers={[tag(choice)]}>
              {AGENTS[choice]}
            </UIText>
          ))}
      </Picker>
    </Section>
  );
}

function NewChat() {
  const c = useColors();
  const { actions } = useDorksClient();
  const { setDorkId } = useCurrentChat();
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
    setDorkId(id);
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
        <RecentChats onOpen={setDorkId} />
      </ScrollView>
      <Composer busy={false} onSend={start} menu={menu} modelMenu={modelMenu} />
    </ChatPage>
  );
}

/** The latest chat as a glass card, with the next one peeking out under it, like a notification stack. */
function RecentChats({ onOpen }: { onOpen: (id: string) => void }) {
  const c = useColors();
  const dorks = useDorks();
  const latest = dorks?.[0];
  if (!latest) return null;
  return (
    <Pressable onPress={() => onOpen(latest.id)} accessibilityRole="button" style={s.stack}>
      {(dorks?.length ?? 0) > 1 && <GlassView style={[s.card, s.behind]} />}
      <GlassView isInteractive style={[s.card, s.front]}>
        <Text style={s.icon}>{latest.icon ?? "💬"}</Text>
        <View style={s.cardText}>
          <Text numberOfLines={1} style={[s.cardTitle, { color: c.text }]}>
            {latest.title}
          </Text>
          {latest.preview ? (
            <Text numberOfLines={1} style={[s.cardTitle, { color: c.muted }]}>
              {latest.preview}
            </Text>
          ) : null}
        </View>
      </GlassView>
    </Pressable>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  center: { flexGrow: 1, justifyContent: "center", gap: 22, paddingHorizontal: 28, paddingVertical: 12 },
  greeting: { alignItems: "center", gap: 2 },
  hello: { fontSize: 20, lineHeight: 26, textAlign: "center" },
  error: { fontSize: size.small, paddingHorizontal: 10 },
  stack: { paddingBottom: 10 },
  card: { borderRadius: 24 },
  front: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingVertical: 16 },
  behind: { position: "absolute", left: 14, right: 14, top: 10, bottom: 0 },
  icon: { fontSize: 30 },
  cardText: { flex: 1, gap: 2 },
  cardTitle: { fontSize: 16, lineHeight: 21 },
});
