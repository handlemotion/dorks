import { isLiquidGlassAvailable } from "expo-glass-effect";
import { Stack } from "expo-router";
import { View } from "react-native";
import { PortalProvider } from "react-native-teleport";
import { ThreadPool } from "@/components/ThreadPool";
import { authClient } from "@/lib/auth";
import { usePushOpen, usePushRegistration } from "@/lib/push";
import { WorkspaceClientProvider, WorkspacesProvider, useWorkspace } from "@/lib/workspaces";
import { useSplashDone } from "@/lib/splash";
import { useColors } from "@/lib/theme";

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

function AppStack() {
  const c = useColors();
  const { orgs, org, target, error, token, select } = useWorkspace();
  useSplashDone(orgs !== undefined || !!error);
  // Notifications (docs/mobile.md): this phone's token with Dorks Cloud, and a tapped one opens its dork.
  usePushRegistration(token);
  usePushOpen(org?.id, select);
  if (orgs === undefined && !error) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  return (
    <Stack screenOptions={{ headerShown: false, headerBackButtonDisplayMode: "minimal" }}>
      <Stack.Protected guard={!!target}>
        <Stack.Screen name="index" />
        {/* The dorks' pager and a worker's thread draw their own floating chrome (FloatingBar): glass circles and a pill, no bar. */}
        <Stack.Screen name="chat/[id]" />
        {/* A dork's Details: a native sheet over its thread, half height first, pulled up to full. */}
        <Stack.Screen
          name="dork/[id]"
          options={{ presentation: "formSheet", sheetAllowedDetents: [0.62, 1], sheetGrabberVisible: true, sheetCornerRadius: 28, contentStyle: { backgroundColor: c.background } }}
        />
        <Stack.Screen name="builds" options={{ ...page, title: "Builds" }} />
        <Stack.Screen name="customize" options={{ ...page, title: "Plugins" }} />
        <Stack.Screen name="automations" options={{ ...page, title: "Automations" }} />
        <Stack.Screen name="github" options={{ ...page, title: "GitHub" }} />
        <Stack.Screen name="vault" options={{ ...page, title: "Vault" }} />
        <Stack.Screen name="models" options={{ ...page, title: "Models" }} />
        {/* Add to the vault, or edit an item: a native sheet over the vault, full height for the keyboard. */}
        <Stack.Screen
          name="vault-item"
          options={{ presentation: "formSheet", sheetAllowedDetents: [1], sheetGrabberVisible: true, sheetCornerRadius: 28, contentStyle: { backgroundColor: c.background } }}
        />
        {/* Native iOS UISheetPresentationController drawers for model, workspace, and open PRs. */}
        <Stack.Screen
          name="sheet/model"
          options={{ presentation: "formSheet", sheetAllowedDetents: [0.56, 0.92], sheetGrabberVisible: true, sheetCornerRadius: 32, contentStyle: { backgroundColor: c.shell } }}
        />
        <Stack.Screen
          name="sheet/workspace"
          options={{ presentation: "formSheet", sheetAllowedDetents: [0.62, 0.94], sheetGrabberVisible: true, sheetCornerRadius: 32, contentStyle: { backgroundColor: c.shell } }}
        />
        <Stack.Screen
          name="sheet/prs"
          options={{ presentation: "formSheet", sheetAllowedDetents: [0.44, 0.72], sheetGrabberVisible: true, sheetCornerRadius: 32, contentStyle: { backgroundColor: c.shell } }}
        />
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
  );
}

/** Signed in: workspaces for this account and a fresh client and navigation state for each destination. */
export default function AppLayout() {
  const { data } = authClient.useSession();
  if (!data?.session.token) return null;
  return (
    <WorkspacesProvider key={data.user.id} token={data.session.token} user={data.user}>
      <WorkspaceClientProvider>
        {/* Worker chats borrow an already loaded thread from the pool, moved into their screen (react-native-teleport). */}
        <PortalProvider>
          <ThreadPool>
            <AppStack />
          </ThreadPool>
        </PortalProvider>
      </WorkspaceClientProvider>
    </WorkspacesProvider>
  );
}
