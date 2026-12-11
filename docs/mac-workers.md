# Mac workers and iOS simulators

A worker runs on **Linux** (its own Boat sandbox, the default), on a **Mac**, or **locally** ([local workers](local-dorks.md)). A Mac
worker is a macOS VM with Xcode and its simulators, for iOS and macOS work. A Linux worker that only needs to try an iOS build can lease a
hosted **iOS simulator** instead. Both are billed by the minute by their provider, on the workspace's own account (bring your own, as with
Boat). Dorks caps what each member can run and shows what it cost.

| | Mac worker | Simulator for a Linux worker |
| --- | --- | --- |
| Provider | [Namespace](https://namespace.so) macOS VM, 6 vCPU / 14 GB, `image.with=xcode-26` | [Run Cloud](https://run.cloud) iOS simulator |
| Key | Settings › Connections › Mac Workers: a token from `nsc token create` (with `--name`, a `--grant` for instances and `--output token`: see [Namespace token](#namespace-token)), and a region (us, eu) | Settings › Connections › iOS Simulators: an API key from the run.cloud dashboard |
| Org secret | `NAMESPACE_TOKEN`, `NAMESPACE_REGION` | `RUNCLOUD_API_KEY` |
| List price | $0.06 a minute prepaid ($0.09 overage), 1-minute minimum | $0.02 an active minute; $15 a month free once a card is on file |
| Default caps per member | 2 at once, 1,200 minutes a month, 3 hours each | 2 at once, 1,200 minutes a month, 1 hour each |

The keys are org secrets the runtime reads (`RUNTIME_SECRETS`); they never reach an agent's environment (`NOT_AGENT_ENV`). Saving one
checks it with one cheap read (`GET /run-cloud/account`) first.

## Namespace token

`nsc token create` needs `--name` and at least one `--grant` ([reference](https://namespace.so/docs/reference/cli/token-create.md)); without them it fails. A token that
runs Mac workers needs the instance actions the code calls ([permissions](https://namespace.so/docs/security/permissions.md)): `create`,
`get`, `list`, `destroy` and `refresh` (the Compute calls above), `exec` (the bootstrap command), `dial_host` (the VNC link), plus `ssh` and `wait`.

```sh
nsc token create --name dorks-mac-workers --expires_in 365d --output token \
  --grant '{"resource_type":"instance","resource_id":"*","actions":["create","get","list","destroy","refresh","exec","dial_host","ssh","wait"]}'
```

`--output token` prints only the token. A token lasts 24 hours unless `--expires_in` says otherwise (365 days at most), so make a new one
before it ends. From a connected Mac, a dork or Settings › Connections › Mac Workers can do all of it: [Connect flows](connect.md).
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
- **Sleeping is destroying.** Namespace VMs cannot be paused, so a Mac worker's sleep destroys its VM and a wake makes a new one (the
  lifecycle's `replace_box`). Its work is what it pushed. The minute cron also destroys a VM whose worker is gone or asleep, and Namespace
  ends one at its deadline whatever happens to Dorks.
- **Computer tab.** `desktopUrl` mints a ticket to `/v1/vnc/:ticket`: a noVNC page whose WebSocket the Worker proxies to the VM's VNC
  port (`GetVNCConfig`). The ticket lasts 10 minutes and works only while that VM is the worker's current box.
- **Previews.** A Mac has no preview ports yet.

## Simulators on Linux workers

A Linux worker's MCP server lists `simulator_lease`, `simulator_install`, `simulator_screenshot`, `simulator_use`, `simulator_logs` and
`simulator_release` (`infra/bridge/src/simulator.ts`). Mac and local workers do not get them.

- **Why the Worker does every call.** Run Cloud has no credential scoped to one session: the session link only opens its viewer, its REST
  API and SDKs take the account's API key, and its hosted MCP server (`https://mcp.run.cloud/mcp`) signs in with OAuth and takes no key.
  So the key never leaves the Worker, and the bridge asks the Worker's `simulator` op for each look, tap and install. (An MCP connection
  would also act as one person's OAuth login, not the team's key, so it does not fit a shared, bring-your-own account.)
- **Lease.** The `simulator` op (dorks-cloud `simulators.ts`, over core `runcloud.ts`) creates one Run Cloud iOS session for the worker
  with a 10-minute idle timeout and the cap's hard timeout, and a viewer link that cannot end the session (`tokenCanEndSession: false`).
  Asking again returns the same lease. The box gets the session id and the viewer link, never the key. Run Cloud's MCP server runs 3
  simulators per connection; the REST API used here has no such limit, and an account with no card allows 10 running at once.
- **Install.** `simulator_install` packs a `.app` directory (or takes a `.zip`, `.tar.gz` or `.ipa`), hashes it, and asks the Worker for a
  signed upload URL (an asset, checked by size and MD5). The box PUTs the file straight to it, then the Worker finalizes the asset and
  installs it on the session.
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
