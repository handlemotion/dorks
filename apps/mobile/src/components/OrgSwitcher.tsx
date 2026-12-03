import type { CloudOrg } from "@dorks/client";
import { useGithubRepos, useOptionalDorksClient } from "@dorks/client/react";
import { Button, Divider, Host, Menu, Picker, RNHostView, Text as UIText } from "@expo/ui/swift-ui";
import { accessibilityLabel, tag } from "@expo/ui/swift-ui/modifiers";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { type as size, useColors } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

/** The GitHub login of the workspace's server, for the personal mark when the account has no picture. Only inside a workspace. */
function GithubLogin({ children }: { children: (login: string | null) => React.ReactNode }) {
  return children(useGithubRepos()?.login ?? null);
}

/**
 * An org's mark, as on desktop (OrgSwitcher's OrgMark): the personal workspace is you, round (your Dorks Cloud picture, else your
 * GitHub avatar, else your initial); a team is its logo, or its initial, on a rounded square.
 */
export function OrgMark({ org, size: px = 22, login }: { org: CloudOrg | undefined; size?: number; login?: string | null }) {
  const c = useColors();
  const { user } = useWorkspace();
  const [failed, setFailed] = useState<string>();
  const personal = !org || org.personal;
  const src = personal ? (user.image ?? (login ? `https://github.com/${encodeURIComponent(login)}.png?size=${px * 3}` : null)) : org.logo;
  const box = { width: px, height: px, borderRadius: personal ? px / 2 : Math.round(px / 4) };
  if (src && failed !== src) {
    return <Image source={{ uri: src }} style={[box, { backgroundColor: c.fill }]} cachePolicy="memory-disk" transition={120} onError={() => setFailed(src)} accessibilityIgnoresInvertColors />;
  }
  const initial = ((personal ? user.name || user.email : org.name).trim().charAt(0) || "·").toUpperCase();
  return (
    <View style={[box, s.initial, { backgroundColor: c.selected }]}>
      <Text style={[s.initialText, { color: c.muted, fontSize: Math.round(px * 0.45) }]}>{initial}</Text>
    </View>
  );
}

/**
 * Where you work, at the top of the home page as at the top of the desktop sidebar: the current workspace's mark and name. Tapping it
 * opens the native menu: your personal workspace first, then your teams, then Invitations.
 */
export function OrgSwitcher() {
  const { org, orgs, user, select, name } = useWorkspace();
  const client = useOptionalDorksClient();
  const router = useRouter();
  const c = useColors();
  const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
  const label = (login: string | null) => (
    <RNHostView matchContents>
      <View style={s.label}>
        <OrgMark org={org} login={login} />
        <Text numberOfLines={1} style={[s.name, { color: c.text }]}>
          {name ?? "Workspaces"}
        </Text>
        <Icon icon={ChevronDown} size={14} color={c.muted} />
      </View>
    </RNHostView>
  );
  const menu = (login: string | null) => (
    <Host matchContents style={s.host}>
      <Menu modifiers={[accessibilityLabel(name ? `Switch workspace, currently ${name}` : "Workspaces")]} label={label(login)}>
        {sorted.length > 0 && (
          <Picker selection={org?.id ?? ""} onSelectionChange={(id: string) => select(id)}>
            {sorted.map((o) => (
              <UIText key={o.id} modifiers={[tag(o.id)]}>
                {workspaceName(o, user)}
              </UIText>
            ))}
          </Picker>
        )}
        <Divider />
        <Button label="Invitations" onPress={() => router.push("/invite")} />
      </Menu>
    </Host>
  );
  return client ? <GithubLogin>{menu}</GithubLogin> : menu(null);
}

const s = StyleSheet.create({
  host: { flexShrink: 1, minWidth: 0 },
  label: { flexDirection: "row", alignItems: "center", gap: 8, height: 44, paddingRight: 4, maxWidth: 280 },
  name: { flexShrink: 1, fontSize: size.ui, fontWeight: "500" },
  initial: { alignItems: "center", justifyContent: "center" },
  initialText: { fontWeight: "500" },
});
