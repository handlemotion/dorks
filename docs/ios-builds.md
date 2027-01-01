# iPhone builds, TestFlight and updates

The iPhone app (`apps/mobile`) is built, signed and uploaded to TestFlight on **our own GitHub Actions macOS runner**. Nothing uses
EAS's cloud build servers or their credits. JavaScript-only changes ship over the air with EAS Update, which the Expo Free plan
covers with plenty of headroom (see [Over-the-air updates](#over-the-air-updates)).

## The pipeline

[`.github/workflows/ios.yml`](../.github/workflows/ios.yml) ("iPhone: ship") runs on every push to `main` that touches the app or a
workspace package it bundles, and by hand (Actions → **iPhone: ship** → Run workflow).

1. **Plan** (`ubuntu-24.04`, [`plan-release.sh`](../apps/mobile/scripts/plan-release.sh)): computes the production runtime
   fingerprint (`eas fingerprint:generate`, which hashes the native side: native dependencies, local modules in
   `apps/mobile/modules`, config plugins, `app.config.ts`) and the app version. A tag `ios-runtime-<version>-<fingerprint>` means
   Apple already has a binary for that runtime.
2. **Tag found → OTA update** (`ubuntu-24.04`): `eas update --channel production`. Every binary with that runtime picks it up on
   its next launch.
3. **No tag (native code or version changed), or "Force a fresh TestFlight build" ticked → TestFlight** (`macos-26`):
   - `eas build --local --profile production` builds the archive **on the runner** (prebuild, CocoaPods, `xcodebuild archive`,
     export). `--local` uses no EAS build credits. Signing uses our own distribution certificate and App Store provisioning profile
     (`credentialsSource: "local"` in [`eas.json`](../apps/mobile/eas.json)), written to a temporary `credentials.json` from secrets.
   - `xcrun altool --upload-app` uploads the `.ipa` to App Store Connect with an App Store Connect API key, so there is no Apple ID
     password or 2FA.
   - The run tags the commit `ios-runtime-<version>-<fingerprint>`, so later JS-only pushes go out as updates.

A pull request that changes the native side also runs [`.github/workflows/ios-native.yml`](../.github/workflows/ios-native.yml)
("iPhone: native compile"): `expo prebuild` and an ad-hoc signed Release `xcodebuild` for the simulator, plus a check that every local module in
`apps/mobile/modules` is linked. Native code that does not compile is caught before it merges, not in the TestFlight build
after it. It runs when a PR changes `apps/mobile/modules/**`, `app.config.ts`, the app's `package.json` or `patches/**`.

The app is kept for 30 days as the `ios-simulator-app-<key>` artifact. The key ([`ios-simulator-key.mjs`](../scripts/ios-simulator-key.mjs))
names the native side: Expo's fingerprint without the app's version and npm scripts, pnpm's patches, and the workflow itself. A Linux
job works it out first, and the macOS job is skipped when that key already has a build. `pnpm ios:simulator-app` takes the build with
its checkout's key and puts the checkout's JavaScript in, on Linux, in about a minute; it starts a macOS run only for a key with no build
([mobile README](../apps/mobile/README.md#try-it-from-a-linux-worker)).

## Secrets

GitHub repository secrets, synced from Doppler `dorks/ci` (the source of truth; never paste them anywhere else):

| Secret | Used for |
|---|---|
| `EXPO_TOKEN` | The Expo account `handleui` (Free plan): runtime fingerprint, the local build's project lookup, `eas update`. No paid features. |
| `IOS_DISTRIBUTION_P12_BASE64`, `IOS_DISTRIBUTION_P12_PASSWORD` | The Apple Distribution certificate and its password, for signing. |
| `IOS_PROVISIONING_PROFILE_BASE64` | The App Store provisioning profile for `build.dorks.ios` (with Push Notifications and App Group `group.build.dorks.ios`), matching that certificate. |
| `IOS_WIDGETS_PROVISIONING_PROFILE_BASE64` | The App Store provisioning profile for `build.dorks.ios.widgets` (`DorksWidgetsExtension`, with App Group `group.build.dorks.ios`), matching that certificate. |
| `ASC_API_KEY_P8`, `ASC_KEY_ID`, `ASC_ISSUER_ID` | The App Store Connect API key that uploads to TestFlight. |

The profile in Doppler is "Dorks iOS CI push" (made 11 December 2026 for the same certificate): it carries the Push Notifications
capability (`aps-environment`), which `expo-notifications` adds to the app. A profile without it fails to sign the app. Push itself
also needs an APNs key (Apple Developer › Keys, Apple Push Notifications service) uploaded to the Expo project with
`eas credentials -p ios` (Push Notifications); Expo's push service sends with it ([mobile](mobile.md), "Notifications").

All seven are in Doppler `dorks/ci` and in use: the TestFlight uploads tagged `ios-runtime-0.2.0-…` through `ios-runtime-0.4.0-…` ran
with them. Nothing is missing. When the distribution certificate rotates (yearly), replace the p12 and the profile together in
Doppler. When the profile expires, make a new one in the Apple Developer portal for the same certificate.

## Over-the-air updates

EAS Update on the Expo **Free** plan covers us. Its limits are 1,000 monthly active updaters, 100 GiB of bandwidth and 20 GiB of
storage, with no overage billing (it is capped, not charged). Usage on 11 December 2026, day 11 of the cycle
(`eas account:usage handleui`): **1 of 1,000** updaters and **146 MiB of 100 GiB**. An update is about 20 MB as exported
(`expo export --platform ios`: 12 MB of JavaScript, 9 MB of assets), and a phone downloads only the assets it does not already have.
That is room for roughly 5,000 full downloads a month.

**When to act:** at about 800 monthly updaters, or 80 GiB in a cycle. Check with
`doppler run -p dorks -c ci -- npx eas-cli account:usage handleui --json`.

### Fallback: serve updates from our Cloudflare Worker (proposal, not built)

`expo-updates` speaks the open [Expo Updates protocol](https://docs.expo.dev/technical-specs/expo-updates-1/), so any server that
implements it can replace EAS Update:

- **Storage:** an R2 bucket holds each update's `expo export` output (the bundle and assets, content-addressed), and a D1 row per update
  holds its runtime version, channel, platform, created time and manifest.
- **Manifest route:** `GET /v1/ios/updates` on the Worker reads the `expo-runtime-version`, `expo-channel-name` and `expo-platform`
  headers and answers with the newest matching manifest (multipart, as the protocol requires). It answers "no update" when nothing is newer.
  Asset URLs point at R2 through the Worker or a public bucket domain.
- **Code signing:** an RSA key pair. The certificate goes in `app.config.ts` (`updates.codeSigningCertificate`) and the private key
  in Doppler, so the app only runs bundles we signed.
- **Publish:** the `update` job runs `expo export`, uploads to R2 with `wrangler`, and inserts the D1 row. Rollback is a newer row
  pointing at an older update.
- **Switch-over:** point `updates.url` at the Worker. That changes the fingerprint, so one TestFlight build moves phones over. Older
  binaries keep reading EAS until they update.

R2 has no egress fees, so serving updates costs next to nothing. The work is about a day or two, plus tests for the manifest route.

## EAS cloud builds

Only the hand-run scripts use EAS's cloud build servers: `build:dev` and `build:preview`. The Free plan gives 15 iOS cloud builds a
month, and they were all used by 11 December 2026. CI never uses them. From Linux, use `pnpm ios:simulator-app` for an app to run on a Dorks simulator. On a Mac, use `pnpm ios` or `eas build --local`.

## Trying Run Cloud for the TestFlight build (not switched)

[Run Cloud](https://run.cloud) offers free Xcode builds (`runcloud xcode build`) that can archive, sign with a distribution certificate and
profile, and return a signed `.ipa`. The idea: the build leaves GitHub's macOS runner, `ios.yml` keeps its Linux jobs, and the existing
`xcrun altool --upload-app` step moves to Linux too (altool needs macOS, so that step would become Apple's Transporter or the App Store
Connect build upload API from a Linux runner). Run Cloud never takes an App Store Connect key: its docs say upload happens in your own
pipeline.

**Status: not run, so `ios.yml` is unchanged.** The prototype needs a Run Cloud API key, and none exists yet in Doppler `dorks/ci`
or the team vault. Signing up is the owner's step. What the docs promise, and what only a real run can answer:

| | Now (GitHub `macos-26`) | Run Cloud |
|---|---|---|
| Build time | about 37 minutes (install, `eas build --local`, upload) | unknown: not measured. The docs give no numbers. |
| Cost | GitHub's macOS minutes, about 37 a build (estimate: $2 to $3 at list price; check the account's billing) | Free ("Xcode builds: free"); the signed IPA is a retained asset |
| Signing | Our p12 and App Store profile, written to `credentials.json` for `eas build --local` | `--certificate-p12`, `--certificate-password`, `--provisioning-profile` (manual signing, device build picked automatically) |
| Expo and monorepo | `eas build --local` reads `eas.json`, prebuilds, runs CocoaPods | Detects Expo and React Native from `package.json`; `--expo-app-dir apps/mobile`; npm, pnpm and Yarn are recognized |
| Upload | `altool` with the App Store Connect key | Ours, from Linux (Transporter or the build upload API) |

Things to check on the first real run, because the docs do not settle them:

1. Does it install a **pnpm workspace** (`pnpm-workspace.yaml`, `patches/`, `workspace:` packages, the local modules in
   `apps/mobile/modules`) from a source snapshot? The limit is 500 MiB compressed and 4 GiB expanded; send only what the app needs with
   `--ignore` (the web, cloud and site apps) and `--include`.
2. Does `app.config.ts` run without `EXPO_TOKEN` (the local build used it for the project lookup)? `--additional-file` can place files;
   build settings accept only `APP_CONFIG_` keys.
3. Does the Release scheme pick up the push entitlement (`aps-environment`) from the profile, and do the production `eas.json` profile's
   settings (build number, `credentialsSource: "local"`) carry over? The docs say to set the build number in the project first
   (`ios.buildNumber`), since Run Cloud does not use `eas.json`.
4. How long it takes, queue time included, and whether `--idempotency-key "xcode-$GITHUB_SHA-$GITHUB_RUN_ATTEMPT"` makes a re-run safe.
5. The fingerprint tag step and the plan job stay as they are; they run on Linux already.

**To run it, the owner creates:** a Run Cloud account at <https://run.cloud/login>, an organization, a card on file (it lifts the $5
unpaid-usage cap and starts the $15 a month free grant), and a named **API key** from the dashboard. Save it in Doppler `dorks/ci` as
`RUNCLOUD_API_KEY` (and sync it to the GitHub secret). The same key, pasted under Settings › Connections › iOS Simulators, powers the
Linux workers' simulators ([mac-workers](mac-workers.md)). With the key, the trial is a `workflow_dispatch` job that runs
`runcloud xcode build . --expo-app-dir apps/mobile --certificate-p12 … --provisioning-profile … --output app.ipa --idempotency-key …`
and prints the elapsed time next to a run of the current job; switch `ios.yml` only if the IPA uploads to TestFlight and passes
processing.
