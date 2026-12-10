import type { CloudOrg } from "@dorks/client";
import { useAutomations, useGithubRepos, useOptionalDorksClient } from "@dorks/client/react";
import { Button, Divider, Host, Menu, Picker, RNHostView, Text as UIText } from "@expo/ui/swift-ui";
import { accessibilityLabel, tag } from "@expo/ui/swift-ui/modifiers";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { authClient } from "@/lib/auth";
import { useColors } from "@/lib/theme";
import { workspaceName } from "@/lib/workspace";
import { useWorkspace } from "@/lib/workspaces";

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
 * You, at the top left of the dorks: your avatar alone, no glass around it, in every workspace (the home has no title naming one).
 * Tapping it opens the native menu: the workspace picker (your personal workspace first, the current one checked), the workspace's
 * Automations and Plugins, then Settings and Sign out.
 */
export function OrgSwitcher() {
  const { org, orgs, user, select, name } = useWorkspace();
  const client = useOptionalDorksClient();
  const router = useRouter();
  const sorted = [...(orgs ?? [])].sort((a, b) => Number(b.personal) - Number(a.personal));
  const menu = (login: string | null, automations: boolean) => (
    <Host matchContents>
      <Menu
        modifiers={[accessibilityLabel(name ? `Account and workspaces, currently ${name}` : "Account and workspaces")]}
        label={
          <RNHostView matchContents>
            <View style={s.avatar}>
              <OrgMark org={undefined} login={login} size={32} />
            </View>
          </RNHostView>
        }
      >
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
        {automations && <Button label="Automations" systemImage="clock.arrow.circlepath" onPress={() => router.push("/automations")} />}
        {!!client && <Button label="Plugins" systemImage="puzzlepiece.extension" onPress={() => router.push("/customize")} />}
        <Divider />
        <Button label="Settings" systemImage="gearshape" onPress={() => router.push("/settings")} />
        <Button label="Sign out" systemImage="rectangle.portrait.and.arrow.right" role="destructive" onPress={() => void authClient.signOut()} />
      </Menu>
    </Host>
  );
  return client ? <WorkspaceExtras>{menu}</WorkspaceExtras> : menu(null, false);
}

/** What the menu needs from inside a workspace: the GitHub login (for the mark) and whether Automations belongs in it. */
function WorkspaceExtras({ children }: { children: (login: string | null, automations: boolean) => React.ReactNode }) {
  const { org } = useWorkspace();
  const automations = useAutomations();
  // Automations are a team's (a personal workspace has no always-on server); a personal one keeps the page while it still has some.
  const show = (!!org && !org.personal && org.plan === "teams") || (automations?.length ?? 0) > 0;
  return children(useGithubRepos()?.login ?? null, show);
}

const s = StyleSheet.create({
  initial: { alignItems: "center", justifyContent: "center" },
  initialText: { fontWeight: "500" },
  // A 44pt target around the 32pt mark.
  avatar: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
