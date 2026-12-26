# Dorks for iPhone

An Expo app (SDK 58, Expo Router) for Dorks Cloud workspaces. Sign in, then switch organizations from the top of the home page. It uses
`@dorks/client` with `expo/fetch` for cloud REST and s2 streams.
Active workers use the desktop conversation in a bundled WebView. The native host opens authenticated requests and streams their responses to the thread. See [the mobile contract](../../docs/mobile.md).

```
src/app/_layout.tsx            sign-in gate, theme, EAS Update on launch, holds the launch screen (src/lib/splash.ts)
src/app/sign-in.tsx            Wok's sign-in, ported: Google, Apple (native) or email (src/lib/signIn.ts)
src/app/sign-in-email.tsx      email page, pushed; sends the code
src/app/sign-in-code.tsx       6-digit code page (six boxes, autofill, Resend after 30 s)
src/app/(app)/_layout.tsx      workspace discovery, the selected workspace’s client, native navigation
src/app/(app)/index.tsx        the inbox: dorks only, the primary pinned; opens the primary's thread on launch
src/app/(app)/chat/[id].tsx    one thread, pushed over the inbox: floating glass Back, title pill and More, the floating composer
src/app/(app)/dork/[id].tsx    a dork's Details, a native sheet: its workers and Mark done
src/app/(app)/settings.tsx     workspace, invitations, sign out
```

## Run it

Build and run the simulator app on a Mac with Xcode. Type checking and the iOS bundle export also run on Linux.

```sh
pnpm install                                  # from the repository root
cd apps/mobile
pnpm ios                                      # the development build on a simulator, with Metro
pnpm ios --device "iPhone 17" --port 8082     # a given simulator (name or UDID) and Metro port
pnpm start                                    # later: Metro for that build
```

`pnpm ios` (`scripts/sim.mjs`) compiles only when the native side changed. `expo run:ios` files each simulator build in a local build
cache under the app's native fingerprint (`buildCacheProvider` in `app.config.ts`), in `~/Library/Caches/dorks/expo-build-cache`,
outside the checkout, so every worktree on the Mac shares it. With a build there for the current fingerprint, the script installs it,
starts Metro and opens the app on it, without prebuild, CocoaPods or Xcode: about 10 s from a fresh checkout instead of about 5 minutes. A
change to native dependencies, config plugins or `app.config.ts` changes the fingerprint, and the next run compiles once and fills the
cache again.

`pnpm prepare:thread` builds the bundled thread before Metro, exports and updates: `assets/generated/thread.html` holds what a chat's first paint needs, and `threadModules.js` the chunks it imports later, which the app hands it on demand. EAS Build runs it through the post-install hook.

`pnpm bench:thread` measures that thread in headless Chrome (4x CPU), with `scripts/bench-thread.mjs` playing the app around it against the mock server: opening a long chat, flicking up through it, a streamed answer and a switch to another chat, with the bridge traffic both ways. `--assets <dir>` measures another build, `--batch 0` sends the host's messages one script each, as before `threadBridge`.
While editing the shared thread on a Mac, run `pnpm watch:thread` alongside `pnpm ios`. The watcher rebuilds the bundled HTML when
web or shared source changes. Reload the Expo app to see the rebuilt thread.

Sign in with Apple needs a device and a build signed for `build.dorks.ios`; on the simulator use Continue with email (a local
dev relay prints the code in its log). Cloud workspaces appear after sign-in. A dev relay needs a Teams plan and configured s2 streams
to exercise live cloud workers.

Checks: `pnpm typecheck`, `pnpm export` (bundles without a device), `npx expo-doctor`.

### Try it from a Linux worker

From the repository root:

```sh
pnpm ios:simulator-app   # prints the path of Dorks-simulator.tar.gz
```

It takes an app already compiled for the same native side and puts this checkout's JavaScript in, in about a minute. Uncommitted edits
are included and nothing has to be pushed, so run it again after each edit. Then `simulator_lease`, `simulator_install` with the printed
path, and `simulator_screenshot` / `simulator_use`; `simulator_release` when done.

A change to the native side (`app.config.ts`, the icon or splash images, `modules/`, native dependencies) needs GitHub's macOS runner once
("iPhone: native compile"). The script then starts that run for the pushed commit, prints its URL and exits 75. Call `run_wait` with the
URL and end your turn: the worker sleeps until the run ends. Then run the script again. `--wait` blocks instead. This uses no EAS build
and no Expo Simulators.

## Builds, TestFlight and updates

The whole pipeline, its secrets and the EAS Update free-tier headroom are in [docs/ios-builds.md](../../docs/ios-builds.md).

On pushes to `main` that touch the app or its workspace dependencies, GitHub Actions checks the production runtime fingerprint.
If a production binary with the same app version and runtime has been uploaded to Apple, it publishes an EAS Update to the
`production` channel. Otherwise it builds the binary on a GitHub macOS runner (`eas build --local`), uploads it directly to App Store Connect using Xcode’s `altool`
and tags the release (`ios-runtime-<version>-<fingerprint>`). To retry on the current
`main`, open **Actions → iOS → Run workflow**. Select **Force a fresh TestFlight build** to request a new binary.

`dorks/ci` in Doppler supplies `EXPO_TOKEN`, `IOS_DISTRIBUTION_P12_BASE64`, `IOS_DISTRIBUTION_P12_PASSWORD`,
`IOS_PROVISIONING_PROFILE_BASE64`, `ASC_API_KEY_P8`, `ASC_KEY_ID` and `ASC_ISSUER_ID`. The App Store provisioning profile
must match `build.dorks.ios` and the distribution certificate. When the certificate rotates, replace the profile in Doppler
too. GitHub receives the secrets through the Doppler sync.

To run the same operations by hand:

```sh
npm i -g eas-cli && eas login
eas init                                      # once: prints the project id; set EAS_PROJECT_ID or extra.eas.projectId
pnpm build:dev                                # development client, internal distribution
pnpm build:preview                            # internal build on the preview channel
pnpm build:prod --output dorks.ipa            # local production build on macOS, with an auto-incremented build number
pnpm submit --path dorks.ipa                  # upload the local binary to TestFlight
pnpm update:preview --environment preview    # or update:prod --environment production
```

`runtimeVersion` is the fingerprint policy, so an update only reaches builds with the same native code; a native change needs a new
build. Expo reads the user-facing version from `apps/mobile/package.json`. Add a changeset for `@dorks/mobile` to queue a
version bump in **Release Dorks**. Merging the release PR triggers a new TestFlight binary for the bumped version.

## Environment

| Variable | Purpose |
|---|---|
| `EXPO_PUBLIC_CLOUD_URL` | The cloud Worker’s origin. Default `https://api.dorks.build`. |
| `EAS_PROJECT_ID` | The EAS project; turns on EAS Update (`updates.url`). |
