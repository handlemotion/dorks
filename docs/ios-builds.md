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
("iPhone: native compile"): `expo prebuild` and an unsigned `xcodebuild` for the simulator, plus a check that every local module in
`apps/mobile/modules` is linked. Native code that does not compile is caught before it merges, not in the TestFlight build
after it. It takes about 35 minutes. It runs when a PR changes `apps/mobile/modules/**`, `app.config.ts`, the app's
`package.json` or `patches/**`.

## Secrets

GitHub repository secrets, synced from Doppler `dorks/ci` (the source of truth; never paste them anywhere else):

| Secret | Used for |
|---|---|
| `EXPO_TOKEN` | The Expo account `handleui` (Free plan): runtime fingerprint, the local build's project lookup, `eas update`. No paid features. |
| `IOS_DISTRIBUTION_P12_BASE64`, `IOS_DISTRIBUTION_P12_PASSWORD` | The Apple Distribution certificate and its password, for signing. |
| `IOS_PROVISIONING_PROFILE_BASE64` | The App Store provisioning profile for `build.dorks.ios`, matching that certificate. |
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

Only the hand-run scripts use EAS's cloud build servers: `pnpm build:simulator` (for `pnpm ios:preview`), `build:dev` and
`build:preview`. The Free plan gives 15 iOS cloud builds a month, and they were all used by 11 December 2026. CI never uses them. From
Linux, use the "iPhone: native compile" check to see native code compile. On a Mac, use `pnpm ios` or `eas build --local`.
Expo Simulators (`pnpm ios:preview`) needs a paid plan and is not available to this account.
