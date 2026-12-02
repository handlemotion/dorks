import type { Dork, Settings } from "@dorks/client";
import { useBuilds, useConnection, useDork, useDorkEvents, useDorks, useDorksClient, useGithubRepos, usePresence, useSettings, useSettingsState } from "@dorks/client/react";
import { useEffect, useState, type ReactNode } from "react";
import { Button as NativeButton, Menu } from "@expo/ui/swift-ui";
import { GlassView } from "expo-glass-effect";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { SafeAreaView } from "react-native-safe-area-context";
import { ChatTabs, SessionTabs } from "@/components/ChatTabs";
import { WorkspaceSetup } from "@/components/WorkspaceSetup";
import { Composer } from "@/components/Composer";
import { BuildMenu, ModelMenu, RepoMenu } from "@/components/ComposerMenus";
import { QueuedMessages } from "@/components/QueuedMessages";
import { StatusLine } from "@/components/StatusLine";
import { Thread } from "@/components/Thread";
import { useCurrentChat } from "@/lib/chat";
import { errorText, greeting } from "@/lib/format";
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
      {dork && <SessionChat dork={dork} />}
      {dork === null && <DeletedChat />}
    </SessionTabs>
  );
}

function DeletedChat() {
  const c = useColors();
  return (
    <View style={s.greeting}>
      <Text style={[s.hello, { color: c.muted }]}>Chat deleted</Text>
    </View>
  );
}

const AGENTS = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" } as const;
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
  return settings?.antigravityReady ? "antigravity" : "claude";
}

function useNewChatOptions(settings?: Settings) {
  const github = useGithubRepos();
  const builds = (useBuilds() ?? []).filter((b) => b.image);
  const recent = useDorks()?.[0]?.repo;
  const [repo, setRepo] = useState<string>();
  const [pickedProvider, setProvider] = useState<Agent>();
  const provider = pickedProvider ?? defaultAgent(settings);
  const [model, setModel] = useState<{ model: string | null; effort: string | null }>({ model: null, effort: null });
  const [buildId, setBuildId] = useState<string>();
  const chosenRepo = repo ?? (recent && github?.repos.includes(recent) ? recent : "");
  const chosenBuild = buildId ?? settings?.defaultBuildId ?? "";
  const menu = (
    <>
      <RepoMenu repos={github?.repos ?? []} value={chosenRepo} onChange={setRepo} />
      <AgentMenu
        provider={provider}
        onChange={(choice) => {
          setProvider(choice);
          setModel({ model: null, effort: null });
        }}
      />
      <ModelMenu choices={modelsFor(provider, settings)} model={model.model ?? undefined} effort={model.effort ?? undefined} onChange={(m, e) => setModel({ model: m, effort: e })} />
      <BuildMenu builds={builds} value={chosenBuild} onChange={setBuildId} />
    </>
  );
  return { provider, chosenRepo, chosenBuild, model, menu };
}

function AgentMenu({ provider, onChange }: { provider: Agent; onChange: (choice: Agent) => void }) {
  return (
    <Menu label="Agent" systemImage="cpu">
      {(Object.keys(AGENTS) as Agent[]).map((choice) => (
        <NativeButton key={choice} label={AGENTS[choice]} systemImage={provider === choice ? "checkmark" : undefined} onPress={() => onChange(choice)} />
      ))}
    </Menu>
  );
}

function NewChat() {
  const c = useColors();
  const { actions } = useDorksClient();
  const { setDorkId } = useCurrentChat();
  const { data: settings, error: settingsError } = useSettingsState();
  const { live } = useConnection();
  const { chosenRepo, chosenBuild, provider, model, menu } = useNewChatOptions(settings);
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
      <Composer busy={false} onSend={start} menu={menu} />
    </ChatPage>
  );
}

const BUSY = new Set<Dork["state"]>(["working", "creating", "waking"]);

/** A session’s thread, queued messages and composer. */
function SessionChat({ dork }: { dork: Dork }) {
  const c = useColors();
  const dorkId = dork.id;
  const { view, canLoadMore, loadMore, send } = useDorkEvents(dorkId);
  const { actions } = useDorksClient();
  const { live } = useConnection();
  const settings = useSettings();
  const people = usePresence(dorkId);
  const unread = dork.unread;
  useEffect(() => {
    if (unread) void actions.markRead(dorkId).catch(() => {});
  }, [actions, dorkId, unread]);
  const [error, setError] = useState<string>();
  const run = (p: Promise<unknown>) =>
    p.then(
      () => setError(undefined),
      (e) => setError(errorText(e)),
    );

  const busy = BUSY.has(dork.state);
  return (
    <ChatPage>
      <Text accessibilityRole="header" numberOfLines={1} style={[s.threadTitle, { color: c.muted }]}>
        {dork.title}
      </Text>
      <Thread
        dork={dork}
        blocks={view.blocks}
        onLoadMore={() => canLoadMore && loadMore()}
        footer={
          <View style={s.footer}>
            {people.length > 1 && <Text style={[s.error, { color: c.muted }]}>{people.map((person) => person.name).join(", ")}</Text>}
            <StatusLine state={dork.state} live={live} blocks={view.blocks} />
          </View>
        }
      />
      <Composer
        busy={busy && !dork.archived}
        onSend={send}
        onQueue={(m) => actions.queueMessage(dorkId, m)}
        onStop={dork.state === "working" ? () => void run(actions.interrupt(dorkId)) : undefined}
        above={
          <>
            {error && <Text style={[s.error, { color: c.danger }]}>{error}</Text>}
            <QueuedMessages queue={dork.queue ?? []} onSend={(id) => void run(actions.takeQueued(dorkId, id, true))} onRemove={(id) => void run(actions.takeQueued(dorkId, id, false))} />
          </>
        }
        menu={<ModelMenu choices={dork.modelChoices ?? modelsFor(dork.provider, settings)} model={dork.model} effort={dork.effort} onChange={(m, e) => void run(actions.chooseModel(dorkId, m, e))} />}
      />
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
  threadTitle: { fontSize: size.small, paddingHorizontal: 20, paddingTop: 10 },
  footer: { gap: 6 },
  error: { fontSize: size.small, paddingHorizontal: 10 },
  stack: { paddingBottom: 10 },
  card: { borderRadius: 24 },
  front: { flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 18, paddingVertical: 16 },
  behind: { position: "absolute", left: 14, right: 14, top: 10, bottom: 0 },
  icon: { fontSize: 30 },
  cardText: { flex: 1, gap: 2 },
  cardTitle: { fontSize: 16, lineHeight: 21 },
});
