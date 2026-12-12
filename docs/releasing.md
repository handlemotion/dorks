# Releasing Dorks

Dorks ships as a signed, notarized macOS app for Apple silicon, published as a GitHub release. Installed apps check for a newer release shortly after launch and every 15 minutes and offer it in the sidebar's blue update bar ([desktop.md](desktop.md#updates)). There is no Intel build for now.

## The flow

1. **A PR that changes what users get adds a changeset.** Run `pnpm changeset`, pick `@dorks/desktop`, choose the bump (`patch` for fixes, `minor` for features; no `major` before 1.0) and write its release note as [Writing release notes](#writing-release-notes) says: a title line, a blank line, one or two sentences. This adds a file under `.changeset/`; commit it with the PR. Internal changes (CI, docs, refactors) need none. Name only packages with a `version` in their `package.json` (`@dorks/web` has none; its changes ship in `@dorks/desktop`): a changeset that mixes one without a version with one that has it stops the release. The PR checks catch that, and titles that break the rule below (`scripts/check-changesets.mjs`).
2. **Merge PRs as usual.** On every push to `main`, `.github/workflows/release.yml` keeps one PR open, **Release Dorks**, that applies the pending changesets: the new version in every file above and the notes in `apps/desktop/CHANGELOG.md` (`.changeset/changelog.mjs` writes each as its title in bold, its sentences and its PR link; `apps/desktop/scripts/release-section.mjs` names the groups New and Fixes and polish and puts the release's title on the line under `## x.y.z`). It updates itself as more PRs land, which also undoes edits made in it, so edit the notes or the title just before you merge it.
3. **Merge the release PR when you want to ship.** `main` now has a version with no GitHub release, so the workflow calls `desktop-release.yml`: it builds the app, signs and notarizes it, uploads `dorks-v<version>.dmg`, the signed updater bundle (`dorks-v<version>.app.tar.gz` and its `.sig`) and `latest.json` to a draft release `desktop-v<version>` named `Dorks <version>: <title>` (the names are `packages/release`'s) with the changelog section as its notes, checks the signatures and notarization as Gatekeeper would, attests where the files were built, and then publishes it as the latest release. A failed check leaves only the draft, which no user sees.
4. **New users download it** from https://dorks.build/download, which the site's edge Worker redirects to the latest release's `.dmg` (`/download/<version>` for a given one; `apps/site/src/worker.ts`). The site's buttons show its version and size.
5. **Users update.** Within 15 minutes (or on the next launch, or Check for Updates… in the Dorks menu) installed apps see `latest.json`, download and verify the update in the background, and show the blue bar as "Update ready"; Restart installs it and relaunches in a second or two ([desktop.md](desktop.md#updates)).

Anyone can check that a download came from this workflow and commit: `gh attestation verify dorks-v<version>.dmg --repo handlemotion/dorks`.

## Writing release notes

Every changeset and changelog entry follows one rule, because What's new in the app, [dorks.build/changelog](https://dorks.build/changelog), the GitHub release and the Release Dorks PR all show what you write there.

- **Load the humanizer skill first** (`~/.claude/skills/humanizer`) and write with it, so the note has no AI tells: no "not X but Y", no dashes, no stock words like seamless or robust, no inflated claims.
- **The first line is a short plain title that names the change people will notice**, in the user's words: "Dorks are workspaces with their own Details panel", "⌘ Enter queues again right after you send". Never the area alone ("Sidebar", "Desktop sidebar") or an area label in front ("Sidebar: …"). No internal jargon, PR numbers, file or code names, and no full stop. Keep it under 65 characters: What's new shows at most two lines.
- **Then a blank line and one or two plain sentences** on what changed and why it matters to the user. Name what they see and where; leave out how it was built.
- **Then, for a new feature, a last line `Headline: <1-3 words>`** (optional for fixes): the short label that names this change in its release's title, like `Headline: Composer updates` or `Headline: Dork profiles`. Plain words, no punctuation.

```md
---
"@dorks/desktop": minor
---

Dorks are workspaces with their own Details panel

Pick a dork in the sidebar and New session starts workers in it, grouped by build and repository like your own sessions. A dork's chat and its Details now share one card.

Headline: Dork workspaces
```

`scripts/check-changesets.mjs` (the CI's Check changesets step) fails a changeset whose title is one or two generic words, starts with an area label, has a PR number or a file name, ends in punctuation or runs long, or that has no sentences, a dash or a stock word.

**The release's title** is the line under `## x.y.z` in `apps/desktop/CHANGELOG.md`. The version step builds it from the changes' `Headline:` labels: the top three new features, joined as `Composer updates, dictation on Teams & dork profiles` (60 characters at most; labels that do not fit are dropped), and the labels of fixes only when nothing is new. A release with no labels falls back to its first change's title. The labels sit in the changelog as hidden `<!-- headline: … -->` comments after each entry's title. Change the line in the Release Dorks PR when another change matters more. What's new lists it, the site's changelog leads with it, and the GitHub release is named `Dorks <version>: <title>`. To fix a release that already shipped, edit its section in `CHANGELOG.md` (What's new and the site follow on their next build) and its GitHub release (`gh release edit desktop-v<version> --title … --notes-file …`).

## npm packages

`@dorks/core` (`packages/core`) and `@dorks/shared` (`packages/shared`) are published to npm under the `dorks` org. Everything else in the workspace is private. The [Worker](../apps/cloud/package.json) depends on both via `workspace:*`, so deploying it does not require an npm publish. For the Worker release process, see [Production release](../apps/cloud/README.md#production-release).

- **Versions** go through the same changesets: a PR that changes either package's API or behaviour adds a changeset for it (`pnpm changeset`, pick `@dorks/core` and/or `@dorks/shared`), and the **Release Dorks** PR bumps it with the app. No `major` before 1.0.
- **Publishing** is by hand, from an up-to-date `main` after the release PR merged, logged in to npm as a member of the `dorks` org: `pnpm publish:packages`. Each package builds itself first (`prepack`: `vp pack` to `dist/`); pnpm swaps `workspace:*` for the real version and the source `exports` for `publishConfig.exports` (`dist/`), so publish with pnpm, never `npm publish`. Versions already on npm are skipped.
- **Check what would ship:** `pnpm --filter @dorks/core pack --dry-run` (or `npm pack --dry-run` in the package for the file list).

## When something goes wrong

- **The build failed.** Fix it on `main` (any push re-runs the workflow, and it rebuilds any version without a published release), or run **Desktop: sign and publish** by hand on `main`. A draft a failed run left behind is deleted first.
- **A bad release went out.** Ship a fix as the next patch. Editing a published release to a draft takes it off `releases/latest`, so installed apps stop being offered it, but anyone who updated keeps it.
- **A test build without publishing:** run **Desktop: sign and publish** by hand with `unsigned`; it makes a draft pre-release `desktop-test-<n>` and touches nothing users see.

## Speed

Merge to published release takes about 5 minutes, nearly all of it on the macOS runner. What it spends and why:

- **No pnpm store cache on macOS.** Restoring the 1.2 GB store and installing from it took 118 s in the 0.22.0 release (mostly untarring on the runner); installing from the registry takes about 60 s on `macos-15`, and the store crowded the Rust caches out of the repository's 10 GB cache budget. The Linux CI jobs keep it.
- **Rust: the dependency build is cached** (`Swatinem/rust-cache`), so only the two workspace crates compile. The release profile uses thin LTO; fat LTO with one codegen unit compiled the app crate single-threaded (2 min 37 s of the 0.22.0 release) to make the shell binary 2.6 MB smaller, about 3% of a bundle that is mostly the Bun sidecar. Thin LTO builds it in parallel (locally 28 s instead of 40 s).
- **Notarization** (about 30 s) and the `.dmg` (about 30 s) are Apple's and the bundler's; nothing to cache.

## One-time setup (done)

- Signing and notarization secrets and the updater key: [desktop.md](desktop.md#release).
- Repository settings > Actions > General > Workflow permissions: **Allow GitHub Actions to create and approve pull requests**, so the workflow can open the release PR. The release PR is opened with the workflow's token, so CI does not run on it; it only changes versions and the changelog.

## Signing secrets

The Apple and updater signing secrets let whoever holds them ship an update every installed app accepts. Keep them in a GitHub Environment (Settings > Environments, e.g. `release`) whose deployment branches are limited to `main`, with a required reviewer if you can, and add `environment: release` to the `release` job of `desktop-release.yml`. As plain repository secrets, `workflow_dispatch` on any branch would build that branch's code with them.
