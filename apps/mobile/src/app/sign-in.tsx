import * as AppleAuthentication from "expo-apple-authentication";
import { Image } from "expo-image";
import { router } from "expo-router";
import { Mail } from "@/components/icons";
import { useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Button } from "@/components/Button";
import { ChatGradient } from "@/components/ChatGradient";
import { AppleLogo, GithubLogo, Icon } from "@/components/Icon";
import { authClient } from "@/lib/auth";
import { signInWithApple, signInWithGithub, signInWithGoogle, useAction, useSignInMethods } from "@/lib/signIn";
import { useSplashDone } from "@/lib/splash";
import { fonts, useColors, useIsDark } from "@/lib/theme";

type Social = "google" | "github" | "apple";

const mark = { light: require("../../assets/icon.png"), dark: require("../../assets/icon-dark.png") };
const google = require("../../assets/sign-in/google.png");

/** Sign-in: Apple first (filled black, Apple's logo at the leading edge like the others), then Google, GitHub and email; email pushes the email and code pages. */
export default function SignIn() {
  const c = useColors();
  const dark = useIsDark();
  const session = authClient.useSession();
  const methods = useSignInMethods();
  const [activeSocial, setActiveSocial] = useState<Social | null>(null);
  const social = useAction(
    (provider: Social) => {
      setActiveSocial(provider);
      return provider === "google" ? signInWithGoogle() : provider === "github" ? signInWithGithub() : signInWithApple();
    },
    { onError: () => setActiveSocial(null), onSuccess: () => setActiveSocial(null) },
  );

  useSplashDone();

  const finishing = activeSocial !== null && (social.isPending || session.isPending);
  const pending = finishing ? activeSocial : null;

  return (
    <View style={[styles.root, { backgroundColor: c.island }]}>
      <ChatGradient />
      <SafeAreaView style={styles.screen} edges={["top", "bottom"]}>
        <View style={styles.hero}>
          <View style={styles.markWrap}>
            <Image source={dark ? mark.dark : mark.light} style={styles.mark} contentFit="cover" accessible={false} />
          </View>
          <Text accessibilityRole="header" maxFontSizeMultiplier={1.4} style={[styles.title, { color: c.text }]}>
            Sign in to Dorks
          </Text>
        </View>
        <View style={styles.footer}>
          {social.error ? (
            <Text maxFontSizeMultiplier={1.4} style={[styles.error, { color: c.danger }]}>
              {social.error.message}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <AppleButton pending={pending === "apple"} disabled={finishing || methods?.apple === false} onPress={() => social.run("apple")} />
            <Button
              intent="outline"
              size="lg"
              icon={({ size }) => <Image source={google} style={{ width: size, height: size }} accessible={false} />}
              label="Continue with Google"
              isPending={pending === "google"}
              disabled={finishing || methods?.google === false}
              onPress={() => social.run("google")}
            />
            <Button
              intent="outline"
              size="lg"
              icon={({ size, color }) => <GithubLogo size={size} color={color} />}
              label="Continue with GitHub"
              isPending={pending === "github"}
              disabled={finishing || methods?.github !== true}
              onPress={() => social.run("github")}
            />
            <Button
              intent="outline"
              size="lg"
              icon={({ size, color }) => <Icon icon={Mail} size={size} color={color} />}
              label="Continue with email"
              disabled={finishing || methods?.email === false}
              onPress={() => router.push("/sign-in-email")}
            />
          </View>
          <Text maxFontSizeMultiplier={1.4} style={[styles.legal, { color: c.subtle }]}>
            {"By continuing, you agree to our\nTerms of Service and Privacy Policy."}
          </Text>
        </View>
      </SafeAreaView>
    </View>
  );
}

/** Apple's own Sign in with Apple button on iOS (its look, label and sizes are Apple's: black, white in dark); ours elsewhere. */
function AppleButton({ pending, disabled, onPress }: { pending: boolean; disabled: boolean; onPress: () => void }) {
  const dark = useIsDark();
  if (Platform.OS !== "ios")
    return (
      <Button intent="apple" size="lg" icon={({ size, color }) => <AppleLogo size={size} color={color} />} label="Continue with Apple" isPending={pending} disabled={disabled} onPress={onPress} />
    );
  return (
    <View pointerEvents={disabled ? "none" : "auto"} style={disabled && styles.dimmed}>
      <AppleAuthentication.AppleAuthenticationButton
        buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
        buttonStyle={dark ? AppleAuthentication.AppleAuthenticationButtonStyle.WHITE : AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
        cornerRadius={24}
        style={styles.apple}
        onPress={onPress}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  apple: { height: 48, alignSelf: "stretch" },
  dimmed: { opacity: 0.5 },
  screen: { flex: 1, paddingHorizontal: 24, paddingBottom: 16 },
  // The mark and title sit on the screen's optical centre, a little above the middle.
  hero: { flex: 1, alignItems: "center", justifyContent: "center", gap: 20, paddingBottom: 32 },
  markWrap: { width: 60, height: 60, borderRadius: 15, borderCurve: "continuous", overflow: "hidden" },
  mark: { width: "100%", height: "100%" },
  title: { fontFamily: fonts.medium, fontSize: 24, lineHeight: 30, letterSpacing: -0.4, textAlign: "center" },
  error: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
  footer: { gap: 18 },
  actions: { gap: 10 },
  legal: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 17, textAlign: "center" },
});
