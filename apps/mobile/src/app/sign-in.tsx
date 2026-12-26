import * as AppleAuthentication from "expo-apple-authentication";
import { Image } from "expo-image";
import { router } from "expo-router";
import { Mail } from "@/components/icons";
import { useState, type ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { Button, Spinner } from "@/components/Button";
import { ChatGradient } from "@/components/ChatGradient";
import { DorkFace, type FaceTraits } from "@/components/DorkFace";
import { AppleLogo, GithubLogo, Icon } from "@/components/Icon";
import { authClient } from "@/lib/auth";
import { signInWithApple, signInWithGithub, signInWithGoogle, useAction, useSignInMethods } from "@/lib/signIn";
import { useSplashDone } from "@/lib/splash";
import { fonts, useColors, useIsDark } from "@/lib/theme";

type Social = "google" | "github" | "apple";

const google = require("../../assets/sign-in/google.png");

/** Four colourful dorks flanking the bare green Dorks face in a playful arch across the upper login canvas. */
const ARCH_FLANKS: { key: string; dx: number; top: number; size: number; rotate: string; traits: Partial<FaceTraits> }[] = [
  { key: "violet", dx: -138, top: 52, size: 48, rotate: "-14deg", traits: { palette: 0, glasses: "round", gap: "mid", eyes: "mid", mood: "happy" } },
  { key: "sunset", dx: -74, top: 20, size: 56, rotate: "-7deg", traits: { palette: 2, glasses: "none", gap: "close", eyes: "mid", mood: "delighted" } },
  { key: "lagoon", dx: 74, top: 20, size: 56, rotate: "7deg", traits: { palette: 3, glasses: "big", gap: "mid", eyes: "mid", mood: "happy" } },
  { key: "citrus", dx: 138, top: 52, size: 48, rotate: "14deg", traits: { palette: 5, glasses: "none", gap: "wide", eyes: "mid", mood: "delighted" } },
];

/** Sign-in: Apple first, then Google, GitHub and email styled to match Apple's centered inline-icon pill; email pushes the email and code pages. */
export default function SignIn() {
  const c = useColors();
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
          <LoginFacesArch />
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
            <SignInButton
              icon={({ size }) => <Image source={google} style={{ width: size, height: size }} accessible={false} />}
              label="Continue with Google"
              isPending={pending === "google"}
              disabled={finishing || methods?.google === false}
              onPress={() => social.run("google")}
            />
            <SignInButton
              icon={({ size, color }) => <GithubLogo size={size} color={color} />}
              label="Continue with GitHub"
              isPending={pending === "github"}
              disabled={finishing || methods?.github !== true}
              onPress={() => social.run("github")}
            />
            <SignInButton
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

/** Bare flat green Dorks face (no square tile background), matching the icon and splash proportions. */
function BrandDorkFace({ size }: { size: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100" accessible={false}>
      <Circle cx={50} cy={50} r={50} fill="#1bc859" />
      <Rect x={35} y={31.1} width={9.1} height={13.9} rx={4.55} fill="#0a0a0b" />
      <Rect x={55.9} y={31.1} width={9.1} height={13.9} rx={4.55} fill="#0a0a0b" />
      <Path d="M 22.3 48.7 C 27 78 73 78 77.7 48.7" fill="none" stroke="#0a0a0b" strokeWidth={7.1} strokeLinecap="round" />
    </Svg>
  );
}

/** Five Dork faces arching across the upper login canvas, crowned by the bare green Dorks face. */
function LoginFacesArch() {
  const center = 164;
  return (
    <View style={styles.arch} accessible={false}>
      {ARCH_FLANKS.map((f) => (
        <View
          key={f.key}
          style={[
            styles.archFace,
            {
              left: center + f.dx - f.size / 2,
              top: f.top,
              transform: [{ rotate: f.rotate }],
            },
          ]}
        >
          <DorkFace seed={`login-${f.key}`} traits={f.traits} size={f.size} label="" />
        </View>
      ))}
      <View style={[styles.archFace, { left: center - 35, top: 0 }]}>
        <BrandDorkFace size={70} />
      </View>
    </View>
  );
}

/** Auth pill matching Apple's native Continue button: full 48pt capsule, centered inline icon, SF medium type. */
function SignInButton({
  label,
  icon,
  isPending,
  disabled,
  onPress,
}: {
  label: string;
  icon: (glyph: { size: number; color: string }) => ReactNode;
  isPending?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const c = useColors();
  const dark = useIsDark();
  const bg = dark ? "#1c1c1e" : "#ffffff";
  const borderColor = dark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.08)";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!(disabled || isPending), busy: !!isPending }}
      disabled={disabled || isPending}
      onPress={onPress}
      style={({ pressed }) => [styles.authBtn, { backgroundColor: bg, borderColor }, (disabled || isPending) && styles.dimmed, pressed && styles.authPressed]}
    >
      {isPending ? <Spinner size={18} color={c.text} /> : icon({ size: 19, color: c.text })}
      <Text maxFontSizeMultiplier={1.4} numberOfLines={1} style={[styles.authLabel, { color: c.text }]}>
        {label}
      </Text>
    </Pressable>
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
  // The arch and title sit on the screen's optical centre, a little above the middle.
  hero: { flex: 1, alignItems: "center", justifyContent: "center", gap: 18, paddingBottom: 24 },
  arch: { width: 328, height: 108, position: "relative" },
  archFace: { position: "absolute" },
  title: { fontFamily: fonts.medium, fontSize: 26, lineHeight: 32, letterSpacing: -0.5, textAlign: "center" },
  error: { fontFamily: fonts.regular, fontSize: 13, lineHeight: 18, textAlign: "center" },
  footer: { gap: 18 },
  actions: { gap: 10 },
  authBtn: {
    height: 48,
    borderRadius: 24,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 20,
  },
  authPressed: { transform: [{ scale: 0.98 }], opacity: 0.9 },
  authLabel: { fontSize: 18, lineHeight: 22, fontWeight: "500", letterSpacing: -0.3 },
  legal: { fontFamily: fonts.regular, fontSize: 12, lineHeight: 17, textAlign: "center" },
});
