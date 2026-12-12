# Contributor notes

Keep conversation details and secret values out of the repository, logs, commits and PRs. Use Doppler for secrets.

Branch from and target `main`. Use `gh stack` for conflicting or dependent PRs. Open PRs ready for review unless a draft was requested.

Add a [changeset](docs/releasing.md) for user-facing changes. Write every changeset and changelog entry by [the release notes rule](docs/releasing.md#writing-release-notes): load the humanizer skill (`~/.claude/skills/humanizer`) first; give it a short plain title that names the change people will notice ("Dorks are workspaces with their own Details panel", not "Sidebar"), a blank line, then one or two plain sentences on what changed and why it matters, then for a new feature a last line `Headline: <1-3 words>` (like "Headline: Composer updates"), the short label the release title is built from. No internal jargon, PR numbers or file names in the title, and no AI tells. `node scripts/check-changesets.mjs` (CI) checks the title. After exercising a change, check [Sentry Local](docs/sentry-local.md) (`service_start sentry`, then `service_logs sentry`) for new errors, slow requests and repeated queries. For native window checks, keep the app unfocused.

Verify UI headless. For screenshots run `pnpm shots <scenario…> [--dark|--light] [--width 390,1440]` (`pnpm shots list` names the scenarios, `--url '/route'` shoots any other route) and pass the PNG paths it prints to screenshot_share.
Don't write your own browser script or start the dev server for a shot; add a scenario to [scripts/shots/scenarios.mjs](scripts/shots/scenarios.mjs) instead.
