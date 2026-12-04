# Contributor notes

Keep conversation details and secret values out of the repository, logs, commits and PRs. Use Doppler for secrets.

Branch from and target `main`. Use `gh stack` for conflicting or dependent PRs. Open PRs ready for review unless a draft was requested.

Add a [changeset](docs/releasing.md) for user-facing changes. Verify UI headless. For native window checks, keep the app unfocused.
