import type { CloudEntitlements } from "@dorks/client";
import { PLAN_FEATURES, PLAN_NAMES, PLAN_SUMMARIES, type PlanId } from "@dorks/shared";
import { useFocusEffect } from "expo-router";
import Check from "lucide-react-native/icons/check";
import { useCallback, useState } from "react";
import { ActivityIndicator, ScrollView, StyleSheet } from "react-native";
import { Glyph } from "@/components/Glass";
import { Group, Row } from "@/components/Grouped";
import { cloud } from "@/lib/cloud";
import { errorText } from "@/lib/format";
import { useColors } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { dateStyle: "medium" });

/**
 * The workspace's plan, as Settings › Billing on the desktop has it (Dorks Cloud's entitlements): which plan, what it includes, and for
 * Teams its trial or renewal and its members. Read only: the plan is bought and managed outside the app (Stripe, from the desktop or
 * the web), so the phone shows no price or purchase, as the App Store asks of an app that does not sell through it.
 */
export default function PlanScreen() {
  const c = useColors();
  const { token, org, user } = useWorkspace();
  const [ent, setEnt] = useState<CloudEntitlements>();
  const [error, setError] = useState<string>();
  const orgId = org?.id;
  useFocusEffect(
    useCallback(() => {
      if (!orgId) return;
      let live = true;
      void cloud.entitlements(token, orgId).then(
        (next) => live && (setEnt(next), setError(undefined)),
        (e: unknown) => live && setError(errorText(e)),
      );
      return () => {
        live = false;
      };
    }, [token, orgId]),
  );
  const current: PlanId = ent?.plan ?? (org?.plan === "teams" ? "teams" : "local");
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" style={{ backgroundColor: c.background }} contentContainerStyle={s.body}>
      <Group footer={PLAN_SUMMARIES[current]}>
        <Row label={PLAN_NAMES[current]} detail={org ? workspaceName(org, user) : undefined} value={ent?.trial ? "Free trial" : "Current plan"} />
      </Group>
      <Group title="Includes">
        {PLAN_FEATURES[current].map((f) => (
          <Row key={f} label={f} lead={<Glyph symbol="checkmark" icon={Check} size={15} color={c.brand} weight="semibold" />} />
        ))}
      </Group>
      {current === "teams" && <Subscription ent={ent} error={error} />}
      {current !== "teams" && error ? <Group footer={error}>{null}</Group> : null}
    </ScrollView>
  );
}

/** A Teams workspace's subscription: its trial or renewal date, and its members. */
function Subscription({ ent, error }: { ent: CloudEntitlements | undefined; error: string | undefined }) {
  const c = useColors();
  return (
    <Group title="Subscription" bare footer={error ? `Could not load the subscription: ${error}` : undefined}>
      {!ent && !error && <ActivityIndicator style={s.spinner} color={c.muted} />}
      {ent?.trial && <Row label="Free trial" value={ent.trial.endsAt ? `Ends ${day(ent.trial.endsAt)}` : "On"} />}
      {ent && <Row label={ent.trial ? "First charge" : "Renews"} value={ent.periodEnd ? day(ent.periodEnd) : "Not scheduled"} />}
      {ent && <Row label="Members" value={`${ent.members} of ${ent.memberLimit}`} />}
    </Group>
  );
}

const s = StyleSheet.create({
  body: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 32, gap: 8 },
  spinner: { paddingVertical: 16 },
});
