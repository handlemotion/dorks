<img src="docs/assets/logo.png" alt="Dorks" width="72" height="72">

# Dorks

Dorks is an agentic development environment (ADE) for running many coding agents at once. You describe the work, and each agent gets its own machine and branch, opens a pull request and checks that the change works before it says it is done.

[Website](https://dorks.build), [Download](https://dorks.build/download), [Docs](https://dorks.build/docs), [Changelog](https://dorks.build/changelog)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.jpg">
  <img alt="A worker chat in Dorks: the task, the agent's summary and its open pull request beside it" src="docs/assets/hero-light.jpg">
</picture>

## What it does

- Each worker (one coding agent) runs on its own machine: a Linux sandbox, a Mac with Xcode, or your own computer. It works on its own branch.
- Workers open pull requests, and keep fixing CI failures, review comments and merge conflicts until the PR is merged or closed.
- Workers run the change in the real app and share screenshots and previews, so you see the result before you read the diff.
- A stop check sends a worker back when it changed code and never ran it.
- A dork is a chat that coordinates several workers: it splits a large task, starts workers, follows them and reports back to you.
- A model guide in Settings says which model to use for which kind of task across Claude, Codex and Antigravity, and at what effort.
- The check that judges whether a change was run uses a small model (Haiku, or the lightest Codex model), which keeps usage down.
- Workers keep going while your laptop is closed, and the iPhone app opens the same chats.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/dork-dark.jpg">
  <img alt="A dork chat with the two workers it started, one with a pull request open and one asking a question" src="docs/assets/dork-light.jpg" width="640">
</picture>

## Download

Get the [Mac app](https://dorks.build/download) (Apple silicon, macOS), or [sign in](https://dorks.build/login?next=/onboarding) to set up your workspace and open it on iPhone with the same account. You bring your own [Boat](https://boat.dev) account, agent sign-in and GitHub repositories.

## Develop

You need Node 24, pnpm (`corepack enable`) and [Bun](https://bun.sh).

```sh
git clone https://github.com/handlemotion/dorks
cd dorks
pnpm install
pnpm dev        # Worker, sign-in site, companion and web app with simulated sandboxes
pnpm dev:mock   # web app against an in-memory mock server, no accounts needed
pnpm test       # unit tests
pnpm check      # format, lint and types
```

[docs/development.md](docs/development.md) covers the dev loop, tests and CI, [docs/architecture.md](docs/architecture.md) the wire protocols, and [docs/](docs/) the rest. We don't accept outside pull requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as [SECURITY.md](SECURITY.md) describes.

## License

[Apache-2.0](LICENSE)
