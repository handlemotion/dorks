import type { CloudOrg } from "@dorks/client";
import { useOptionalDorksClient, useUsage } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import { Bell, Box, Clock, Cpu, CreditCard, Gauge, KeyRound, LogOut, Mail, Puzzle, Settings } from "@/components/icons";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Group, Row } from "@/components/Grouped";
import { GithubLogo } from "@/components/Icon";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import { signOut } from "@/lib/push";
import { type as size, useColors } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";
import { usageSummaryStats } from "@/widgets/usageSnapshot";

/**
 * Your account, as a whole page: at Home it is the pager's last page, right of your last dork (a swipe past it, or your avatar, lands
 * here; a swipe back returns to it), and on the welcome screen a pushed page under a native header (`header`). Dressed as a dork's
 * Details sheet: the page colour, your picture and name centred at the top, then grouped rows. Your workspaces (the current one
 * ticked); the workspace's Automations, Plugins, GitHub and Vault; its Plan, Invitations and Settings; and Sign out last, in red as
 * Mark done is.
 */
export function AccountPage({ header }: { header?: boolean }) {
  const c = useColors();
  const { top, bottom } = useSafeAreaInsets();
  return (
    <ScrollView
      style={[s.fill, { backgroundColor: c.background }]}
      contentInsetAdjustmentBehavior={header ? "automatic" : "never"}
      contentContainerStyle={[s.body, { paddingTop: header ? 20 : top + 28, paddingBottom: bottom + 24 }]}
      showsVerticalScrollIndicator={false}
    >
      <AccountBody />
    </ScrollView>
  );
}

function AccountBody() {
  const client = useOptionalDorksClient();
  return client ? <WorkspaceExtras>{(login, automations) => <Rows login={login} automations={automations} />}</WorkspaceExtras> : <Rows login={null} automations={false} />;
}

/** The plan's short name, as the row's value (Plan shows the rest). */
const planLabel = (org: CloudOrg) => (org.plan === "teams" ? "Teams" : "Free");

function Rows({ login, automations }: { login: string | null; automations: boolean }) {
  const c = useColors();
  const router = useRouter();
  const client = useOptionalDorksClient();
  const { org, orgs, user, select, token } = useWorkspace();
  const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
  const go = (path: "/github" | "/vault" | "/models" | "/plan" | "/invite" | "/notifications" | "/settings") => router.push(path);
  const goMain = (page: "builds" | "plugins" | "automations" | "usage") => router.dismissTo({ pathname: "/", params: { page } });
  const pick = (o: CloudOrg) => {
    void Haptics.selectionAsync();
    if (o.id !== org?.id) select(o.id);
  };
  return (
    <>
      <View style={s.who}>
        <OrgMark org={undefined} login={login} size={72} />
        <Text accessibilityRole="header" numberOfLines={2} style={[s.name, { color: c.text }]}>
          {user.name || user.email}
        </Text>
        {user.name ? (
          <Text numberOfLines={1} style={[s.email, { color: c.muted }]}>
            {user.email}
          </Text>
        ) : null}
      </View>

      {sorted.length > 1 && (
        <Group>
          {sorted.map((o) => (
            <Row key={o.id} onPress={() => pick(o)} label={workspaceName(o, user)} selected={o.id === org?.id} lead={<OrgMark org={o} login={login} size={26} />} />
          ))}
        </Group>
      )}

      {!!client && (
        <Group>
          <Row label="Builds" symbol="shippingbox" icon={Box} onPress={() => goMain("builds")} chevron />
          <Row label="Plugins" symbol="puzzlepiece.extension" icon={Puzzle} onPress={() => goMain("plugins")} chevron />
          {automations && <Row label="Automations" symbol="clock.arrow.circlepath" icon={Clock} onPress={() => goMain("automations")} chevron />}
          <UsageAccountRow onPress={() => goMain("usage")} />
          <Row label="GitHub" lead={<GithubLogo size={18} color={c.text} />} onPress={() => go("/github")} chevron />
          <Row label="Vault" symbol="key" icon={KeyRound} onPress={() => go("/vault")} chevron />
          <Row label="Models" symbol="cpu" icon={Cpu} onPress={() => go("/models")} chevron />
        </Group>
      )}

      <Group>
        {org && <Row label="Plan" value={planLabel(org)} symbol="creditcard" icon={CreditCard} onPress={() => go("/plan")} chevron />}
        <Row label="Invitations" symbol="envelope" icon={Mail} onPress={() => go("/invite")} chevron />
        <Row label="Notifications" symbol="bell" icon={Bell} onPress={() => go("/notifications")} chevron />
        <Row label="Settings" symbol="gearshape" icon={Settings} onPress={() => go("/settings")} chevron />
      </Group>

      <Group>
        <Row
          label="Sign out"
          symbol="rectangle.portrait.and.arrow.right"
          icon={LogOut}
          danger
          onPress={() => {
            void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            void signOut(token);
          }}
        />
      </Group>
    </>
  );
}

function UsageAccountRow({ onPress }: { onPress: () => void }) {
  const usage = useUsage();
  const { tightestLeft } = usageSummaryStats(usage);
  return <Row label="Usage" value={tightestLeft !== undefined ? `${tightestLeft}% left` : undefined} symbol="gauge.with.dots.needle.33percent" icon={Gauge} onPress={onPress} chevron />;
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingHorizontal: 16, gap: 8 },
  who: { alignItems: "center", gap: 6, paddingBottom: 18 },
  name: { fontSize: 20, lineHeight: 26, fontWeight: "500", textAlign: "center", marginTop: 4 },
  email: { fontSize: size.small, lineHeight: 18 },
});
