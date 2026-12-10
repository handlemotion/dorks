# @dorks/shared

## 0.8.0

### Minor Changes

- [#834](https://github.com/handlemotion/dorks/pull/834) [`225e56b`](https://github.com/handlemotion/dorks/commit/225e56b66507ab10a300c4489c9038da3f25af2e) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork states as fact only what it saw this turn. Before a coordinator's message goes out, a quick check compares each claim (deployed, fixed, tests pass, a file's contents, a price) with what it read this turn, and sends unsupported ones back to be checked or attributed to the worker. Worker reports and notes are labelled as unverified claims, and a PR read with gh or curl now counts as checked.

## 0.7.0

### Minor Changes

- [#820](https://github.com/handlemotion/dorks/pull/820) [`d975fec`](https://github.com/handlemotion/dorks/commit/d975fec6ec3a812a2459ee06b044ac6e6cc05417) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks now think with your own model. A new dork asks you to connect one in its chat: paste an Anthropic, xAI or Gemini API key, or sign in with OpenRouter. It's billed to your own account, and the dork never sees the key. Anything you sent before connecting is answered once you do.

- [#819](https://github.com/handlemotion/dorks/pull/819) [`1325007`](https://github.com/handlemotion/dorks/commit/1325007184af6f3aef8853997eeda51b82ef837e) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork sets itself up from chat: ask it to change its name, face, colour, model or effort, keep standing instructions, install a skill or connect an MCP server, and it does it. Model changes, skills and MCP servers ask first on a card with Allow once, Always allow and Deny. Every change shows under Setup in the dork's Details.

- [#833](https://github.com/handlemotion/dorks/pull/833) [`8e5ab32`](https://github.com/handlemotion/dorks/commit/8e5ab3265f1ebaa2d9b1ed196dfc057f0b54b48f) Thanks [@handlemotion](https://github.com/handlemotion)! - Your dork checks PR state with GitHub before telling you about it: open, merged, conflicting and CI come from a live read, never from a worker's old report.

- [#816](https://github.com/handlemotion/dorks/pull/816) [`7ee04ad`](https://github.com/handlemotion/dorks/commit/7ee04ad11e21f661bf2d3e42f39d096699be5502) Thanks [@handlemotion](https://github.com/handlemotion)! - Each person now has one primary dork per workspace: your first dork becomes it, and the app opens it first. You can have up to 10 more dorks for separate jobs. The app and docs now say "dork" where they used to say "nerd", and the File menu's New Nerd is now New Dork.

- [#815](https://github.com/handlemotion/dorks/pull/815) [`f7222f8`](https://github.com/handlemotion/dorks/commit/f7222f85dadeea0bd46bd7e77db8a42a218efd13) Thanks [@handlemotion](https://github.com/handlemotion)! - Automations are now routines that belong to a dork. Ask a dork for a reminder or a regular check and it suggests a routine with a card: tap Add to turn it on or Dismiss to drop it. Each dork's Details lists its routines, where you can pause, resume or delete them, and the dork changes them when you ask in chat. The Automations settings page is gone; your existing automations moved to your first dork, unchanged. A dork's routines pause after two weeks without a word from you, and it sends at most a few unprompted messages a day.

- [#827](https://github.com/handlemotion/dorks/pull/827) [`c5f0e60`](https://github.com/handlemotion/dorks/commit/c5f0e60a4cf2c209e3e3ef40453935c75cbdc015) Thanks [@handlemotion](https://github.com/handlemotion)! - When your dork can't start a worker because Boat or GitHub isn't connected, its thread shows a card to connect it right there.

### Patch Changes

- [#826](https://github.com/handlemotion/dorks/pull/826) [`6c4ac27`](https://github.com/handlemotion/dorks/commit/6c4ac274b8d892ec40666e6c2dca4f939ef5ecfc) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork now does lookups, research, questions about a repository's code and write-ups itself, in its thread, instead of starting a worker: it reads the web and a repository, sends invisible research helpers, and shows a document it wrote as a card you can open. Workers are only for changes that end in a pull request.

- [#808](https://github.com/handlemotion/dorks/pull/808) [`7865a2d`](https://github.com/handlemotion/dorks/commit/7865a2d1d27fc715241dac250b78b847e06ea0a1) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork answers "what can you do?" with one concrete line and "are you Claude?" or "what model are you?" straight, instead of repeating its intro.

- [#804](https://github.com/handlemotion/dorks/pull/804) [`b484186`](https://github.com/handlemotion/dorks/commit/b484186cef748ed06e4c58b472dc744323f1661c) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork now introduces itself by its own name, as a dork you text, instead of as Claude Code or a coding agent.

- [#811](https://github.com/handlemotion/dorks/pull/811) [`8ec387f`](https://github.com/handlemotion/dorks/commit/8ec387f6fcbe3149eebb9dd40469ead8befcaed0) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork's thread is shorter. A message the dork had to cut now shows only in its cut form, the dork's notes to itself between steps no longer show as messages, and a dork replies in one short message with the answer first, staying quiet when nothing has changed.

- [#810](https://github.com/handlemotion/dorks/pull/810) [`2eee14e`](https://github.com/handlemotion/dorks/commit/2eee14e58ad250598498dd4ddb4b22c03ad278fb) Thanks [@handlemotion](https://github.com/handlemotion)! - New dorks and workers start on Claude Opus 5.5 when you don't pick a model, and a dork's always-on brain runs on Opus 5.5 instead of Haiku. A model you pick is kept as before.

## 0.6.0

### Minor Changes

- [#801](https://github.com/handlemotion/dorks/pull/801) [`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc) Thanks [@handlemotion](https://github.com/handlemotion)! - The dork face's drawing (colours, traits, codes and `faceDrawing`) is in @dorks/shared, so the iPhone app draws the same face as the desktop.

## 0.5.1

### Patch Changes

- [#770](https://github.com/handlemotion/dorks/pull/770) [`0ca537f`](https://github.com/handlemotion/dorks/commit/0ca537fca3d7a6e9b88c761fa11f9bbd10cc31ed) Thanks [@handlemotion](https://github.com/handlemotion)! - New dork asks only for a name and shows the face it will have, with a dice to roll another; that face is the one it keeps in the sidebar and its details. A dork's model can be chosen when it is created and changed under Runs on in its Details, and an unknown model is refused with the list to choose from.

## 0.5.0

### Minor Changes

- [#753](https://github.com/handlemotion/dorks/pull/753) [`88117d8`](https://github.com/handlemotion/dorks/commit/88117d81044360594e33d2b12db99714f77a6f27) Thanks [@handlemotion](https://github.com/handlemotion)! - Standing jobs have their own limits (20 per dork, 200 per team) and no longer use up the team's 50 automations. Deleting a job no longer resets how often a dork may be woken in a day. A dork can no longer change or delete jobs you set up for it; it asks you instead. A job turn that ends with nothing to report no longer marks the chat unread.

## 0.4.1

### Patch Changes

- [#741](https://github.com/handlemotion/dorks/pull/741) [`0c8169d`](https://github.com/handlemotion/dorks/commit/0c8169d8e853d2103793af9b8cffb9b75298792b) Thanks [@handlemotion](https://github.com/handlemotion)! - Question cards stay open when you send a chat message instead of answering them, and the agent no longer takes that message as your answer.

## 0.4.0

### Minor Changes

- [#733](https://github.com/handlemotion/dorks/pull/733) [`1d23c97`](https://github.com/handlemotion/dorks/commit/1d23c97e3a9a3dec570f20a876574e2e7763b84e) Thanks [@handlemotion](https://github.com/handlemotion)! - Stacks in a chat's pull requests are now GitHub's own stacks (`gh stack`), not guessed from branch names. A PR opened by hand on another PR's branch no longer shows as a stack or offers "Merge stack". Merging a stack marks every PR it merged as merged, and the PRs show as merging while GitHub finishes.

## 0.3.2

### Patch Changes

- [#730](https://github.com/handlemotion/dorks/pull/730) [`2a2cdb9`](https://github.com/handlemotion/dorks/commit/2a2cdb92ed595f9fca43b1a45892510d14c4c6a2) Thanks [@handlemotion](https://github.com/handlemotion)! - Nerds in Dorks Cloud work as coordinators again: they start worker sessions in your repositories, hear back when each worker finishes a turn, and steer, stop and archive them, instead of answering like a plain chat in an empty folder.

- [#728](https://github.com/handlemotion/dorks/pull/728) [`45f8cd6`](https://github.com/handlemotion/dorks/commit/45f8cd6955589c20c8e3bd50d50fc486555a98ba) Thanks [@handlemotion](https://github.com/handlemotion)! - Cloud sessions start their agent sooner: a new sandbox gets the team's skills in a few requests instead of one each, while the repository is cloned, and the Worker reads the session's setup in parallel.

## 0.3.1

### Patch Changes

- [#723](https://github.com/handlemotion/dorks/pull/723) [`4e02eae`](https://github.com/handlemotion/dorks/commit/4e02eae751c2bb5f8aaf8ad42d0a06c2babd818e) Thanks [@handlemotion](https://github.com/handlemotion)! - Merging from the pull request panel or a Merge card no longer stops on pushes that only brought the base branch in, such as Update branch or the agent merging main. Dorks still refuses commits that change the pull request itself. A branch that falls behind a base requiring up-to-date branches no longer needs Update branch: Merge brings the base in and turns on GitHub's auto-merge, and the panel shows "Merges when checks pass".

## 0.3.0

### Minor Changes

- [#565](https://github.com/handlemotion/dorks/pull/565) [`397688f`](https://github.com/handlemotion/dorks/commit/397688f18facd3e0e42849b97110b9129317ec02) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Add Devin CLI to the bridge provider contract with subscription credentials scoped to its session.

## 0.2.0

### Minor Changes

- [#282](https://github.com/handlemotion/dorks/pull/282) [`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620) Thanks [@handlemotion](https://github.com/handlemotion)! - Skills: the skills already on your Mac (~/.agents/skills and ~/.claude/skills) now reach every session automatically and follow edits to their folder. Remove one from Dorks only, or from your Mac for every agent.

- [#278](https://github.com/handlemotion/dorks/pull/278) [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011) Thanks [@handlemotion](https://github.com/handlemotion)! - Move to cloud: in Settings › Organization, owners and admins of a Teams or Cloud organization that runs on their Mac can move it to Dorks Cloud with its sessions, chats, automations, MCP servers, skills and shared variables.

### Patch Changes

- [#270](https://github.com/handlemotion/dorks/pull/270) [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad) Thanks [@handlemotion](https://github.com/handlemotion)! - First npm release: `@dorks/core` (the server's runtime-neutral lifecycle reducer, Boat driver, secret envelopes, bridge auth, schedules, stream normalizer and notification renderer, moved out of `apps/server`) and `@dorks/shared`, built to `dist/` and checked to run on Cloudflare Workers.
