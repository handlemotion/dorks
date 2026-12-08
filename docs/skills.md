# Skills (Customize)

[Agent Skills](https://agentskills.io) are folders with a `SKILL.md` (YAML frontmatter `name` and `description`, then instructions)
and any scripts, references and assets beside it. Claude Code loads them from `~/.claude/skills` and reloads that folder by itself.

Most harnesses only install skills from their own marketplace or by uploading a folder by hand, and a cloud session's skills vanish
with its sandbox. Skills are actually shared as commands (`npx skills add owner/repo --skill name`) and GitHub links. So in Dorks the
owner pastes that command or link **once** in **Customize, Skills**; the Worker keeps the files, and every session's box, now and
later, gets them.

## Installing

The field takes what READMEs and skills.sh hand out (`packages/core/src/skillSource.ts`):

| Pasted | Means |
|---|---|
| `npx skills add owner/repo` (also `bunx`, `pnpm dlx`, `npx -y skills@1.9 add`, `npx add-skill`, `npx openskills install`) | every skill in the repo; the dialog lets the owner choose |
| `… --skill a b`, `-s a`, `owner/repo@a` | those skills, preselected |
| `… --all`, `--skill '*'` | all of them, preselected |
| `owner/repo/sub/path`, `owner/repo#ref` | a folder, a branch or tag |
| `https://github.com/owner/repo[/tree/<ref>/<path>]`, a `/blob/…/SKILL.md` link, `git@github.com:owner/repo.git`, `git clone <url>`, `/plugin marketplace add owner/repo` | the same |

Flags that only matter to the CLI (`-g`, `-y`, `-a claude-code`, `--copy`) are ignored. GitHub only for now: GitLab, well-known URLs and
local folders are refused with a plain reason.

The org's skills live on the Worker (dorks-cloud `src/runtime/skills.ts`, routes `/v1/orgs/:org/api/skills*` in
`src/runtime/customize.ts`): members see them, owners and admins install, update and remove them.

1. `POST …/api/skills/resolve` resolves the ref to a commit from git's smart-HTTP ref advertisement (a `/tree/` URL tries the
   shortest ref first, since a branch may contain `/`), downloads the commit's tarball from codeload (64 MB cap) and lists its skills.
   Only public repositories install for now: the Worker does not call the GitHub API, and private ones wait for the GitHub App's
   token. Discovery follows `npx skills add` (`findSkills`): a `SKILL.md` right at the chosen folder is the one skill; otherwise every
   folder below with one (`node_modules` and `.git` skipped). A skill is its folder minus any skill folder nested in it. A `name` that
   breaks the Agent Skills rule (`^[a-z0-9]+(-[a-z0-9]+)*$`, at most 64) is made to fit; it is also the folder name.
2. The UI installs a lone skill straight away, else shows the list. `POST …/api/skills` saves the chosen ones (`org_skills`: the
   folder, its sha256 `digest`, the repo, ref, folder and commit). At most 200 skills, 1000 files and 8 MB each.
3. **Update** (`POST …/api/skills/:name/update`) downloads the skill again from the same repo and ref (a branch moves forward).

Skills already on the owner's computer (`~/.agents/skills`, `~/.claude/skills`) are not adopted: the client's
`/api/skills/local` calls have no server behind them (only the mock server answers them).

## Reaching the sandboxes

- `configure` carries `skills: {name, digest}[]`, never the files.
- The bridge (`infra/bridge/src/skills.ts`) compares them with `<state dir>/skills.json` (what it wrote before), asks for changed ones
  with the `skills` rpc (up to 50 names a call, all calls at once; the Worker answers within a size budget and names the `rest`
  to ask for again; an older Worker refuses it, and the bridge falls back to one `skill` rpc each), writes each to a fresh folder beside `~/.claude/skills/<name>` (the run-as user's home, or
  `CLAUDE_CONFIG_DIR`; a local session's own `DORKS_SKILLS_ROOT`, see [local sessions](local-dorks.md)), owned by that user, and
  swaps it in. Skills the owner removed are deleted. It runs before the agent starts, alongside the
  repository's clone or fetch, so the first turn has them.
- An install, update or removal sends `fetch_configure` to every awake session of the org. Skills are not part of the agent's restart key:
  Claude Code reloads the folder, so the session keeps going.
- A path that would leave the skill folder is dropped; a script keeps its executable bit.

## Skills for one session

The agent is told (`SKILLS_GUIDANCE` in `infra/bridge/src/guidance.ts`) that the shared skills are managed by Dorks, and that when the
user asks for a skill in this session only it runs `npx -y skills add <source> -g -a claude-code -y` (never into the repo). That lasts
as long as the sandbox. The bridge only touches folders it wrote, so a session's own skill stays, and wins over a shared one of the same
name.

Codex sessions get the same skills: the bridge syncs the folder for them too and adds it as a Codex skills root
(`skills/extraRoots/set`). Codex's skills fill the composer's `/` menu, and a message that starts with `/<skill>` invokes it.
