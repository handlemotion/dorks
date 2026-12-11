import type { SkillResolution, SkillView } from "@dorks/shared";
import { useDorksClient, useMcpServers, useSkills } from "@dorks/client/react";
import { Button, Host, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import Circle from "lucide-react-native/icons/circle";
import CircleCheck from "lucide-react-native/icons/circle-check";
import Ellipsis from "lucide-react-native/icons/ellipsis";
import { useState, type ReactNode } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { Button as ActionButton } from "@/components/Button";
import { DorkFace } from "@/components/DorkFace";
import { HostedIcon, Icon } from "@/components/Icon";
import { errorText } from "@/lib/format";
import { radius, type as size, useColors } from "@/lib/theme";

// Plugins: skills (install from a source, update, remove), then MCP servers and connected apps, read only for v1.

function Section({ title, children }: { title: string; children: ReactNode }) {
  const c = useColors();
  return (
    <View style={s.section}>
      <Text style={[s.sectionTitle, { color: c.muted }]}>{title}</Text>
      <View style={[s.rows, { borderTopColor: c.hairline }]}>{children}</View>
    </View>
  );
}

function Row({ title, detail, right }: { title: string; detail?: string; right?: ReactNode }) {
  const c = useColors();
  return (
    <View style={[s.row, { borderBottomColor: c.hairline }]}>
      <View style={s.rowText}>
        <Text numberOfLines={1} style={[s.rowTitle, { color: c.text }]}>
          {title}
        </Text>
        {detail ? (
          <Text numberOfLines={2} style={[s.detail, { color: c.muted }]}>
            {detail}
          </Text>
        ) : null}
      </View>
      {right}
    </View>
  );
}

/** A search that found nothing: the empty states' grey face, curious, over the line. */
function Empty({ children }: { children: string }) {
  const c = useColors();
  return (
    <View style={s.emptyBox}>
      <DorkFace state="awake" mood="surprised" tone="grey" traits={{ glasses: "none", gap: "mid", eyes: "mid" }} size={40} label="" />
      <Text style={[s.empty, { color: c.muted }]}>{children}</Text>
    </View>
  );
}

function SkillRow({ skill, onError }: { skill: SkillView; onError: (e: string | undefined) => void }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const [busy, setBusy] = useState(false);
  const run = async (job: () => Promise<unknown>) => {
    setBusy(true);
    onError(undefined);
    try {
      await job();
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = () =>
    Alert.alert(`Remove ${skill.name}?`, undefined, [
      { text: "Cancel", style: "cancel" },
      { text: "Remove", style: "destructive", onPress: () => void run(() => actions.deleteSkill(skill.name)) },
    ]);
  return (
    <Row
      title={skill.name}
      detail={skill.description || skill.source.repo}
      right={
        busy ? (
          <ActivityIndicator color={c.muted} />
        ) : (
          <Host matchContents>
            <Menu label={<HostedIcon icon={Ellipsis} size={18} color={c.muted} box={32} />} modifiers={[accessibilityLabel(`${skill.name} actions`)]}>
              <Button label="Update" onPress={() => void run(() => actions.updateSkill(skill.name))} />
              <Button label="Remove" role="destructive" onPress={remove} />
            </Menu>
          </Host>
        )
      }
    />
  );
}

/** Paste a source (`owner/repo`, a GitHub URL, an `npx skills add` command), pick its skills, install them. */
function InstallSkills() {
  const c = useColors();
  const { actions } = useDorksClient();
  const [source, setSource] = useState("");
  const [found, setFound] = useState<SkillResolution>();
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const run = async (job: () => Promise<void>) => {
    setBusy(true);
    setError(undefined);
    try {
      await job();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const find = () =>
    run(async () => {
      const r = await actions.resolveSkills(source.trim());
      setFound(r);
      setPicked(r.requested.length ? r.requested : r.skills.length === 1 ? [r.skills[0].name] : []);
    });
  const install = () =>
    run(async () => {
      await actions.installSkills(source.trim(), picked);
      setFound(undefined);
      setSource("");
    });
  const toggle = (name: string) => setPicked((xs) => (xs.includes(name) ? xs.filter((x) => x !== name) : [...xs, name]));

  return (
    <View style={s.install}>
      <View style={s.inputRow}>
        <TextInput
          value={source}
          onChangeText={(t) => {
            setSource(t);
            setFound(undefined);
          }}
          placeholder="owner/repo or a GitHub link"
          placeholderTextColor={c.muted}
          autoCapitalize="none"
          autoCorrect={false}
          onSubmitEditing={() => source.trim() && void find()}
          style={[s.input, { color: c.text, backgroundColor: c.fill }]}
        />
        <ActionButton
          size="sm"
          style={s.find}
          label={found ? `Install${picked.length ? ` ${picked.length}` : ""}` : "Find"}
          disabled={!source.trim() || busy}
          onPress={() => void (found ? install() : find())}
        />
      </View>
      {busy && <ActivityIndicator color={c.muted} />}
      {error && <Text style={[s.detail, { color: c.danger }]}>{error}</Text>}
      {found?.skills.map((k) => (
        <Pressable key={k.name} onPress={() => toggle(k.name)} style={s.candidate}>
          <Icon icon={picked.includes(k.name) ? CircleCheck : Circle} size={20} color={picked.includes(k.name) ? c.brand : c.muted} />
          <View style={s.rowText}>
            <Text style={[s.rowTitle, { color: c.text }]}>
              {k.name}
              {k.installed ? <Text style={{ color: c.muted }}> (installed)</Text> : null}
            </Text>
            <Text numberOfLines={2} style={[s.detail, { color: c.muted }]}>
              {k.description}
            </Text>
          </View>
        </Pressable>
      ))}
      {found && !found.skills.length && <Empty>No skills found</Empty>}
    </View>
  );
}

export default function CustomizeTab() {
  const c = useColors();
  const skills = useSkills();
  const servers = useMcpServers();
  const [error, setError] = useState<string>();
  return (
    <View style={[s.fill, { backgroundColor: c.background }]}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={s.body} keyboardDismissMode="interactive">
        <Section title="Skills">
          {skills === undefined ? <ActivityIndicator color={c.muted} /> : skills.map((k) => <SkillRow key={k.name} skill={k} onError={setError} />)}
          {error && <Text style={[s.detail, { color: c.danger }]}>{error}</Text>}
          <InstallSkills />
        </Section>
        {servers?.length ? (
          <Section title="MCP servers">
            {servers.map((m) => (
              <Row
                key={m.name}
                title={m.name}
                detail={m.transport === "http" ? (m.url ?? "") : [m.command, ...m.args].filter(Boolean).join(" ")}
                right={m.oauth === "signed_out" ? <Text style={[s.detail, { color: c.muted }]}>Signed out</Text> : undefined}
              />
            ))}
          </Section>
        ) : null}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: 20, gap: 28 },
  section: { gap: 8 },
  sectionTitle: { fontSize: size.small },
  rows: { borderTopWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: size.ui },
  detail: { fontSize: size.small, lineHeight: 18 },
  empty: { fontSize: size.ui, paddingVertical: 12 },
  emptyBox: { alignItems: "center", paddingTop: 16 },
  install: { gap: 10, paddingTop: 12 },
  inputRow: { flexDirection: "row", gap: 8 },
  input: { flex: 1, height: 40, borderRadius: radius.control, paddingHorizontal: 12, fontSize: size.ui },
  find: { width: 96, alignSelf: "center" },
  candidate: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
});
