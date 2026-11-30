import { Stack } from "expo-router";
import { View } from "react-native";
import { Shell } from "@/components/Shell";
import { Sidebar } from "@/components/Sidebar";
import { authClient } from "@/lib/auth";
import { CurrentChatProvider } from "@/lib/chat";
import { WorkspaceClientProvider, WorkspacesProvider, useWorkspace } from "@/lib/workspaces";
import { useSplashDone } from "@/lib/splash";
import { useColors } from "@/lib/theme";

function AppStack() {
  const c = useColors();
  const { orgs, target, error } = useWorkspace();
  useSplashDone(orgs !== undefined || !!error);
  if (orgs === undefined && !error) return <View style={{ flex: 1, backgroundColor: c.background }} />;
  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!!target}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="pr" options={{ presentation: "formSheet", sheetAllowedDetents: [0.6, 1], sheetGrabberVisible: true, sheetCornerRadius: 28 }} />
      </Stack.Protected>
      <Stack.Protected guard={!target}>
        <Stack.Screen name="welcome" />
      </Stack.Protected>
      <Stack.Screen name="settings" options={{ headerShown: true, title: "Settings", headerLargeTitle: true, headerTransparent: true }} />
      <Stack.Screen name="invite/index" options={{ headerShown: true, title: "Invitations" }} />
      <Stack.Screen name="invite/[code]" options={{ headerShown: true, title: "Invitation" }} />
      <Stack.Screen name="pair" options={{ presentation: "formSheet", sheetAllowedDetents: [0.85], sheetGrabberVisible: true, sheetCornerRadius: 28 }} />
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
        <CurrentChatProvider>
          <Shell sidebar={<Sidebar />}>
            <AppStack />
          </Shell>
        </CurrentChatProvider>
      </WorkspaceClientProvider>
    </WorkspacesProvider>
  );
}
