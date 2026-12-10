import type { CloudOrg } from "@dorks/client";
import { useGithubRepos, useOptionalDorksClient } from "@dorks/client/react";
import { Button, Divider, Picker, Text as UIText } from "@expo/ui/swift-ui";
import { tag } from "@expo/ui/swift-ui/modifiers";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { GlassMenu } from "@/components/GlassMenu";
import { useColors } from "@/lib/theme";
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
 * You, as a glass circle at the inbox's top left: your avatar in every workspace (the inbox has no title naming one). Tapping it opens
 * the native menu: the workspace picker, your personal workspace first and the current one checked, then Invitations.
 */
export function OrgSwitcher() {
  const { org, orgs, user, select, name } = useWorkspace();
  const client = useOptionalDorksClient();
  const router = useRouter();
  const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
  const menu = (login: string | null) => (
    <GlassMenu label={name ? `Account and workspaces, currently ${name}` : "Account and workspaces"} face={<OrgMark org={undefined} login={login} size={30} />}>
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
      <Button label="Invitations" systemImage="envelope" onPress={() => router.push("/invite")} />
    </GlassMenu>
  );
  return client ? <GithubLogin>{menu}</GithubLogin> : menu(null);
}

const s = StyleSheet.create({
  initial: { alignItems: "center", justifyContent: "center" },
  initialText: { fontWeight: "500" },
});
