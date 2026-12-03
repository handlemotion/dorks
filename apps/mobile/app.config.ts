import { homedir } from "node:os";
import { join } from "node:path";
import type { ConfigContext, ExpoConfig } from "expo/config";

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
    version: "0.1.0",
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
      "expo-web-browser",
      [
        "expo-splash-screen",
        { image: "./assets/splash.png", imageWidth: 96, resizeMode: "contain", backgroundColor: "#ffffff", dark: { image: "./assets/splash-dark.png", backgroundColor: "#0a0a0a" } },
      ],
      ["expo-image-picker", { photosPermission: "Dorks attaches the photos you pick to your messages.", cameraPermission: false }],
      ["expo-speech-recognition", { microphonePermission: "Dorks uses the microphone to dictate text into your draft." }],
      "expo-updates",
    ],
    runtimeVersion: { policy: "fingerprint" },
    // `expo run:ios` keeps each simulator build under its native fingerprint and installs it instead of compiling when nothing native
    // changed. The cache lives outside the checkout, so every worktree of this repository on the Mac shares it.
    buildCacheProvider: { plugin: "expo/local-build-cache-provider", options: { cacheDir: join(homedir(), "Library/Caches/dorks/expo-build-cache") } },
    ...(projectId ? { updates: { url: `https://u.expo.dev/${projectId}` } } : {}),
    extra: { ...config.extra, ...(projectId ? { eas: { projectId } } : {}) },
  };
};
