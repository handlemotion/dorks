# dorks

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/hero-dark.jpg">
  <img alt="Dorks: a coordinator dork chat with the workers it started, one with a PR open and one asking a question" src="docs/assets/hero-light.jpg">
</picture>

An agentic development environment: run coding agents in your own [Boat](https://boat.dev) sandboxes, by hand or through dorks, bots you message that run workers for large pieces of development. Dorks hosts your workspace, chats, and automations. You connect your Boat account, agent sign-in, and GitHub repositories. Workers keep working through CI failures and review comments while your devices are offline.

## Get started

[Sign in to Dorks](https://dorks.build/login?next=/onboarding) to set up your hosted workspace. Open it in the [Mac app](https://dorks.build/download) or on iPhone using the same account.

## How it works

The [Dorks Cloud Worker](apps/cloud/README.md) runs each organization’s workspace and starts workers in that organization’s Boat account. The bridge inside each sandbox drives the agent and streams its transcript back to the workspace. The Mac app uses a loopback companion for its hosted account and API connection. The iPhone app connects to Dorks Cloud directly.

Read [docs/architecture.md](docs/architecture.md) for the wire protocols and [SECURITY.md](SECURITY.md) for vulnerability reporting.

## Develop

[docs/development.md](docs/development.md) has the dev loop, tests and CI. Outside pull requests are not accepted; see [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE).
