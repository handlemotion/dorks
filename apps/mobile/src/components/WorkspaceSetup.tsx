import type { Settings } from "@dorks/client";
import { useDorksClient } from "@dorks/client/react";
import { openBrowserAsync } from "expo-web-browser";
import { StyleSheet, Text, View } from "react-native";
import { Button } from "@/components/Button";
import { useAction } from "@/lib/signIn";
import { radius, type as size, useColors } from "@/lib/theme";
import { useWorkspace } from "@/lib/workspaces";

export function WorkspaceSetup({ settings }: { settings: Settings }) {
  const c = useColors();
  const client = useDorksClient();
  const { actions } = client;
  const { org } = useWorkspace();
  const canManage = org?.role?.split(",").some((role) => ["admin", "owner"].includes(role.trim()));
  const missingAgent = ![settings.claudeToken, settings.codexAccount, settings.antigravityReady, settings.devinReady].some(Boolean);
  const needsSetup = !settings.boatKey || missingAgent;
  const setup = useAction(async () => {
    const boat = !settings.boatKey ? await actions.signInBoat() : null;
    await openBrowserAsync(boat?.url ?? "https://dorks.build/onboarding");
    client.settings().invalidate();
  });
  const github = useAction(async () => {
    const url = await actions.githubInstallUrl("https://dorks.build/onboarding");
    await openBrowserAsync(url);
    await actions.refreshGithub();
  });

  if (!needsSetup && (settings.github.configured || !canManage)) return null;
  return (
    <View style={[s.card, { backgroundColor: c.card }]}>
      {needsSetup && <Text style={{ color: c.text }}>{canManage ? "Finish setting up this workspace" : "Ask a workspace admin to finish setup."}</Text>}
      {canManage && needsSetup && (
        <Button label={!settings.boatKey ? "Connect Boat" : "Connect an agent"} intent="outline" size="sm" style={s.button} onPress={() => setup.run()} isPending={setup.isPending} />
      )}
      {canManage && !settings.github.configured && <Button label="Connect GitHub" intent="outline" size="sm" style={s.button} onPress={() => github.run()} isPending={github.isPending} />}
      {!!(setup.error ?? github.error) && (
        <Text accessibilityRole="alert" style={{ color: c.danger, fontSize: size.small }}>
          {(setup.error ?? github.error)?.message}
        </Text>
      )}
    </View>
  );
}
const s = StyleSheet.create({ card: { padding: 14, gap: 8, borderRadius: radius.control }, button: { borderRadius: radius.control, minHeight: 44 } });
