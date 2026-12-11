# GitHub and the owner token

Workers reach GitHub through the **Dorks GitHub App** ("Dorks Agents", dorks-cloud `src/github`). An owner or admin installs it
on the GitHub accounts and organizations whose repositories the workspace uses (Settings › Organization, or the setup checklist's
Connect GitHub row). The installation decides which repositories appear in the picker (`GET /api/github/repos`, dorks-cloud
`src/runtime/appRoutes.ts`) and which send the webhooks that wake workers ([autonomy](autonomy.md)).

## The token a worker gets

The Worker hands the bridge one token in `configure` (and again on the `gh_token` op), used by git and `gh` in the box
(`sessionGithub` in dorks-cloud `src/runtime/github.ts`):

- **Personal workspace**: the owner's GitHub App user authorization (Settings › Organization › GitHub installations), refreshed by the
  Worker (`src/github/member.ts`). Commits use the account's GitHub name and noreply address; pushes, PRs and comments are the
  owner's. A repository worker needs it (`412` until authorized), and the repository's owner must have the App installed.
- **Team workspace**: the authorization of the member the worker runs for (`account_user_id`, its starter). A member authorizes
  their GitHub account once, from any workspace's Settings › Organization; it is saved in their personal workspace and used for
  their workers everywhere. A member's repository worker never falls back to the App's bot: it does not start (and an existing
  one does not configure, `412`) until they authorize, and one without push access pushes as them and gets GitHub's refusal.
  `configure` records the account in `github_user_id`; token refreshes keep to that account, and ask for a reconfigure when the
  authorization is gone. Only a worker run for nobody (an automation's) gets an installation token minted per `configure` (one
  hour, never stored) and the App's bot as the commit identity. The PR panel's merges and comments in
  a team are likewise the acting member's when they have authorized.

A local worker ([local workers](local-dorks.md)) gets the same token as a cloud one.

The token reaches everything the authorization or installation can, and it lives inside the box while it runs. Read
[what a sandbox can read](../SECURITY.md#what-a-sandbox-can-read).

## Creating repositories

`repo_create` (a coordinator's dorks MCP tool and the Pi brain's `tools.repo_create`; `repoCreate` in dorks-cloud `src/runtime/crew.ts`, `src/github/repoCreate.ts`) creates a repository when the owner asks for a project that has none, so a worker can start in it.

- **It uses the member's own App user token** (`ghu_…`, as above), so the repository is theirs: under their login, or an organization they may create repositories in. The App must be installed on that owner, else the result says to install it.
- **It asks first.** A call without `confirmed: true` creates nothing and returns the card text; the agent puts one card to the user (name, owner, visibility) and calls again with `confirmed: true` after a yes. Private is the default.
- **Then:** `POST /user/repos` or `/orgs/:org/repos` with `auto_init` (a README), a default `.gitignore` when missing, or `/repos/:template/generate` for a `template`; the repository is added to the installation with `PUT /user/installations/:id/repositories/:repo` when the installation lists repositories by hand (when the member may not, the result links the installation's settings page for the owner to add it); the result is `owner/name`, ready for `dork_create`.

### One-time: approve the Administration permission

Creating a repository needs the App's **Administration: Read and write** repository permission, which the App does not have yet. The App's permissions live in GitHub, not in this repository (there is no manifest to edit), so the Dorks owner changes them there once:

1. Open https://github.com/settings/apps/dorks-agents › **Permissions & events** › **Repository permissions** and set **Administration** to **Read and write**. Save changes.
2. GitHub now asks every installation to accept the new permission. On each account or organization where the App is installed, the account owner opens **Settings › Applications › Installed GitHub Apps** (an organization: **Settings › GitHub Apps**) › **Dorks Agents**, or the email GitHub sent, and clicks **Review request** then **Accept new permissions**.
3. Members need no new sign-in: their user tokens pick the permission up at the next refresh (within 8 hours), or at once after they authorize again in Settings › Organization.

Until it is approved, `repo_create` returns `permission_missing` with these steps and creates nothing. Administration also lets the App's tokens change repository settings and delete repositories, so approve it only where you want agents to create repositories; the tool never deletes or edits one.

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

Reviews and comments by the App's bot, by a personal workspace's owner's authorized login, and by the login a team worker commits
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
