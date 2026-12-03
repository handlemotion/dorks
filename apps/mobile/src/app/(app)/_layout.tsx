import { Stack } from "expo-router";
import { View } from "react-native";
import { authClient } from "@/lib/auth";
import { WorkspaceClientProvider, WorkspacesProvider, useWorkspace } from "@/lib/workspaces";
import { useSplashDone } from "@/lib/splash";
import { useColors } from "@/lib/theme";

function AppStack() {
  const c = useColors();
  const { orgs, target, error } = useWorkspace();
  useSplashDone(orgs !== undefined || !!error);
  if (orgs === undefined && !error) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  return (
    <Stack screenOptions={{ headerShown: false, headerBackButtonDisplayMode: "minimal" }}>
      <Stack.Protected guard={!!target}>
        <Stack.Screen name="index" />
        {/* The chat's header is the thread's own page colour with no hairline, so the rail and the thread read as one surface. */}
        <Stack.Screen name="chat/[id]" options={{ headerShown: true, title: "New chat", headerShadowVisible: false, headerStyle: { backgroundColor: c.thread } }} />
        <Stack.Screen name="customize" options={{ headerShown: true, title: "Plugins" }} />
        <Stack.Screen name="automations" options={{ headerShown: true, title: "Automations" }} />
      </Stack.Protected>
      <Stack.Protected guard={!target}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
      <Stack.Screen name="settings" options={{ headerShown: true, title: "Settings", headerLargeTitle: true, headerTransparent: true }} />
      <Stack.Screen name="invite/index" options={{ headerShown: true, title: "Invitations" }} />
      <Stack.Screen name="invite/[code]" options={{ headerShown: true, title: "Invitation" }} />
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
