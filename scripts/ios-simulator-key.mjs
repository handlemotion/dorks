// Names the native side of the iPhone app: two commits with the same key need the same compiled app and differ at most in JavaScript,
// so scripts/ios-simulator-app.sh reuses one macOS build for both. Expo's fingerprint without the app's version and npm scripts (a
// release bump compiles nothing new), plus pnpm's patches, which the fingerprint does not read, and the workflow that compiles it.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../apps/mobile/", import.meta.url));
const patches = new URL("../patches/", import.meta.url);
const { createFingerprintAsync, SourceSkips } = createRequire(import.meta.resolve("expo-updates/package.json"))("@expo/fingerprint");

const { hash } = await createFingerprintAsync(app, { platforms: ["ios"], silent: true, sourceSkips: SourceSkips.ExpoConfigVersions | SourceSkips.PackageJsonScriptsAll });
const key = createHash("sha256").update(hash);
for (const name of readdirSync(patches).toSorted()) key.update(name).update(readFileSync(new URL(name, patches)));
key.update(readFileSync(new URL("../apps/mobile/src/widgets/sessionsWidget.tsx", import.meta.url)));
key.update(readFileSync(new URL("../.github/workflows/ios-native.yml", import.meta.url)));
console.log(key.digest("hex").slice(0, 20));
