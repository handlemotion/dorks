import type { McpServerInput, McpServerView, SkillResolution, SkillView } from "@dorks/shared";
import { useDorksClient, useMcpServers, useSkills } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import * as WebBrowser from "expo-web-browser";
import { useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button as ActionButton } from "@/components/Button";
import { DorkFace } from "@/components/DorkFace";
import { FormField } from "@/components/FormField";
import { Icon } from "@/components/Icon";
import { Circle, CircleCheck, X } from "@/components/icons";
import { ErrorBanner, PageSection, QuietBadge, SegmentedTabs, StatusDot } from "@/components/PagePrimitives";
import { connectorById, type Connector } from "@/components/plugins/connectors";
import { SheetHeader } from "@/components/SheetChrome";
import { ago, errorText } from "@/lib/format";
import { useNativeSheet } from "@/lib/sheetStore";
import { type as size, useColors } from "@/lib/theme";

// ---------------------------------------------------------------- Plugin / Skill detail sheet

export type PluginDetailTarget = { kind: "server"; name: string } | { kind: "skill"; name: string };

export type PluginDetailSheetContentProps = {
  target: PluginDetailTarget;
  onEditServer: (server: McpServerView) => void;
  onReplaceKey: (connector: Connector) => void;
  onClose: () => void;
};

export function PluginDetailSheet({
  target,
  onEditServer,
  onReplaceKey,
  onClose,
}: {
  target: PluginDetailTarget | null;
  onEditServer: (server: McpServerView) => void;
  onReplaceKey: (connector: Connector) => void;
  onClose: () => void;
}) {
  useNativeSheet("pluginDetail", "/sheet/plugin-detail", !!target, {
    target: target ?? { kind: "server", name: "" },
    onEditServer,
    onReplaceKey,
    onClose,
  });
  return null;
}

export function PluginDetailSheetContent({ target, onEditServer, onReplaceKey, onClose }: PluginDetailSheetContentProps) {
  if (target.kind === "skill") return <SkillDetailSheetBody name={target.name} onClose={onClose} />;
  return <ServerDetailSheetBody name={target.name} onEditServer={onEditServer} onReplaceKey={onReplaceKey} onClose={onClose} />;
}

function SkillDetailSheetBody({ name, onClose }: { name: string; onClose: () => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const client = useDorksClient();
  const skills = useSkills();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();

  const skill: SkillView | undefined = skills?.find((k) => k.name === name);
  if (!skill) {
    return (
      <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={s.content}>
        <SheetHeader title="Skill" closeLabel="Close skill" onClose={onClose} />
        {skills === undefined ? <ActivityIndicator style={s.spinner} color={c.muted} /> : <Text style={[s.goneText, { color: c.muted }]}>This skill was removed.</Text>}
      </ScrollView>
    );
  }

  const update = async () => {
    setBusy("update");
    setError(undefined);
    setNotice(undefined);
    try {
      const res = await client.actions.updateSkill(skill.name);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setNotice(res.updated ? "Updated to the latest commit." : "Already up to date.");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = () => {
    Alert.alert(`Remove ${skill.name}?`, "Agents will no longer load this skill.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setBusy("remove");
          void client.actions
            .deleteSkill(skill.name)
            .then(() => {
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
              onClose();
            })
            .catch((e: unknown) => {
              setError(errorText(e));
              setBusy(null);
            });
        },
      },
    ]);
  };

  const kb = Math.max(1, Math.round(skill.bytes / 1024));

  return (
    <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 20) + 20 }]} showsVerticalScrollIndicator={false}>
      <SheetHeader title={skill.name} closeLabel="Close skill" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}
        {notice ? (
          <View style={[s.noticeBanner, { backgroundColor: c.card, borderColor: c.hairline }]}>
            <StatusDot tone="success" />
            <Text style={[s.subText, { color: c.text }]}>{notice}</Text>
          </View>
        ) : null}

        {skill.description ? (
          <PageSection>
            <View style={s.padCard}>
              <Text style={[s.descText, { color: c.text }]}>{skill.description}</Text>
            </View>
          </PageSection>
        ) : null}

        <PageSection title="Details">
          <DetailRow label="Source" value={skill.source.repo || skill.local || "Installed"} mono />
          {skill.source.path ? <DetailRow label="Folder" value={skill.source.path} mono /> : null}
          {skill.sha ? <DetailRow label="Commit" value={skill.sha.slice(0, 7)} mono /> : null}
          <DetailRow label="Files" value={`${skill.fileCount} ${skill.fileCount === 1 ? "file" : "files"} · ${kb} KB`} />
          <DetailRow label="Updated" value={ago(skill.updatedAt) ?? "recently"} />
        </PageSection>

        <View style={s.actionStack}>
          <ActionButton label="Check for update" intent="primary" systemImage="arrow.clockwise" isPending={busy === "update"} disabled={!!busy} onPress={() => void update()} />
          {skill.url ? <ActionButton label="View on GitHub" intent="outline" systemImage="safari" disabled={!!busy} onPress={() => void WebBrowser.openBrowserAsync(skill.url!)} /> : null}
        </View>

        <PageSection>
          <Pressable accessibilityRole="button" disabled={!!busy} onPress={remove} style={({ pressed }) => [s.dangerRow, pressed && { backgroundColor: c.fill }]}>
            <Text style={[s.dangerText, { color: c.danger }]}>Remove skill</Text>
          </Pressable>
        </PageSection>
      </View>
    </ScrollView>
  );
}

function ServerDetailSheetBody({
  name,
  onEditServer,
  onReplaceKey,
  onClose,
}: {
  name: string;
  onEditServer: (server: McpServerView) => void;
  onReplaceKey: (connector: Connector) => void;
  onClose: () => void;
}) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const client = useDorksClient();
  const servers = useMcpServers();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>();

  const server = servers?.find((m) => m.name === name);
  if (!server) {
    return (
      <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={s.content}>
        <SheetHeader title="Plugin" closeLabel="Close plugin" onClose={onClose} />
        {servers === undefined ? <ActivityIndicator style={s.spinner} color={c.muted} /> : <Text style={[s.goneText, { color: c.muted }]}>This plugin was removed.</Text>}
      </ScrollView>
    );
  }

  const connector = connectorById(server.name);
  const title = connector?.name ?? server.name;
  const signedOut = server.oauth === "signed_out";

  const signIn = async () => {
    setBusy("signin");
    setError(undefined);
    try {
      const { url } = await client.actions.mcpSignIn(server.name);
      await WebBrowser.openBrowserAsync(url);
      client.mcpServers().invalidate();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const signOut = async () => {
    setBusy("signout");
    setError(undefined);
    try {
      await client.actions.mcpSignOut(server.name);
      void Haptics.selectionAsync();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const remove = () => {
    Alert.alert(`${connector ? "Uninstall" : "Remove"} ${title}?`, "Agents will no longer see its tools.", [
      { text: "Cancel", style: "cancel" },
      {
        text: connector ? "Uninstall" : "Remove",
        style: "destructive",
        onPress: () => {
          setBusy("remove");
          void client.actions
            .deleteMcpServer(server.name)
            .then(() => {
              void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
              onClose();
            })
            .catch((e: unknown) => {
              setError(errorText(e));
              setBusy(null);
            });
        },
      },
    ]);
  };

  return (
    <ScrollView style={[s.scroll, { backgroundColor: c.shell }]} contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 20) + 20 }]} showsVerticalScrollIndicator={false}>
      <SheetHeader title={title} closeLabel="Close plugin" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <PageSection>
          <View style={s.padCard}>
            <View style={s.statusLine}>
              <StatusDot tone={signedOut ? "warning" : "success"} size={9} />
              <Text style={[s.statusTitle, { color: c.text }]}>{signedOut ? "Sign in required" : "Connected"}</Text>
            </View>
            {connector?.description ? <Text style={[s.subText, { color: c.muted }]}>{connector.description}</Text> : null}
            <Text style={[s.monoSmall, { color: c.muted }]}>Tools: mcp__{server.name}__*</Text>
          </View>
        </PageSection>

        <ServerConfigSection server={server} />

        <ServerActionButtons
          server={server}
          connector={connector}
          busy={busy}
          onSignIn={() => void signIn()}
          onSignOut={() => void signOut()}
          onReplaceKey={(conn) => {
            onClose();
            onReplaceKey(conn);
          }}
          onEditServer={() => {
            onClose();
            onEditServer(server);
          }}
        />

        <PageSection>
          <Pressable accessibilityRole="button" disabled={!!busy} onPress={remove} style={({ pressed }) => [s.dangerRow, pressed && { backgroundColor: c.fill }]}>
            <Text style={[s.dangerText, { color: c.danger }]}>{connector ? `Uninstall ${title}` : `Remove ${title}`}</Text>
          </Pressable>
        </PageSection>
      </View>
    </ScrollView>
  );
}

function ServerConfigSection({ server }: { server: McpServerView }) {
  const secretNames = server.transport === "http" ? server.headerNames : server.envNames;
  return (
    <PageSection title="Configuration">
      <DetailRow label="Type" value={server.transport === "http" ? "Remote (HTTP)" : "Local command"} />
      {server.transport === "http" && server.url ? <DetailRow label="URL" value={server.url} mono /> : null}
      {server.transport === "stdio" && server.command ? <DetailRow label="Command" value={[server.command, ...server.args].join(" ")} mono /> : null}
      {secretNames.length > 0 ? <DetailRow label={server.transport === "http" ? "Headers" : "Env vars"} value={secretNames.join(", ")} mono /> : null}
      <DetailRow label="Added" value={ago(server.createdAt) ?? "recently"} />
    </PageSection>
  );
}

function ServerActionButtons({
  server,
  connector,
  busy,
  onSignIn,
  onSignOut,
  onReplaceKey,
  onEditServer,
}: {
  server: McpServerView;
  connector: Connector | undefined;
  busy: string | null;
  onSignIn: () => void;
  onSignOut: () => void;
  onReplaceKey: (conn: Connector) => void;
  onEditServer: () => void;
}) {
  return (
    <View style={s.actionStack}>
      {server.oauth === "signed_out" ? (
        <ActionButton label="Sign in" intent="primary" systemImage="person.crop.circle.badge.checkmark" isPending={busy === "signin"} disabled={!!busy} onPress={onSignIn} />
      ) : server.oauth === "signed_in" ? (
        <ActionButton label="Sign out" intent="outline" isPending={busy === "signout"} disabled={!!busy} onPress={onSignOut} />
      ) : null}

      {connector && "keyLabel" in connector ? (
        <ActionButton label={`Replace ${connector.keyLabel.toLowerCase()}`} intent="outline" systemImage="key" disabled={!!busy} onPress={() => onReplaceKey(connector)} />
      ) : !connector ? (
        <ActionButton label="Edit configuration" intent="outline" systemImage="pencil" disabled={!!busy} onPress={onEditServer} />
      ) : null}
    </View>
  );
}

// ---------------------------------------------------------------- Connect / Add custom plugin sheet

export type PluginFormMode = { kind: "connector"; connector: Connector; connected: boolean } | { kind: "custom"; server?: McpServerView };

export type PluginFormSheetContentProps = {
  mode: PluginFormMode;
  onClose: () => void;
};

export function PluginFormSheet({ mode, onClose }: { mode: PluginFormMode | null; onClose: () => void }) {
  useNativeSheet("pluginForm", "/sheet/plugin-form", !!mode, {
    mode: mode ?? { kind: "custom" },
    onClose,
  });
  return null;
}

export function PluginFormSheetContent({ mode, onClose }: PluginFormSheetContentProps) {
  if (mode.kind === "connector") {
    return <ConnectorConnectForm connector={mode.connector} connected={mode.connected} onClose={onClose} />;
  }
  return <CustomServerForm server={mode.server} onClose={onClose} />;
}

function ConnectorConnectForm({ connector, connected, onClose }: { connector: Connector; connected: boolean; onClose: () => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const client = useDorksClient();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const isRemote = "url" in connector;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      if (isRemote) {
        const { oauth } = await client.actions.putMcpServer(connector.id, { transport: "http", url: connector.url, requireOAuth: true });
        if (oauth === "signed_out") {
          const { url } = await client.actions.mcpSignIn(connector.id);
          await WebBrowser.openBrowserAsync(url);
          client.mcpServers().invalidate();
        }
      } else {
        await client.actions.putMcpServer(connector.id, connector.server(key.trim()));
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
      <SheetHeader title={connected ? connector.name : `Install ${connector.name}`} closeLabel="Close" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <PageSection>
          <View style={s.padCard}>
            <Text style={[s.descText, { color: c.text }]}>{connector.description}.</Text>
            <Text style={[s.monoSmall, { color: c.muted }]}>Tools: mcp__{connector.id}__*</Text>
          </View>
        </PageSection>

        {isRemote ? (
          <PageSection footer="Opens sign-in in an in-app browser so this workspace's agents can use your account.">
            <DetailRow label="Endpoint" value={connector.url} mono />
          </PageSection>
        ) : (
          <PageSection footer="Stored encrypted and never shown again.">
            <View style={s.fieldWrap}>
              <Text style={[s.fieldLabel, { color: c.muted }]}>{connector.keyLabel}</Text>
              <FormField label={connector.keyLabel} placeholder={connected ? "Enter new key" : connector.keyLabel} secure autoFocus onChange={setKey} />
            </View>
            <Pressable accessibilityRole="button" onPress={() => void WebBrowser.openBrowserAsync(connector.keyUrl)} style={({ pressed }) => [s.linkRow, pressed && { backgroundColor: c.fill }]}>
              <Text style={[s.linkText, { color: c.brand }]}>Get your {connector.keyLabel.toLowerCase()} →</Text>
            </Pressable>
          </PageSection>
        )}

        <ActionButton
          label={isRemote ? "Connect & Sign in" : connected ? "Replace key" : `Install ${connector.name}`}
          intent="primary"
          isPending={busy}
          disabled={busy || (!isRemote && !key.trim())}
          onPress={() => void submit()}
        />
      </View>
    </ScrollView>
  );
}

type Pair = { key: string; value: string; saved: boolean };

function buildMcpInput(isHttp: boolean, url: string, command: string, args: string, pairs: Pair[]): McpServerInput {
  const values = Object.fromEntries(pairs.filter((p) => p.key.trim()).map((p) => [p.key.trim(), p.value || (p.saved ? null : "")]));
  if (isHttp) return { transport: "http", url: url.trim(), headers: values };
  return {
    transport: "stdio",
    command: command.trim(),
    args: args.split("\n").filter((a, i, all) => a !== "" || i < all.length - 1),
    env: values,
  };
}

function CustomServerForm({ server, onClose }: { server?: McpServerView; onClose: () => void }) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const client = useDorksClient();
  const editing = !!server;

  const [name, setName] = useState(server?.name ?? "");
  const [transport, setTransport] = useState<"http" | "stdio">(server?.transport ?? "http");
  const [url, setUrl] = useState(server?.url ?? "");
  const [command, setCommand] = useState(server?.command ?? "");
  const [args, setArgs] = useState(server?.args.join("\n") ?? "");
  const [headers, setHeaders] = useState<Pair[]>(() => (server?.headerNames ?? []).map((k) => ({ key: k, value: "", saved: true })));
  const [env, setEnv] = useState<Pair[]>(() => (server?.envNames ?? []).map((k) => ({ key: k, value: "", saved: true })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const isHttp = transport === "http";
  const pairs = isHttp ? headers : env;
  const setPairs = isHttp ? setHeaders : setEnv;

  const cleanName = name.trim().toLowerCase();
  const hasTarget = isHttp ? !!url.trim() : !!command.trim();
  const pairsValid = pairs.every((p) => !p.key.trim() || p.value.length > 0 || p.saved);
  const ready = !!cleanName && hasTarget && pairsValid;

  const submit = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const { oauth } = await client.actions.putMcpServer(cleanName, buildMcpInput(isHttp, url, command, args, pairs));
      if (oauth === "signed_out") {
        const res = await client.actions.mcpSignIn(cleanName);
        await WebBrowser.openBrowserAsync(res.url);
        client.mcpServers().invalidate();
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
      <SheetHeader title={editing ? `Edit ${server.name}` : "Add custom plugin"} closeLabel="Close" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <SegmentedTabs
          value={transport}
          onChange={setTransport}
          options={[
            { id: "http", label: "Remote (HTTP)" },
            { id: "stdio", label: "Local command" },
          ]}
        />

        <TransportFields
          editing={editing}
          name={name}
          cleanName={cleanName}
          isHttp={isHttp}
          url={url}
          command={command}
          args={args}
          onChangeName={setName}
          onChangeUrl={setUrl}
          onChangeCommand={setCommand}
          onChangeArgs={setArgs}
        />

        <PairsSection isHttp={isHttp} pairs={pairs} onChange={setPairs} />

        <ActionButton label={editing ? "Save changes" : "Add plugin"} intent="primary" isPending={busy} disabled={!ready || busy} onPress={() => void submit()} />
      </View>
    </ScrollView>
  );
}

function TransportFields({
  editing,
  name,
  cleanName,
  isHttp,
  url,
  command,
  args,
  onChangeName,
  onChangeUrl,
  onChangeCommand,
  onChangeArgs,
}: {
  editing: boolean;
  name: string;
  cleanName: string;
  isHttp: boolean;
  url: string;
  command: string;
  args: string;
  onChangeName: (v: string) => void;
  onChangeUrl: (v: string) => void;
  onChangeCommand: (v: string) => void;
  onChangeArgs: (v: string) => void;
}) {
  const c = useColors();
  return (
    <PageSection footer={`Agents see its tools as mcp__${cleanName || "name"}__*.`}>
      {editing ? (
        <DetailRow label="Name" value={name} mono />
      ) : (
        <View style={s.fieldWrap}>
          <Text style={[s.fieldLabel, { color: c.muted }]}>Name</Text>
          <FormField label="Plugin name" initial={name} placeholder="linear" autoFocus onChange={(t) => onChangeName(t.toLowerCase())} />
        </View>
      )}

      {isHttp ? (
        <View style={s.fieldWrap}>
          <Text style={[s.fieldLabel, { color: c.muted }]}>Endpoint URL</Text>
          <FormField label="URL" initial={url} placeholder="https://mcp.example.com/mcp" keyboard="url" onChange={onChangeUrl} />
        </View>
      ) : (
        <>
          <View style={s.fieldWrap}>
            <Text style={[s.fieldLabel, { color: c.muted }]}>Command</Text>
            <FormField label="Command" initial={command} placeholder="npx" onChange={onChangeCommand} />
          </View>
          <View style={s.fieldWrap}>
            <Text style={[s.fieldLabel, { color: c.muted }]}>Arguments (one per line)</Text>
            <TextInput
              value={args}
              onChangeText={onChangeArgs}
              multiline
              placeholder={"-y\n@modelcontextprotocol/server-memory"}
              placeholderTextColor={c.subtle}
              autoCapitalize="none"
              autoCorrect={false}
              style={[s.multiInput, { color: c.text }]}
            />
          </View>
        </>
      )}
    </PageSection>
  );
}

function PairsSection({ isHttp, pairs, onChange }: { isHttp: boolean; pairs: Pair[]; onChange: (next: Pair[]) => void }) {
  const c = useColors();
  return (
    <PageSection
      title={isHttp ? "Headers" : "Environment variables"}
      footer="Values are stored encrypted and never shown again."
      action={
        <Pressable
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => {
            void Haptics.selectionAsync();
            onChange([...pairs, { key: "", value: "", saved: false }]);
          }}
        >
          <Text style={[s.sectionAction, { color: c.brand }]}>Add</Text>
        </Pressable>
      }
    >
      {pairs.length === 0 ? (
        <View style={s.padCard}>
          <Text style={[s.subText, { color: c.muted }]}>None configured. Tap Add if this server needs credentials.</Text>
        </View>
      ) : (
        pairs.map((p, i) => (
          <View key={i} style={s.pairRow}>
            <View style={s.pairFields}>
              <TextInput
                value={p.key}
                onChangeText={(t) => onChange(pairs.map((item, j) => (j === i ? { ...item, key: t, saved: false } : item)))}
                placeholder={isHttp ? "Authorization" : "API_TOKEN"}
                placeholderTextColor={c.subtle}
                autoCapitalize="none"
                autoCorrect={false}
                style={[s.pairInput, { color: c.text, backgroundColor: c.fill }]}
              />
              <TextInput
                value={p.value}
                onChangeText={(t) => onChange(pairs.map((item, j) => (j === i ? { ...item, value: t } : item)))}
                placeholder={p.saved ? "Saved (leave blank to keep)" : "Value"}
                placeholderTextColor={c.subtle}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                style={[s.pairInput, { color: c.text, backgroundColor: c.fill }]}
              />
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Remove entry" hitSlop={10} onPress={() => onChange(pairs.filter((_, j) => j !== i))} style={s.pairRemove}>
              <Icon icon={X} size={15} color={c.muted} />
            </Pressable>
          </View>
        ))
      )}
    </PageSection>
  );
}

// ---------------------------------------------------------------- Install Skill sheet

export type SkillInstallSheetContentProps = {
  onClose: () => void;
};

export function SkillInstallSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  useNativeSheet("skillInstall", "/sheet/skill-install", visible, { onClose });
  return null;
}

export function SkillInstallSheetContent({ onClose }: SkillInstallSheetContentProps) {
  const c = useColors();
  const { bottom } = useSafeAreaInsets();
  const { actions } = useDorksClient();
  const [source, setSource] = useState("");
  const [found, setFound] = useState<SkillResolution>();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const find = async () => {
    const trimmed = source.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(undefined);
    try {
      const r = await actions.resolveSkills(trimmed);
      setFound(r);
      setPicked(r.requested.length ? r.requested : r.skills.length === 1 ? [r.skills[0]!.name] : r.skills.filter((k) => !k.installed).map((k) => k.name));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const install = async () => {
    if (!picked.length) return;
    setBusy(true);
    setError(undefined);
    try {
      await actions.installSkills(source.trim(), picked);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const toggle = (name: string) => {
    void Haptics.selectionAsync();
    setPicked((xs) => (xs.includes(name) ? xs.filter((x) => x !== name) : [...xs, name]));
  };

  return (
    <ScrollView
      style={[s.scroll, { backgroundColor: c.shell }]}
      contentContainerStyle={[s.content, { paddingBottom: Math.max(bottom, 20) + 20 }]}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      automaticallyAdjustKeyboardInsets
    >
      <SheetHeader title="Install skills" closeLabel="Close" onClose={onClose} />
      <View style={s.body}>
        {error ? <ErrorBanner message={error} onDismiss={() => setError(undefined)} /> : null}

        <PageSection footer="Paste owner/repo, a GitHub URL, or an npx skills add command.">
          <View style={s.fieldWrap}>
            <Text style={[s.fieldLabel, { color: c.muted }]}>Source</Text>
            <View style={s.sourceRow}>
              <TextInput
                value={source}
                onChangeText={(t) => {
                  setSource(t);
                  setFound(undefined);
                }}
                placeholder="anthropics/skills"
                placeholderTextColor={c.subtle}
                autoCapitalize="none"
                autoCorrect={false}
                autoFocus
                returnKeyType="search"
                onSubmitEditing={() => void find()}
                style={[s.sourceInput, { color: c.text }]}
              />
              {source.length > 0 && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Clear"
                  hitSlop={10}
                  onPress={() => {
                    setSource("");
                    setFound(undefined);
                    setPicked([]);
                  }}
                >
                  <Icon icon={X} size={14} color={c.muted} />
                </Pressable>
              )}
            </View>
          </View>
        </PageSection>

        {!found && <ActionButton label="Find skills" intent="primary" systemImage="magnifyingglass" isPending={busy} disabled={!source.trim() || busy} onPress={() => void find()} />}

        {found && found.skills.length === 0 && (
          <View style={s.emptyFound}>
            <DorkFace state="awake" mood="surprised" tone="grey" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={44} label="" />
            <Text style={[s.subText, { color: c.muted }]}>No skills found in {found.repo}.</Text>
          </View>
        )}

        {found && found.skills.length > 0 && (
          <>
            <PageSection
              title={found.repo}
              count={found.skills.length}
              action={
                found.skills.length > 1 ? (
                  <Pressable
                    accessibilityRole="button"
                    hitSlop={10}
                    onPress={() => {
                      void Haptics.selectionAsync();
                      setPicked((xs) => (xs.length === found.skills.length ? [] : found.skills.map((k) => k.name)));
                    }}
                  >
                    <Text style={[s.sectionAction, { color: c.brand }]}>{picked.length === found.skills.length ? "Clear" : "Select all"}</Text>
                  </Pressable>
                ) : undefined
              }
            >
              {found.skills.map((k) => {
                const selected = picked.includes(k.name);
                return (
                  <Pressable
                    key={k.name}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: selected }}
                    onPress={() => toggle(k.name)}
                    style={({ pressed }) => [s.candRow, pressed && { backgroundColor: c.fill }]}
                  >
                    <Icon icon={selected ? CircleCheck : Circle} size={20} color={selected ? c.brand : c.muted} />
                    <View style={s.candText}>
                      <View style={s.titleInline}>
                        <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
                          {k.name}
                        </Text>
                        {k.installed ? <QuietBadge label="Installed" /> : null}
                      </View>
                      {k.description ? (
                        <Text numberOfLines={2} style={[s.subText, { color: c.muted }]}>
                          {k.description}
                        </Text>
                      ) : null}
                    </View>
                  </Pressable>
                );
              })}
            </PageSection>

            <ActionButton
              label={picked.length === 1 ? "Install 1 skill" : `Install ${picked.length} skills`}
              intent="primary"
              systemImage="arrow.down.circle"
              isPending={busy}
              disabled={picked.length === 0 || busy}
              onPress={() => void install()}
            />
          </>
        )}
      </View>
    </ScrollView>
  );
}

function DetailRow({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  const c = useColors();
  return (
    <View style={s.detailRow}>
      <Text style={[s.detailLabel, { color: c.muted }]}>{label}</Text>
      <Text numberOfLines={2} selectable style={[s.detailValue, mono && s.monoSmall, { color: c.text }]}>
        {value}
      </Text>
    </View>
  );
}

const s = StyleSheet.create({
  scroll: { flex: 1 },
  content: { flexGrow: 1 },
  body: { paddingHorizontal: 16, gap: 16 },
  spinner: { marginTop: 48 },
  goneText: { textAlign: "center", marginTop: 48, fontSize: size.ui },
  padCard: { padding: 16, gap: 6 },
  statusLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  statusTitle: { fontSize: 16, lineHeight: 21, fontWeight: "500" },
  descText: { fontSize: 15, lineHeight: 22 },
  subText: { fontSize: size.small, lineHeight: 18 },
  monoSmall: { fontSize: 12.5, lineHeight: 18, fontFamily: size.mono },
  noticeBanner: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 14, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  detailRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 16, paddingHorizontal: 16, paddingVertical: 12, minHeight: 46 },
  detailLabel: { fontSize: 14.5, lineHeight: 20 },
  detailValue: { flex: 1, fontSize: 14.5, lineHeight: 20, textAlign: "right" },
  actionStack: { gap: 10 },
  dangerRow: { minHeight: 50, justifyContent: "center", paddingHorizontal: 16 },
  dangerText: { fontSize: 16, lineHeight: 22 },
  fieldWrap: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6, gap: 4 },
  fieldLabel: { fontSize: size.small, lineHeight: 16 },
  linkRow: { minHeight: 46, justifyContent: "center", paddingHorizontal: 16 },
  linkText: { fontSize: 15, fontWeight: "500" },
  multiInput: { minHeight: 72, fontSize: 14.5, lineHeight: 20, fontFamily: size.mono, paddingVertical: 6, textAlignVertical: "top" },
  sectionAction: { fontSize: 14.5, fontWeight: "500" },
  pairRow: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12 },
  pairFields: { flex: 1, gap: 8 },
  pairInput: { height: 40, borderRadius: 10, borderCurve: "continuous", paddingHorizontal: 12, fontSize: 15 },
  pairRemove: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  sourceRow: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: 44 },
  sourceInput: { flex: 1, minWidth: 0, fontSize: 16, paddingVertical: 6 },
  emptyFound: { alignItems: "center", paddingVertical: 24, gap: 8 },
  candRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 54 },
  candText: { flex: 1, minWidth: 0, gap: 3 },
  titleInline: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowTitle: { fontSize: 15.5, lineHeight: 20, fontWeight: "500", flexShrink: 1 },
});
