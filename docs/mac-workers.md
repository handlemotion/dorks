# Mac workers and iOS simulators

A worker runs on **Linux** (its own Boat sandbox, the default), on a **Mac**, or **locally** ([local workers](local-dorks.md)). A Mac
worker is a macOS VM with Xcode and its simulators, for iOS and macOS work. A Linux worker that only needs to try an iOS build can lease a
hosted **iOS simulator** instead. Both are billed by the minute by their provider, on the workspace's own account (bring your own, as with
Boat). Dorks caps what each member can run and shows what it cost.

| | Mac worker | Simulator for a Linux worker |
| --- | --- | --- |
| Provider | [Namespace](https://namespace.so) macOS VM, 6 vCPU / 14 GB, `image.with=xcode-26` | [Run Cloud](https://run.cloud) iOS simulator |
| Key | Settings › Connections › Mac Workers: a token from `nsc token create` with the instance grant in [Namespace token](#namespace-token), and a region (us, eu) | Settings › Connections › iOS Simulators: an API key from the run.cloud dashboard |
| Org secret | `NAMESPACE_TOKEN`, `NAMESPACE_REGION` | `RUNCLOUD_API_KEY` |
| List price | $0.06 a minute prepaid ($0.09 overage), 1-minute minimum | $0.02 an active minute; $15 a month free once a card is on file |
| Default caps per member | 2 at once, 1,200 minutes a month, 3 hours each | 2 at once, 1,200 minutes a month, 1 hour each |

The keys are org secrets the runtime reads (`RUNTIME_SECRETS`); they never reach an agent's environment (`NOT_AGENT_ENV`). Saving one
checks it with one cheap read (`GET /run-cloud/account`) first.

## Namespace token

`nsc token create` needs `--name` and at least one `--grant` ([reference](https://namespace.so/docs/reference/cli/token-create.md)); without them it fails. A token that
runs Mac workers needs every instance action the code calls ([permissions](https://namespace.so/docs/security/permissions.md)):

| Action | What Dorks does with it |
| --- | --- |
| `create`, `get`, `list`, `destroy` | makes the VM, waits for it to boot, adopts one a retried job made, destroys it when the worker sleeps |
| `exec` | runs the setup on the VM through Namespace's command service (`RunCommandSync`): without it the VM is created and billed, and its setup is refused |
| `dial_host` | the Computer tab's VNC link |
| `refresh`, `ssh`, `wait` | extending a deadline, and room for later use |

```sh
nsc token create --name dorks-mac-workers --expires_in 365d --output token --grant '{"resource_type":"instance","resource_id":"*","actions":["create","get","list","destroy","refresh","exec","dial_host","ssh","wait"]}'
```

Settings › Connections › Mac Workers shows this command (`nscTokenCreateCommand` in `@dorks/shared`, the one Connect runs).

- **The grant in Namespace's own docs is not enough.** Its example for a CLI token grants `create`, `get`, `list` and `destroy`. The first
  Mac worker in production ran on such a token: Namespace made the VM, then answered `access denied` to the setup command.
- **`--output token` prints JSON**, `{"bearer_token": "nsrt_..."}`, as `--token_file` writes it, not the bare token. Paste either:
  Settings saves the token inside (`parseNamespaceToken`), and refuses text that holds none.
- **A token lasts 24 hours unless `--expires_in` says otherwise** (365 days at most), so make a new one before it ends.
- **Saving checks it with one list call**, which proves the token and the region but not `exec`. A token without `exec` is found when a
  worker starts, and the worker says so.

From a connected Mac, a dork or Settings › Connections › Mac Workers can do all of it: [Connect flows](connect.md).

## Mac workers

- **Starting.** `POST /api/dorks` (and `dork_create` with `target: "mac"`) takes `location: "mac"`. With no Namespace token the start is
  refused before anything is made; past the member's caps it answers 429. A nerd and a pi dork cannot run on a Mac.
- **The box.** `jobs.ts` gives a Mac worker the `namespace` provider (`macRuntime.ts` around core `namespace.ts`). Create adopts a VM
  already labelled for this worker (a retried job), else calls `CreateInstance` with a deadline of now plus the cap's longest run. Once
  the VM is running it runs `MAC_BOOTSTRAP` through Namespace's command service: Node, the Claude Code and Codex CLIs, and the bridge
  bundle, fetched from `/v1/bridge-bundle/:sha` with a signed, expiring URL and checked against its SHA-256. The bridge then connects like
  a Linux box's, with `DORKS_RUNTIME=mac`.
- **Booting state.** Each step is recorded on the session (`box_stage`: requesting, booting, installing, starting) and shown on the
  worker's status line ("Booting macOS…") until the agent is up.
- **The setup's environment.** Namespace's command service starts a macOS command with `PATH=/opt/nsc/bin` alone, so the setup is given
  the system's PATH (`MAC_SETUP_PATH`) and sets it again itself. A VM that just turned `RUNNING` may not answer its command service
  yet: a call that fails fast with a transport error or a 5xx is tried again for a minute.
- **Messages while it boots.** The first message waits in the worker's command stream from the start, and a message sent while the VM
  boots, or after a failed start, is kept in the outbox. The bridge takes them all when it connects. Nothing is dropped.
- **Sleeping is destroying.** Namespace VMs cannot be paused, so a Mac worker's sleep destroys its VM and a wake makes a new one (the
  lifecycle's `replace_box`). Its work is what it pushed. The minute cron also destroys a VM whose worker is gone or asleep, and Namespace
  ends one at its deadline whatever happens to Dorks.
- **Computer tab.** `desktopUrl` mints a ticket to `/v1/vnc/:ticket`: a noVNC page whose WebSocket the Worker proxies to the VM's VNC
  port (`GetVNCConfig`). The ticket lasts 10 minutes and works only while that VM is the worker's current box.
- **Previews.** A Mac has no preview ports yet.

## When a Mac does not start

A Mac that cannot start ends in an error that says why and what to do, on the worker's status line and in `GET /api/dorks` (`state:
"error"`, `error`). It is the same for a worker a dork starts with `dork_create` and one a member starts from New session: both call the
engine with `location: "mac"` and run the same job.

| What happened | What the worker says | Tried again by the job |
| --- | --- | --- |
| No Namespace token | refused before anything is made | no |
| The token expired, was revoked or is malformed | Namespace did not accept the token; connect a new one | no |
| The token lacks an action (`exec` for the setup) | which call was refused and which action is missing | no |
| The account has no room (`resource_exhausted`) | let another Mac sleep or raise the limits | no |
| An unknown region | set the region to us or eu | no |
| The plan has no macOS (`failed_precondition` on create) | check the plan | no |
| The VM never reached `RUNNING` (8 minutes) | the Mac did not finish booting in time | no |
| The setup exited non-zero | the end of what it printed | yes, by the Queue (4 attempts) |
| Namespace unreachable, a 5xx | could not reach Namespace | yes, by the Queue (4 attempts) |
| The bridge never connected (the 10-minute watchdog) | the step it stopped on | no |

- **Where the words come from.** Core's `describeNamespaceFailure` reads the Connect error and the call that failed (`NamespaceError.method`);
  `macStartError` in `macRuntime.ts` makes it a refusal (`MacRefused`, said at once) or a failure the Queue retries first (`MacStartFailed`).
- **Why it reads as an error.** The lifecycle pauses a failed worker's box and then calls it sleeping. `startFailure.ts` shows the worker
  in `error` with `last_error` while its last operation failed and no bridge has connected from the box it was for. A message, or Wake
  up, tries again on a new Mac. The VM of a failed start is destroyed and its usage row closed.
- **The dork is told.** A worker's coordinator gets one note per failed attempt (`reportStartFailure` in `crew.ts`) with the reason, and
  `dork_list` shows the worker as `error` and settled, so the dork stops waiting on a first turn that cannot start.
- **A wrong path is not a missing Mac.** Namespace answers an unknown method with a plain-text 404. Only Connect's JSON `not_found` means
  the instance is gone and the lifecycle should replace it.

What has not run against real Namespace is in [Verification](#verification).

## Simulators on Linux workers

A Linux worker's MCP server lists `simulator_build`, `simulator_lease`, `simulator_install`, `simulator_screenshot`, `simulator_use`, `simulator_logs` and
`simulator_release` (`infra/bridge/src/simulator.ts`). Mac and local workers do not get them.

- **Why the Worker does every call.** Run Cloud has no credential scoped to one session: the session link only opens its viewer, its REST
  API and SDKs take the account's API key, and its hosted MCP server (`https://mcp.run.cloud/mcp`) signs in with OAuth and takes no key.
  So the key never leaves the Worker, and the bridge asks the Worker's `simulator` op for each build, look, tap and install. (An MCP connection
  would also act as one person's OAuth login, not the team's key, so it does not fit a shared, bring-your-own account.)
- **Build.** `simulator_build` packs the repository's source tree (respecting `.gitignore` and skipping `node_modules` and Xcode caches),
  uploads it straight to Run Cloud's signed source-upload URL, and starts an unsigned `iphonesimulator` Xcode build (`arm64`) for free on Run
  Cloud. Expo and React Native projects (including monorepos like `apps/mobile`) are detected automatically, and subsequent runs reuse the
  latest compatible Run Cloud build's native shell (`reuse.basisBuildId`) for fast JavaScript-only rebundles, falling back to a full compile
  when native code changes. It returns `buildId`, `assetId` and `zone` as soon as the staged artifact is installable.
- **Lease.** The `simulator` op (dorks-cloud `simulators.ts`, over core `runcloud.ts`) creates one Run Cloud iOS session for the worker
  with a 10-minute idle timeout and the cap's hard timeout, and a viewer link that cannot end the session (`tokenCanEndSession: false`).
  Passing `assetId` (and optionally `zone`) from `simulator_build` places the simulator near the build artifact and installs the app on boot.
  Asking again returns the same lease. The box gets the session id and the viewer link, never the key. Run Cloud's MCP server runs 3
  simulators per connection; the REST API used here has no such limit, and an account with no card allows 10 running at once.
- **Install.** `simulator_install` accepts either an existing Run Cloud `assetId` (from `simulator_build`, skipping upload) or a local `.app`
  directory / `.zip` / `.tar.gz` / `.ipa` (which it hashes, uploads straight to a signed Run Cloud URL, finalizes, and installs).
- **Drive.** `simulator_screenshot` returns the PNG and the accessibility tree; `simulator_use` runs up to 20 actions (tap, swipe, scroll,
  typeText, pressKey, pressButton, rotate, reload, openUrl, wait) with coordinates as 0 to 1 fractions of the screen; `simulator_logs`
  reads the device log. Each call is one Worker request, so a batch is the cheap way to act.
- **Release.** `simulator_release`, the worker going to sleep or being deleted, Run Cloud's own timeouts, or at the latest the minute cron's
  sweep (a lease whose worker is gone or asleep) end the lease and its minutes.

## Usage and caps

Each Mac VM and each lease is a row in `runtime_usage` (who, which session, which resource, the list price, when it started, ended and
must end). `GET /api/usage` adds the reader's `runtimes`: minutes and list-price dollars this month per kind, against their caps, and
what runs now. The composer's usage menu and Settings › Connections show them. The provider's bill is the truth; the dollars are a
guide.

Caps are per member, counted across workspaces, and apply to both billing kinds. Override them on the Worker with `MAC_CAPS` and
`SIMULATOR_CAPS` as `concurrent,monthlyMinutes,maxMinutes` (`0` monthly minutes: no monthly limit).

## Dorks-hosted (not sold yet)

The code also runs Macs and simulators on Dorks' own accounts, metered the same way, for a future plan. Neither flag is on.

- `HOSTED_MAC` (`1`, `*` or a comma list of org ids) with the secret `NAMESPACE_HOSTED_TOKEN` (and `NAMESPACE_HOSTED_REGION`).
- `HOSTED_SIMULATORS` with the secret `RUNCLOUD_HOSTED_API_KEY`.

A workspace's own key always wins over Dorks'. Usage rows record `billing` (`byo` or `dorks-hosted`), so a plan can bill hosted minutes
from them.

## Why Run Cloud, not Limrun

Limrun came first (#954). Run Cloud replaces it: $0.02 an active minute against Limrun's $0.08 and a $20 plan, with $15 a month free once a
card is on file. Limrun's per-instance MCP token let the box drive the simulator itself; Run Cloud's model is the account key behind the
Worker, so the box goes through the `simulator` op instead. A workspace that saved a Limrun key reconnects under Settings › Connections ›
iOS Simulators with a Run Cloud key; the old secret is no longer read. The provider sits behind `simulators.ts` and `runcloud.ts`, so
another one is a new client and a new `simulatorOp` body. Limrun is not kept selectable: its direct-to-instance design is a different
shape, not a switch.

## Verification

Checked against Namespace's published API (the `namespace.cloud.compute.v1beta` proto on buf.build, its docs and its TypeScript SDK) and
by unauthenticated probes of `us` and `eu`: the hosts, the method names, the request and response fields, the status names, the error
body (`{code, message}`) and what a malformed token answers. `packages/core/test/namespace.test.ts` and
`apps/cloud/test/runtime/mac-start.test.ts` hold those as contract tests against a fake.

Seen in production (2026-12-12, one token without `exec`): `CreateInstance`, `DescribeInstance` until `RUNNING` with a command endpoint
(about 50 seconds), `DestroyInstance`, and the `access denied` of `RunCommandSync`.

Not yet run against a real Mac: the setup script itself (Node, the agent CLIs, `launchctl submit` from the command service's user, the
bridge connecting out), the Computer tab's VNC link (Namespace's docs describe the endpoint as an ingress that takes the token in an
`x-nsc-ingress-auth` header, which `vnc.ts`'s plain TCP connection does not send), and the errors of a quota, a plan without macOS and an
unknown region, whose codes are read from the proto and not observed.
