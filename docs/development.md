# Development

Use Node 24, Corepack and Bun for the companion. Run `pnpm install` and `pnpm dev` for the Worker, sign-in site, companion and web app, and `pnpm dev:sentry` beside it to see their errors, traces and queries in [Sentry Local](sentry-local.md). Use `pnpm dev:mock` for changes that only need the scripted web demo. [Worker setup](../apps/cloud/README.md) covers local bindings and production configuration.

Exercise the changed path with isolated state, as the companion tests do with an in-memory database.

The [architecture](architecture.md) describes ownership and rollout boundaries. See [desktop](desktop.md) for native builds, [mobile](../apps/mobile/README.md) for the simulator and [releasing](releasing.md) for changesets.
