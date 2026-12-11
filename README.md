<p align="center">
  <img src="docs/assets/logo.png" alt="Dorks" width="72" height="72">
</p>

<h1 align="center">Dorks</h1>

<p align="center">
  Dorks is the last ADE you’ll ever install.<br>
  Dorks are bots you message. They run coding workers for you.
</p>

<p align="center">
  <a href="https://dorks.build">Website</a> ·
  <a href="https://dorks.build/download">Download</a> ·
  <a href="https://dorks.build/docs">Docs</a> ·
  <a href="https://dorks.build/changelog">Changelog</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.jpg">
  <img alt="Dorks: a coordinator dork chat with the workers it started, one with a PR open and one asking a question" src="docs/assets/hero-light.jpg">
</picture>

## What it does

- Message a dork with a big task. It splits the work and starts workers, and you can watch each one in its own chat.
- Workers run on Linux (a Boat sandbox, the default), on a Mac with Xcode, or locally on your machine.
- Each worker opens a pull request, fixes CI failures and review comments, and checks the change in the running app before it calls it done.
- Workers keep going while your laptop is closed.
- The iPhone app opens the same workspace, so you can read chats and steer workers from your phone.
- A model guide in Settings tells dorks which model to use for what, such as Opus for code and Codex for review.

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

[docs/development.md](docs/development.md) covers the dev loop, tests and CI, [docs/architecture.md](docs/architecture.md) the wire protocols, and [docs/](docs/) the rest. We don’t accept outside pull requests; see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities as [SECURITY.md](SECURITY.md) describes.

## License

[Apache-2.0](LICENSE)
