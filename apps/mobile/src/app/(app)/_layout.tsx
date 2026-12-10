import { isLiquidGlassAvailable } from "expo-glass-effect";
import { Stack } from "expo-router";
import { View } from "react-native";
import { authClient } from "@/lib/auth";
import { WorkspaceClientProvider, WorkspacesProvider, useWorkspace } from "@/lib/workspaces";
import { useSplashDone } from "@/lib/splash";
import { useColors } from "@/lib/theme";

/**
 * A pushed page's native header, with no fill: the title and the system's glass back button over the page, which scrolls under them.
 * Before iOS 26 the header blurs what passes under it instead.
 */
const page = { headerShown: true, headerTransparent: true, headerShadowVisible: false, headerBlurEffect: isLiquidGlassAvailable() ? undefined : "systemChromeMaterial" } as const;

function AppStack() {
  const c = useColors();
  const { orgs, target, error } = useWorkspace();
  useSplashDone(orgs !== undefined || !!error);
  if (orgs === undefined && !error) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  return (
    <Stack screenOptions={{ headerShown: false, headerBackButtonDisplayMode: "minimal" }}>
      <Stack.Protected guard={!!target}>
        <Stack.Screen name="index" />
        {/* The inbox and a thread draw their own floating chrome (FloatingBar): glass circles and a pill, no bar. */}
        {/* Launch opens the primary's thread over the inbox at once (`home`), with no slide; every other thread pushes as usual. */}
        <Stack.Screen name="chat/[id]" options={({ route }) => ({ animation: (route.params as { home?: string } | undefined)?.home ? "none" : "default" })} />
        {/* A dork's Details: a native sheet over its thread, half height first, pulled up to full. */}
        <Stack.Screen
          name="dork/[id]"
          options={{ presentation: "formSheet", sheetAllowedDetents: [0.62, 1], sheetGrabberVisible: true, sheetCornerRadius: 28, contentStyle: { backgroundColor: c.background } }}
        />
        <Stack.Screen name="customize" options={{ ...page, title: "Plugins" }} />
        <Stack.Screen name="automations" options={{ ...page, title: "Automations" }} />
      </Stack.Protected>
      <Stack.Protected guard={!target}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
      <Stack.Screen name="settings" options={{ ...page, title: "Settings" }} />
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
        <AppStack />
      </WorkspaceClientProvider>
    </WorkspacesProvider>
  );
}
