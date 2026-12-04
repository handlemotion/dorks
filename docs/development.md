# Development

Use Node 24, Corepack and Bun for the companion. Run `pnpm install` and `pnpm dev` for the Worker, sign-in site, companion and web app. Use `pnpm dev:mock` for changes that only need the scripted web demo. [Worker setup](../apps/cloud/README.md) covers local bindings and production configuration.

Use the scripts in [package.json](../package.json) for checks and the [CI workflow](../.github/workflows/ci.yml) for the full check matrix. Run the tests that cover the changed logic. Prefer exercising the real path with isolated state, as the companion tests do with an in-memory database. Verify UI changes headless so the owner's desktop stays available.

The [architecture](architecture.md) describes ownership and rollout boundaries. See [desktop](desktop.md) for native builds, [mobile](../apps/mobile/README.md) for the simulator and [releasing](releasing.md) for changesets.
