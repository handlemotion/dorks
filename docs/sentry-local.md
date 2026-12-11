# Sentry Local

Code: `apps/cloud/src/sentryLocal.ts` and `src/spotlight.ts` (Worker), `apps/web/src/lib/sentryLocal.ts` (web and desktop),
`infra/bridge/src/sentryLocal.ts` (bridge).

Sentry Local is the Sentry CLI's local receiver (`sentry local`, what Spotlight became). In development the Worker, the web app and the
bridge send their errors, traces, logs and database queries to it, and [local.sentry.dev](https://local.sentry.dev) shows them. There is
no DSN and nothing goes to sentry.io: the receiver keeps the session in memory until it stops.

## Start it

```sh
pnpm dev:sentry   # the receiver on http://localhost:8969, tailing each event in the terminal
pnpm dev          # in another terminal (or pnpm dev:cloud, pnpm dev:web)
```

Open http://localhost:8969: it redirects to local.sentry.dev connected to the receiver. Chrome asks once for Local network access
(the icon left of the address bar); allow it and reload.

| Part | When it reports | What it sends |
|---|---|---|
| Worker | `DEV=1` in `.dev.vars` (`.dev.vars.example` has it), or `SENTRY_SPOTLIGHT` set there | Errors (anything `app.onError` sees, and `sentryReport.ts`'s reports), a trace per request, cron and queue run, with each D1 query as a span |
| Web | `vp dev`, or a build with `VITE_SENTRY_SPOTLIGHT` set | Errors, page loads, navigations, fetches, long tasks |
| Desktop | Its web view is the web build: `VITE_SENTRY_SPOTLIGHT=1 pnpm dev:desktop`, receiver started with `pnpm dev:sentry -A tauri://localhost` | As web |
| Bridge | Started with `SENTRY_SPOTLIGHT` (`SENTRY_SPOTLIGHT=1 node infra/bridge/dist/cli.mjs`) | Uncaught and fatal errors |

`SENTRY_SPOTLIGHT` (and `VITE_SENTRY_SPOTLIGHT`) take a receiver URL, `1` for the default `http://localhost:8969/stream`, or `0` to
turn it off. `sentry local run -- <command>` sets both for the command it runs.

Production is untouched: the deployed Worker has no `DEV`, so it exports its handler without the SDK; a release web bundle has no SDK
(the import sits behind `import.meta.env.DEV`); and the bridge loads `@sentry/node` from the checkout only when `SENTRY_SPOTLIGHT` is
set, so a box's bridge never does.

The Worker and the bridge send through the SDK's own transport (`tunnel` to the receiver, with a placeholder DSN) rather than the
`spotlight` option: that option's integration posts without waiting, and the Workers runtime drops the post once a request has answered,
as Node does when the process exits. The browser uses the `spotlight` integration.

## For workers

In a box, `service_start sentry` starts the receiver (`pnpm dev:sentry`, port 8969). After exercising a change against `cloud` or
`web`, read `service_logs sentry`: one line per error and per trace, and a `[db]` line per query, so the same query repeated in one
trace (an N+1) and a slow request (its duration in brackets) stand out. Fix new errors before you ship.

`telemetry_query` is a different view: Dorks' hosted Sentry project, under this box's environment, fed by the `SENTRY_DSN` and
`SENTRY_ENVIRONMENT` Dorks gives each box ([verification fidelity](verification-fidelity.md)). It suits a production-like verification run
(`verification_start`), whose telemetry has to outlive the box. This repository's dev servers do not use that DSN (the Worker replaces
it with the local placeholder, the web app has none, the bridge ignores it), so each event is captured once, locally.
