import { ROSTER_EFFORT_LABEL, ROSTER_ROLE_LABEL, ROSTER_ROLES, ROSTER_RUNTIME_INFO, ROSTER_RUNTIMES } from "@dorks/shared/roster";
import { useDorksClient, useStoreValue } from "@dorks/client/react";
import { ActivityIndicator, ScrollView, StyleSheet } from "react-native";
import { Group, Row } from "@/components/Grouped";
import { useColors } from "@/lib/theme";

/**
 * The model roster (docs/roster.md), read only: Settings › Models on the desktop edits it. What is connected, the roster's models in
 * order (each with what it is best at, its tasks and efforts, greyed when its subscription is not connected), what each kind of task
 * gets now, and the hard rules.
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
          <Group footer="Could not load your model roster. Check the connection, then open this page again.">{null}</Group>
        ) : (
          <ActivityIndicator style={s.spinner} color={c.muted} />
        )}
      </ScrollView>
    );
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      <Group title="Subscriptions" footer="Your dorks pick only from models you can run now.">
        {ROSTER_RUNTIMES.map((r) => (
          <Row key={r} label={ROSTER_RUNTIME_INFO[r].via} detail={ROSTER_RUNTIME_INFO[r].provider} value={v.connected[r] ? "Connected" : "Not connected"} muted={!v.connected[r]} />
        ))}
      </Group>
      <Group title="Roster" footer="Each task goes to the first available model listed for it. Edit it in Settings › Models on your computer.">
        {v.roster.models.map((m) => (
          <Row
            key={m.id}
            label={m.name}
            detail={[m.strengths, m.roles.map((r) => ROSTER_ROLE_LABEL[r]).join(", "), m.efforts.map((e) => ROSTER_EFFORT_LABEL[e]).join(" or ")].filter(Boolean).join(" · ")}
            value={m.available ? undefined : "Not connected"}
            muted={!m.available}
          />
        ))}
      </Group>
      <Group title="Picks" footer="The dork itself runs on the orchestration pick.">
        {ROSTER_ROLES.map((r) => {
          const p = v.picks[r];
          return <Row key={r} label={ROSTER_ROLE_LABEL[r]} value={p ? p.name + " · " + ROSTER_EFFORT_LABEL[p.effort] : "None available"} />;
        })}
      </Group>
      {v.roster.rules.length > 0 || v.roster.maxEffort ? (
        <Group title="Rules">
          {[
            ...v.roster.rules.map((rule, i) => <Row key={i} label={rule} />),
            ...(v.roster.maxEffort ? [<Row key="max" label="Highest effort" value={ROSTER_EFFORT_LABEL[v.roster.maxEffort]} />] : []),
          ]}
        </Group>
      ) : null}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 8 },
  spinner: { paddingVertical: 32 },
});
