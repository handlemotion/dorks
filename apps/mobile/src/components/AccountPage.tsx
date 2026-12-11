import type { CloudOrg } from "@dorks/client";
import { useOptionalDorksClient } from "@dorks/client/react";
import * as Haptics from "expo-haptics";
import { useRouter } from "expo-router";
import Check from "lucide-react-native/icons/check";
import Clock from "lucide-react-native/icons/clock";
import LogOut from "lucide-react-native/icons/log-out";
import Mail from "lucide-react-native/icons/mail";
import Puzzle from "lucide-react-native/icons/puzzle";
import Settings from "lucide-react-native/icons/settings";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { SFSymbol } from "expo-symbols";
import { Glyph } from "@/components/Glass";
import type { LucideIcon } from "@/components/Icon";
import { OrgMark, WorkspaceExtras } from "@/components/OrgSwitcher";
import { authClient } from "@/lib/auth";
import { type as size, useColors } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

/**
 * Your account, as a whole page: at Home it is the pager's last page, right of your last dork (a swipe past it, or your avatar, lands
 * here; a swipe back returns to it), and on the welcome screen a pushed page under a native header (`header`). Dressed as a dork's
 * Details sheet: the page colour, your picture and name centred at the top, then grouped rows. Your workspaces (the current one
 * ticked), the workspace's Automations and Plugins, Invitations, Settings, and Sign out last, in red as Mark done is.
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

function Rows({ login, automations }: { login: string | null; automations: boolean }) {
  const c = useColors();
  const router = useRouter();
  const client = useOptionalDorksClient();
  const { org, orgs, user, select } = useWorkspace();
  const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
  const go = (path: "/automations" | "/customize" | "/invite" | "/settings") => router.push(path);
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

      {(automations || !!client) && (
        <Group>
          {automations && <Row label="Automations" symbol="clock.arrow.circlepath" icon={Clock} onPress={() => go("/automations")} chevron />}
          {!!client && <Row label="Plugins" symbol="puzzlepiece.extension" icon={Puzzle} onPress={() => go("/customize")} chevron />}
        </Group>
      )}

      <Group>
        <Row label="Invitations" symbol="envelope" icon={Mail} onPress={() => go("/invite")} chevron />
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
            void authClient.signOut();
          }}
        />
      </Group>
    </>
  );
}

/** A group of rows on a card, hairlines between them, as in a dork's Details. */
function Group({ children }: { children: ReactNode }) {
  const c = useColors();
  const rows = (Array.isArray(children) ? children.flat() : [children]).filter(Boolean);
  return (
    <View style={[s.group, { backgroundColor: c.card }]}>
      {rows.map((row, i) => (
        <View key={i}>
          {i > 0 && <View style={[s.rule, { backgroundColor: c.hairline }]} />}
          {row}
        </View>
      ))}
    </View>
  );
}

function Row({
  label,
  symbol,
  icon,
  lead,
  onPress,
  selected,
  chevron,
  danger,
}: {
  label: string;
  symbol?: SFSymbol;
  icon?: LucideIcon;
  lead?: ReactNode;
  onPress: () => void;
  selected?: boolean;
  chevron?: boolean;
  danger?: boolean;
}) {
  const c = useColors();
  const color = danger ? c.danger : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={selected !== undefined ? { selected } : undefined}
      onPress={onPress}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: c.selected }]}
    >
      <View style={s.lead}>{lead ?? (symbol && icon ? <Glyph symbol={symbol} icon={icon} size={18} color={color} /> : null)}</View>
      <Text numberOfLines={1} style={[s.label, { color }]}>
        {label}
      </Text>
      {selected && <Glyph symbol="checkmark" icon={Check} size={15} color={c.brand} weight="semibold" />}
      {chevron && <Glyph symbol="chevron.right" icon={ChevronRight} size={12} color={c.subtle} weight="semibold" />}
    </Pressable>
  );
}

const s = StyleSheet.create({
  fill: { flex: 1 },
  body: { paddingHorizontal: 16, gap: 8 },
  who: { alignItems: "center", gap: 6, paddingBottom: 18 },
  name: { fontSize: 20, lineHeight: 26, fontWeight: "500", textAlign: "center", marginTop: 4 },
  email: { fontSize: size.small, lineHeight: 18 },
  group: { borderRadius: 16, overflow: "hidden", marginBottom: 16 },
  rule: { height: StyleSheet.hairlineWidth, marginLeft: 50 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 50, paddingHorizontal: 16 },
  lead: { width: 22, alignItems: "center", justifyContent: "center" },
  label: { flex: 1, minWidth: 0, fontSize: size.ui },
});
