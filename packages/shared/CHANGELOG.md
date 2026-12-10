# @dorks/shared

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
