import type { CloudOrg } from "@dorks/client";
import { useAutomations, useGithubRepos, useOptionalDorksClient } from "@dorks/client/react";
import { Image } from "expo-image";
import { useState } from "react";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useColors } from "@/lib/theme";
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
 * Tapping it opens your drawer (AccountDrawer) from the right: your workspaces, the workspace's Automations and Plugins, Invitations,
 * Settings and Sign out. A press scales it to 0.96, as the glass circles do.
 */
export function OrgSwitcher({ onPress }: { onPress: () => void }) {
  const { name } = useWorkspace();
  const client = useOptionalDorksClient();
  const button = (login: string | null) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={name ? `Account and workspaces, currently ${name}` : "Account and workspaces"}
      accessibilityHint="Opens your account drawer"
      onPress={onPress}
      style={({ pressed }) => [s.avatar, pressed && s.pressed]}
    >
      <OrgMark org={undefined} login={login} size={32} />
    </Pressable>
  );
  return client ? <WorkspaceExtras>{(login) => button(login)}</WorkspaceExtras> : button(null);
}

/** What the account needs from inside a workspace: the GitHub login (for your mark) and whether Automations belongs to it. */
export function WorkspaceExtras({ children }: { children: (login: string | null, automations: boolean) => ReactNode }) {
  const show = useShowsAutomations();
  return children(useGithubRepos()?.login ?? null, show);
}

/** Whether Automations belongs to this workspace: a team's (a personal workspace has no always-on server), or one that still has some. */
export function useShowsAutomations() {
  const { org } = useWorkspace();
  const automations = useAutomations();
  return (!!org && !org.personal && org.plan === "teams") || (automations?.length ?? 0) > 0;
}

const s = StyleSheet.create({
  initial: { alignItems: "center", justifyContent: "center" },
  initialText: { fontWeight: "500" },
  // A 44pt target around the 32pt mark.
  avatar: { width: 44, height: 44, alignItems: "center", justifyContent: "center", transitionProperty: "transform", transitionDuration: 120, transitionTimingFunction: "ease-out" },
  pressed: { transform: [{ scale: 0.96 }] },
});
