# Contributor notes

Keep conversation details and secret values out of the repository, logs, commits and PRs. Use Doppler for secrets.

Branch from and target `main`. Use `gh stack` for conflicting or dependent PRs. Open PRs ready for review unless a draft was requested.

Add a [changeset](docs/releasing.md) for user-facing changes. Write every changeset and changelog entry by [the release notes rule](docs/releasing.md#writing-release-notes): load the humanizer skill (`~/.claude/skills/humanizer`) first; give it a short plain title that names the change people will notice ("Dorks are workspaces with their own Details panel", not "Sidebar"), a blank line, then one or two plain sentences on what changed and why it matters, then for a new feature a last line `Headline: <1-3 words>` (like "Headline: Composer updates"), the short label the release title is built from. No internal jargon, PR numbers or file names in the title, and no AI tells. `node scripts/check-changesets.mjs` (CI) checks the title. After exercising a change, check [Sentry Local](docs/sentry-local.md) (`service_start sentry`, then `service_logs sentry`) for new errors, slow requests and repeated queries. For native window checks, keep the app unfocused.

Verify UI headless, with the dorks `screenshot_share` tool. Start the app once on seeded mock data: `service_start` with `name: "mock", command: "pnpm mock", port: 3100, preview: true, cwd: "handlemotion/dorks"` (its log lists the seeded pages). It hot-reloads, so after an edit just shoot again: `url: "http://localhost:3100/#/dorks"`, `steps` to open a menu or fill a field, `variants` for all sizes, themes and pages in one call.
Only for a state that needs the mock's API or a frozen animation, run a scenario: `pnpm shots <scenario…> [--dark|--light] [--width 390,1440]` (`pnpm shots list`), everything in one command, then share the PNGs. Don't write your own browser script.

To try the iPhone app from Linux, run `pnpm ios:simulator-app` (about a minute, uncommitted edits included) and install the file it prints on a Dorks simulator (`simulator_lease`, `simulator_install`). If the native side changed it starts a macOS build and exits 75: call `run_wait` with the URL it prints and end your turn, never wait for it awake. Do not use EAS builds or Expo Simulators for this.

Check only what you changed: `pnpm --filter <package> exec vp test related --run <changed files>` and `pnpm --filter <package> typecheck`. For small CSS, layout or copy-only UI edits that Vite already compiled and rendered in the screenshot, skip slow full-package typecheck and test runs and leave them to CI. CI runs the full suites.
