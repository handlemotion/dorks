import { ROSTER_CATALOG, ROSTER_RUNTIME_INFO, ROSTER_RUNTIMES } from "@dorks/shared/roster";
import { useDorksClient, useStoreValue } from "@dorks/client/react";
import { ActivityIndicator, ScrollView, StyleSheet, Text } from "react-native";
import { Group, Row } from "@/components/Grouped";
import { useColors } from "@/lib/theme";

/**
 * The model guide (docs/roster.md), read only: Settings › Models on the desktop edits it. What is connected, and the guide the dorks
 * pick models by, in the member's words.
 */
export default function ModelsScreen() {
  const c = useColors();
  const client = useDorksClient();
  const view = useStoreValue(client.roster());
  const v = view.data;
  if (!v)
    return (
      <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
        {view.status === "error" ? (
          <Group footer="Could not load your model guide. Check the connection, then open this page again.">{null}</Group>
        ) : (
          <ActivityIndicator style={s.spinner} color={c.muted} />
        )}
      </ScrollView>
    );
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      <Group title="Subscriptions" footer="Your dorks pick only from models you can run.">
        {ROSTER_RUNTIMES.map((r) => (
          <Row
            key={r}
            label={ROSTER_RUNTIME_INFO[r].via}
            detail={ROSTER_CATALOG.filter((m) => m.runtime === r)
              .map((m) => m.name)
              .join(", ")}
            value={v.connected[r] ? "Connected" : "Not connected"}
            muted={!v.connected[r]}
          />
        ))}
      </Group>
      <Group title="Guide" footer="Edit it in Settings › Models on your computer.">
        <Text selectable style={[s.guide, { color: c.text }]}>
          {v.roster.guide.trim() || "No guide yet."}
        </Text>
      </Group>
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 8 },
  spinner: { paddingVertical: 32 },
  guide: { paddingHorizontal: 16, paddingVertical: 12, fontSize: 15, lineHeight: 21 },
});
