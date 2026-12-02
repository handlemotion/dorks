# GitHub and the owner token

Sessions reach GitHub through the **Dorks GitHub App** ("Dorks Agents", dorks-cloud `src/github`). An owner or admin installs it
on the GitHub accounts and organizations whose repositories the workspace uses (Settings › Organization, or the setup checklist's
Connect GitHub row). The installation decides which repositories appear in the picker (`GET /api/github/repos`, dorks-cloud
`src/runtime/appRoutes.ts`) and which send the webhooks that wake sessions ([autonomy](autonomy.md)).

## The token a session gets

The Worker hands the bridge one token in `configure` (and again on the `gh_token` op), used by git and `gh` in the box
(`sessionGithub` in dorks-cloud `src/runtime/github.ts`):

- **Personal workspace**: the owner's GitHub App user authorization (Settings › Organization › GitHub installations), refreshed by the
  Worker (`src/github/member.ts`). Commits use the account's GitHub name and noreply address; pushes, PRs and comments are the
  owner's. A repository session needs it (`412` until authorized), and the repository's owner must have the App installed.
- **Team workspace**: an installation token minted per `configure` (one hour, never stored), and the App's bot as the commit
  identity.

A local session ([local sessions](local-dorks.md)) gets the same token as a cloud one.

The token reaches everything the authorization or installation can, and it lives inside the box while it runs. Read
[what a sandbox can read](../SECURITY.md#what-a-sandbox-can-read).

## Identity and comments

Reviews and comments by the App's bot, and in a personal workspace by the owner's authorized login, wake nobody: they are the agent's
own. Talk to the dork in the chat instead. Every other author wakes it; the workspace's `commentPolicy` is always `all`.

## Webhooks and catch-up

The App's webhooks (`POST /v1/github/webhook`) carry reviews, comments, CI results and closes for followed PRs; the minute cron
reads every open followed PR again (`prTick`), so a missed webhook still arrives within about a minute. Details:
[autonomy](autonomy.md), "The Worker (dorks-cloud)".

## The owner token

Separate from GitHub: the **owner token** protects the Mac app companion's API on `127.0.0.1` ([architecture](architecture.md)).

- The companion generates it on first run into `<data dir>/secrets.json` (mode 600), or takes `DORKS_OWNER_TOKEN` from the environment.
- The desktop app generates its own, passes it to the companion and gives it to the UI as `window.__DORKS__.ownerToken`. You never type it.
- Every UI request sends `Authorization: Bearer <token>` (the live stream accepts `?access_token=` because `EventSource` cannot set
  headers). A wrong token gets `forbidden` (HTTP 401).

Whoever holds the owner token and can reach the UI port is this computer's owner, and the UI port only listens on loopback.
