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
- **Team workspace**: the authorization of the member the session runs for (`account_user_id`, its starter). A member authorizes
  their GitHub account once, from any workspace's Settings › Organization; it is saved in their personal workspace and used for
  their sessions everywhere. A member's repository session never falls back to the App's bot: it does not start (and an existing
  one does not configure, `412`) until they authorize, and one without push access pushes as them and gets GitHub's refusal.
  `configure` records the account in `github_user_id`; token refreshes keep to that account, and ask for a reconfigure when the
  authorization is gone. Only a session run for nobody (an automation's) gets an installation token minted per `configure` (one
  hour, never stored) and the App's bot as the commit identity. The PR panel's merges and comments in
  a team are likewise the acting member's when they have authorized.

A local session ([local sessions](local-dorks.md)) gets the same token as a cloud one.

The token reaches everything the authorization or installation can, and it lives inside the box while it runs. Read
[what a sandbox can read](../SECURITY.md#what-a-sandbox-can-read).

## The installation's hourly budget

GitHub gives each App installation one hourly budget for REST calls (5,000, plus a little per repository), shared by everything
that uses its tokens: the agents' git and `gh` in their boxes, and the Worker's own reads. Every read the Worker makes with an
installation goes through that installation's **gate** (dorks-cloud `src/github/gate.ts`, one Durable Object per installation):

- **Reads in proportion to what changed, not to webhook traffic.** CI on a pull request branch reads that PR's checks once its
  suite completes, and no ship: a ship is read again only for an event on its merge commit, or for a finished run or a deployment
  on its base ([shipping](shipping.md)).
- **Conditional reads.** GitHub ties an ETag to the token that received it, so the gate holds one token per repository in memory
  (never stored) until a few minutes before it expires, and keeps each path's last ETag and body. A read of something that did not
  change is a 304, which GitHub does not count.
- **A reserve.** The gate reads where the budget stands from GitHub's headers. The minute cron's PR and ship reads wait while less
  than 30% is left, webhook catch-up below 10%; the PR panel always reads. The agents keep the rest for pushes and PRs.
- **Nothing sent once it is used up.** After GitHub refuses for the budget (or asks to slow down), the gate sends nothing until it
  resets. The PR panel shows the last read with a note saying when GitHub takes reads again; a panel with nothing cached shows the
  error and tries again every minute.

## Identity and comments

Reviews and comments by the App's bot, by a personal workspace's owner's authorized login, and by the login a team session commits
as, wake nobody: they are the agent's own. Talk to the dork in the chat instead. Every other author wakes it; the workspace's `commentPolicy` is always `all`.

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
