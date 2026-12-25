import type { BuildView } from "@dorks/shared";
import { useBuilds, useDorksClient } from "@dorks/client/react";
import { Button, Host, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel } from "@expo/ui/swift-ui/modifiers";
import { Box, Ellipsis } from "@/components/icons";
import { useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from "react-native";
import { HostedIcon, Icon } from "@/components/Icon";
import { ago, errorText } from "@/lib/format";
import { type as size, useColors } from "@/lib/theme";

/** Builds: each sandbox image, its repos and machine size, current status, and quick rebuild action. */
export default function BuildsScreen() {
  const c = useColors();
  const builds = useBuilds();
  const [error, setError] = useState<string>();
  return (
    <View style={[s.fill, { backgroundColor: c.background }]}>
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={s.body}>
        {builds === undefined ? (
          <ActivityIndicator style={s.spinner} color={c.muted} />
        ) : builds.length === 0 ? (
          <View style={s.empty}>
            <Icon icon={Box} size={28} color={c.muted} />
            <Text style={[s.emptyText, { color: c.muted }]}>No builds yet.</Text>
          </View>
        ) : (
          builds.map((b) => <BuildRow key={b.id} build={b} onError={setError} />)
        )}
        {error && <Text style={[s.detail, { color: c.danger, marginTop: 12 }]}>{error}</Text>}
      </ScrollView>
    </View>
  );
}

function buildStatus(b: BuildView): { text: string; tone: "muted" | "danger" | "ok" } {
  if (b.activeRun) return { text: `Building (${b.activeRun.status})`, tone: "ok" };
  if (b.lastRun?.status === "failed") return { text: `Failed ${ago(b.lastRun.finishedAt ?? b.lastRun.createdAt)}`, tone: "danger" };
  if (b.image?.stale) return { text: "Needs rebuild", tone: "muted" };
  if (b.image) return { text: `Ready · ${ago(b.image.at)}`, tone: "muted" };
  return { text: "Not built yet", tone: "muted" };
}

function BuildRow({ build: b, onError }: { build: BuildView; onError: (e?: string) => void }) {
  const c = useColors();
  const { actions } = useDorksClient();
  const status = buildStatus(b);
  const repos = b.repos.map((r) => r.repo.split("/").pop() ?? r.repo).join(", ");
  const meta = [b.machineType, repos || undefined, status.text].filter(Boolean).join(" · ");
  const rebuild = () => {
    void actions.startRun(b.id, "image").then(
      () => onError(undefined),
      (e: unknown) => onError(errorText(e)),
    );
  };
  return (
    <View style={[s.row, { borderBottomColor: c.hairline }]}>
      <View style={s.text}>
        <View style={s.titleRow}>
          <Text numberOfLines={1} style={[s.title, { color: c.text }]}>
            {b.name}
          </Text>
          {b.isDefault && (
            <View style={[s.badge, { backgroundColor: c.fill }]}>
              <Text style={[s.badgeText, { color: c.muted }]}>Default</Text>
            </View>
          )}
        </View>
        <Text numberOfLines={1} style={[s.detail, { color: status.tone === "danger" ? c.danger : c.muted }]}>
          {meta}
        </Text>
      </View>
      <Host matchContents>
        <Menu label={<HostedIcon icon={Ellipsis} size={18} color={c.muted} box={32} />} modifiers={[accessibilityLabel(`${b.name} actions`)]}>
          <Button label="Rebuild" onPress={rebuild} />
        </Menu>
      </Host>
    </View>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingHorizontal: 20, paddingBottom: 24 },
  spinner: { marginTop: 100 },
  empty: { alignItems: "center", justifyContent: "center", gap: 10, paddingTop: 100 },
  emptyText: { fontSize: size.ui },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  text: { flex: 1, minWidth: 0, gap: 3 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { fontSize: size.ui, fontWeight: "500", flexShrink: 1 },
  badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6 },
  badgeText: { fontSize: 11.5, fontWeight: "500" },
  detail: { fontSize: size.small },
});
