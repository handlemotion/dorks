// `pnpm ios`: the development build on a simulator, fast when nothing native changed.
// `expo run:ios` keeps each simulator build in the build cache under the app's native fingerprint (app.config.ts, buildCacheProvider),
// but it runs prebuild and `pod install` before it looks there. This script looks first: with a cached build for this fingerprint it
// installs that app, starts Metro and opens the app on it, with no ios/ folder, CocoaPods or Xcode. Otherwise it hands over to
// `expo run:ios`, which compiles once and fills the cache for every checkout on this Mac.
//
//   pnpm ios [--device <udid or name>] [--port <port>]
// Without --device: the first booted iPhone simulator, else the first available one, booted headless.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
process.env.DORKS_IOS_SIMULATOR_CACHE = "1";
// CocoaPods (Ruby) fails on a non-UTF-8 locale, which an app started from Finder passes on.
const env = { ...process.env, LANG: process.env.LANG || "en_US.UTF-8", LC_ALL: process.env.LC_ALL || process.env.LANG || "en_US.UTF-8" };

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const port = flag("--port") ?? "8081";

const simctl = (...a) => {
  const r = spawnSync("xcrun", ["simctl", ...a], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`simctl ${a.join(" ")}: ${r.stderr.trim()}`);
  return r.stdout;
};

function pickDevice(wanted) {
  const all = Object.values(JSON.parse(simctl("list", "devices", "available", "-j")).devices).flat();
  const device = wanted
    ? all.find((d) => d.udid === wanted || d.name === wanted)
    : (all.find((d) => d.state === "Booted" && d.name.startsWith("iPhone")) ?? all.find((d) => d.name.startsWith("iPhone")));
  if (!device) throw new Error(wanted ? `No simulator named ${wanted}.` : "No iPhone simulator is installed. Add one in Xcode.");
  if (device.state !== "Booted") spawnSync("xcrun", ["simctl", "bootstatus", device.udid, "-b"], { stdio: "inherit" });
  return device;
}

// Read app.config.ts the way the Expo CLI does: Node's own loader would refuse its JSON import (package.json, for the version).
const { getConfig } = createRequire(join(root, "package.json"))("expo/config");
const { exp: config } = getConfig(root, { skipSDKVersionRequirement: true });

async function cachedBuild() {
  const cacheDir = config.buildCacheProvider?.options?.cacheDir;
  if (!cacheDir || !existsSync(cacheDir)) return null;
  // The same hash `expo run:ios` files its builds under (@expo/cli build-cache-providers).
  const { createFingerprintAsync } = createRequire(join(root, "package.json"))("@expo/fingerprint");
  const { hash } = await createFingerprintAsync(root);
  const file = readdirSync(cacheDir).find((f) => f.startsWith(`ios-${hash}-`) && f.endsWith(".app"));
  return file ? join(cacheDir, file) : null;
}

/** The simulator's record of URL schemes it may open without asking (what @expo/cli's simctl.ts writes). */
function approveScheme(udid, scheme, appId) {
  const plist = join(homedir(), "Library/Developer/CoreSimulator/Devices", udid, "data/Library/Preferences/com.apple.launchservices.schemeapproval.plist");
  if (!existsSync(plist)) spawnSync("plutil", ["-create", "binary1", plist]);
  spawnSync("plutil", ["-replace", `com.apple.CoreSimulator.CoreSimulatorBridge-->${scheme}`, "-string", appId, plist]);
}

const run = (cmd, a) => spawn(cmd, a, { cwd: root, env, stdio: "inherit" });

const device = pickDevice(flag("--device"));
if (!existsSync(join(root, "assets/generated/thread.html")) || !existsSync(join(root, "assets/generated/threadModules.js")))
  spawnSync("pnpm", ["prepare:thread"], { cwd: root, env, stdio: "inherit" });
const app = await cachedBuild();

if (!app) {
  console.log("No cached build for this native fingerprint: building it once with expo run:ios.");
  run("npx", ["expo", "run:ios", "--device", device.udid, "--port", port]).on("exit", (code) => process.exit(code ?? 1));
} else {
  console.log(`Installing the cached build on ${device.name}: ${app}`);
  simctl("install", device.udid, app);
  // The dev menu opens over the app at every launch by default (expo-dev-menu's EXDevMenuShowsAtLaunch); keep the app in view.
  const prefs = join(simctl("get_app_container", device.udid, config.ios.bundleIdentifier, "data").trim(), "Library/Preferences", `${config.ios.bundleIdentifier}.plist`);
  if (!existsSync(prefs)) spawnSync("plutil", ["-create", "binary1", prefs]);
  spawnSync("plutil", ["-replace", "EXDevMenuShowsAtLaunch", "-bool", "NO", prefs]);
  const metro = run("npx", ["expo", "start", "--dev-client", "--port", port]);
  metro.on("exit", (code) => process.exit(code ?? 0));
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => metro.kill(sig));
  // Open the app on this Metro once it answers, the way `expo run:ios` does: its dev-client link, with the scheme pre-approved for
  // the simulator so iOS does not ask "Open in Dorks?".
  const url = `http://localhost:${port}`;
  for (let i = 0; i < 240; i++) {
    if (
      await fetch(`${url}/status`).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const scheme = `exp+${config.slug}`;
  approveScheme(device.udid, scheme, config.ios.bundleIdentifier);
  simctl("openurl", device.udid, `${scheme}://?__expo_url=${encodeURIComponent(url)}&__expo_disable_fab=1&__expo_disable_onboarding=1`);
}
