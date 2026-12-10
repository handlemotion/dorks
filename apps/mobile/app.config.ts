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
    },
    plugins: [
      "expo-router",
      "expo-secure-store",
      "expo-apple-authentication",
      "expo-image",
      "expo-web-browser",
      [
        "expo-splash-screen",
        { image: "./assets/splash.png", imageWidth: 96, resizeMode: "contain", backgroundColor: "#ffffff", dark: { image: "./assets/splash-dark.png", backgroundColor: "#0a0a0a" } },
      ],
      ["expo-image-picker", { photosPermission: "Dorks attaches the photos you pick to your messages.", cameraPermission: false }],
      // Share Location (src/lib/location.ts): while the app is in use only, approximate by default, never in the background.
      [
        "expo-location",
        {
          locationWhenInUsePermission: "When you turn on Share Location, Dorks sends your approximate location with your messages so your dorks can answer questions about what is near you.",
          locationAlwaysAndWhenInUsePermission: false,
          locationAlwaysPermission: false,
          locationFullAccuracyPermission: false,
          motionUsagePermission: false,
          isIosReducedAccuracyByDefault: true,
          isIosBackgroundLocationEnabled: false,
        },
      ],
      "expo-updates",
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
