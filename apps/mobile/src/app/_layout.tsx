import { Inter_400Regular, Inter_500Medium, useFonts } from "@expo-google-fonts/inter";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import { StatusBar } from "expo-status-bar";
import * as Updates from "expo-updates";
import { useEffect, useRef } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { authClient } from "@/lib/auth";
import { clearDrafts } from "@/lib/drafts";
import { clearLaunchCache } from "@/lib/launchCache";
import { holdSplash } from "@/lib/splash";
import { useColors, useIsDark } from "@/lib/theme";
import { clearWidgetsOnSignOut } from "@/lib/widgets";

holdSplash();

/** An EAS Update downloaded at launch (expo-updates checks on load) is applied at once, before there is anything to lose. */
function useLaunchUpdate() {
  const { isUpdatePending } = Updates.useUpdates();
  useEffect(() => {
    if (isUpdatePending && !__DEV__) void Updates.reloadAsync();
  }, [isUpdatePending]);
}

export default function RootLayout() {
  const c = useColors();
  const dark = useIsDark();
  const { data: session, isPending } = authClient.useSession();
  const [fontsLoaded] = useFonts({ Inter_400Regular, Inter_500Medium });
  useLaunchUpdate();
  const signedOut = !isPending && !session;
  const hadSession = useRef(false);
  useEffect(() => {
    if (session) hadSession.current = true;
    if (!signedOut) return;
    clearLaunchCache();
    clearDrafts();
    // Keep the initial widget preview intact on a fresh install before sign-in; clear only after an actual sign-out.
    if (hadSession.current) {
      hadSession.current = false;
      clearWidgetsOnSignOut();
    }
  }, [session, signedOut]);
  const base = dark ? DarkTheme : DefaultTheme;
  const theme = { ...base, colors: { ...base.colors, background: c.background, card: c.background, text: c.text, border: c.hairline, primary: c.brand } };
  // The launch screen stays up (holdSplash) until the first real screen lets it go: sign-in, or the app once its workspaces load.
  // A session the keychain kept (Better Auth's expo cache) opens the app at once; the network check that follows signs out a
  // session the server no longer has.
  if ((isPending && !session) || !fontsLoaded) return null;
  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: c.background }}>
      <KeyboardProvider>
        <ThemeProvider value={theme}>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Protected guard={!!session}>
              <Stack.Screen name="(app)" />
            </Stack.Protected>
            <Stack.Protected guard={!session}>
              <Stack.Screen name="sign-in" />
              <Stack.Screen name="sign-in-email" />
              <Stack.Screen name="sign-in-code" />
            </Stack.Protected>
          </Stack>
          <StatusBar style="auto" />
        </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}
