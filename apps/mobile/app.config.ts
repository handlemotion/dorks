import { homedir } from "node:os";
import { join } from "node:path";
import type { ConfigContext, ExpoConfig } from "expo/config";
import { version } from "./package.json";

// The EAS project (Expo account handleui): EAS Build, Submit and Update. EAS_PROJECT_ID overrides it for a fork.
const EAS_PROJECT_ID = "cd31db4c-476f-4e2f-ba1e-27368794b2fe";

export default ({ config }: ConfigContext): ExpoConfig => {
  const projectId = process.env.EAS_PROJECT_ID || EAS_PROJECT_ID;
  return {
    ...config,
    name: "Dorks",
    slug: "dorks",
    owner: "handleui",
    scheme: "dorks",
    version,
    orientation: "portrait",
    icon: "./assets/icon.png",
    userInterfaceStyle: "automatic",
    platforms: ["ios"],
    ios: {
      bundleIdentifier: "build.dorks.ios",
      icon: { light: "./assets/icon.png", dark: "./assets/icon-dark.png", tinted: "./assets/icon-tinted.png" },
      supportsTablet: false,
      usesAppleSignIn: true,
      config: { usesNonExemptEncryption: false },
      // The composer's camera (modules/photo-picker) and live dictation mic (modules/audio-capture).
      infoPlist: {
        NSCameraUsageDescription: "Dorks attaches the photos you take to your messages.",
        NSMicrophoneUsageDescription: "Dorks uses your microphone for live voice dictation.",
      },
    },
    plugins: [
      "expo-router",
      "expo-secure-store",
      "expo-apple-authentication",
      "expo-image",
      "expo-web-browser",
      [
        "expo-splash-screen",
        { image: "./assets/splash.png", imageWidth: 112, resizeMode: "contain", backgroundColor: "#1bc859", dark: { image: "./assets/splash-dark.png", backgroundColor: "#1bc859" } },
      ],
      "expo-updates",
      // Push notifications from your dorks (docs/mobile.md, "Notifications"): the APNs entitlement, "development" here; Xcode writes
      // "production" into the App Store archive.
      "expo-notifications",
      // Home Screen widgets and Live Activities (docs/mobile.md, "Widgets and Live Activities").
      [
        "expo-widgets",
        {
          bundleIdentifier: "build.dorks.ios.widgets",
          groupIdentifier: "group.build.dorks.ios",
          widgets: [
            {
              name: "SessionsWidget",
              displayName: "Sessions",
              description: "See your most recent Dorks sessions at a glance.",
              ios: {
                supportedFamilies: ["systemSmall", "systemMedium", "systemLarge"],
                initialLayout: "src/widgets/sessionsWidget.tsx",
              },
            },
          ],
        },
      ],
    ],
    runtimeVersion: { policy: "fingerprint" },
    // Only the local simulator runner uses this cache. Its absolute path would make the release fingerprint vary between machines.
    ...(process.env.DORKS_IOS_SIMULATOR_CACHE === "1"
      ? { buildCacheProvider: { plugin: "expo/local-build-cache-provider", options: { cacheDir: join(homedir(), "Library/Caches/dorks/expo-build-cache") } } }
      : {}),
    ...(projectId ? { updates: { url: `https://u.expo.dev/${projectId}` } } : {}),
    extra: { ...config.extra, ...(projectId ? { eas: { projectId } } : {}) },
  };
};
