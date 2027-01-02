import { isLiquidGlassAvailable } from "expo-glass-effect";
import { Stack } from "expo-router";
import { View } from "react-native";
import { authClient } from "@/lib/auth";
import { usePushOpen, usePushRegistration } from "@/lib/push";
import { WorkspaceClientProvider, WorkspacesProvider, useWorkspace } from "@/lib/workspaces";
import { useSplashDone } from "@/lib/splash";
import { useColors } from "@/lib/theme";
import { WidgetsSync } from "@/lib/widgets";

/**
 * A pushed page's native header, with no fill: the title and the system's glass back button over the page, which scrolls under them.
 * Before iOS 26 the header blurs what passes under it instead.
 */
/**
 * The dorks' pager sits under every page, so one opened straight from a link (dorks://vault) has the same back button as one pushed
 * from the account page. Signed out, the pager is guarded and the first open screen takes its place.
 */
export const unstable_settings = { anchor: "index" };

const page = { headerShown: true, headerTransparent: true, headerShadowVisible: false, headerBlurEffect: isLiquidGlassAvailable() ? undefined : "systemChromeMaterial" } as const;

const sheetCornerRadius = isLiquidGlassAvailable() ? undefined : 32;
const sheetOptions = (backgroundColor: string, detents: number[]) =>
  ({
    presentation: "formSheet",
    sheetAllowedDetents: detents,
    sheetGrabberVisible: true,
    sheetExpandsWhenScrolledToEdge: true,
    ...(sheetCornerRadius !== undefined ? { sheetCornerRadius } : {}),
    contentStyle: { backgroundColor },
  }) as const;

function AppStack() {
  const c = useColors();
  const { orgs, org, target, error, token, select } = useWorkspace();
  useSplashDone(orgs !== undefined || !!error);
  // Notifications (docs/mobile.md): this phone's token with Dorks Cloud, and a tapped one opens its dork.
  usePushRegistration(token);
  usePushOpen(org?.id, select);
  if (orgs === undefined && !error) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  return (
    <>
      {target ? <WidgetsSync /> : null}
      <Stack screenOptions={{ headerShown: false, headerBackButtonDisplayMode: "minimal" }}>
        <Stack.Protected guard={!!target}>
          <Stack.Screen name="index" />
          {/* The dorks' pager and a worker's thread draw their own floating chrome (FloatingBar): glass circles and a pill, no bar. */}
          <Stack.Screen name="chat/[id]" />
          {/* A dork's Details: a native sheet over its thread, half height first, pulled up to full. */}
          <Stack.Screen name="dork/[id]" options={sheetOptions(c.shell, [0.62, 1])} />
          {/* Deep-link redirects into the main center island. */}
          <Stack.Screen name="builds" options={{ headerShown: false, animation: "none" }} />
          <Stack.Screen name="customize" options={{ headerShown: false, animation: "none" }} />
          <Stack.Screen name="automations" options={{ headerShown: false, animation: "none" }} />
          <Stack.Screen name="usage" options={{ headerShown: false, animation: "none" }} />
          <Stack.Screen name="github" options={{ ...page, title: "GitHub" }} />
          <Stack.Screen name="vault" options={{ ...page, title: "Vault" }} />
          <Stack.Screen name="models" options={{ ...page, title: "Models" }} />
          {/* Add to the vault, or edit an item: a native sheet over the vault, full height for the keyboard. */}
          <Stack.Screen name="vault-item" options={sheetOptions(c.shell, [1])} />
          {/* Native iOS UISheetPresentationController drawers for model, workspace, open PRs, shipping checks, PR details, and Builds/Plugins/Automations. */}
          <Stack.Screen name="sheet/model" options={sheetOptions(c.shell, [0.58, 0.92])} />
          <Stack.Screen name="sheet/workspace" options={sheetOptions(c.shell, [0.64, 0.94])} />
          <Stack.Screen name="sheet/prs" options={sheetOptions(c.shell, [0.48, 0.78])} />
          <Stack.Screen name="sheet/ship" options={sheetOptions(c.shell, [0.52, 0.9])} />
          <Stack.Screen name="sheet/pr-detail" options={{ presentation: "pageSheet", contentStyle: { backgroundColor: c.island } }} />
          <Stack.Screen name="sheet/build-detail" options={sheetOptions(c.shell, [0.82, 1])} />
          <Stack.Screen name="sheet/plugin-detail" options={sheetOptions(c.shell, [0.68, 0.94])} />
          <Stack.Screen name="sheet/plugin-form" options={sheetOptions(c.shell, [0.85, 1])} />
          <Stack.Screen name="sheet/skill-install" options={sheetOptions(c.shell, [0.76, 0.96])} />
          <Stack.Screen name="sheet/automation-detail" options={sheetOptions(c.shell, [0.8, 1])} />
          <Stack.Screen name="sheet/automation-form" options={sheetOptions(c.shell, [0.88, 1])} />
        </Stack.Protected>
        <Stack.Protected guard={!target}>
          <Stack.Screen name="welcome" />
        </Stack.Protected>
        <Stack.Screen name="settings" options={{ ...page, title: "Settings" }} />
        <Stack.Screen name="notifications" options={{ ...page, title: "Notifications" }} />
        <Stack.Screen name="account" options={{ ...page, title: "Account" }} />
        <Stack.Screen name="plan" options={{ ...page, title: "Plan" }} />
        <Stack.Screen name="invite/index" options={{ ...page, title: "Invitations" }} />
        <Stack.Screen name="invite/[code]" options={{ ...page, title: "Invitation" }} />
      </Stack>
    </>
  );
}

/** Signed in: workspaces for this account and a fresh client and navigation state for each destination. */
export default function AppLayout() {
  const { data } = authClient.useSession();
  if (!data?.session.token) return null;
  return (
    <WorkspacesProvider key={data.user.id} token={data.session.token} user={data.user}>
      <WorkspaceClientProvider>
        <AppStack />
      </WorkspaceClientProvider>
    </WorkspacesProvider>
  );
}
