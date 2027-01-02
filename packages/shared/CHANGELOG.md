# @dorks/shared

## 0.14.0

### Minor Changes

- **Workers can sleep on durable waits and wake automatically** <!-- headline: Durable waits -->

  Workers can now register durable waits for timers, Run Cloud iOS builds, peer workers, and GitHub Actions runs, then sleep until the wait completes. Sleeping workers show what they are waiting on in the chat status line. ([#1256](https://github.com/handlemotion/dorks/pull/1256))

- **Dorks can send you files to download** <!-- headline: File sharing -->

  Ask for a spreadsheet, a Markdown doc, a PDF or any other file up to 25 MB and it arrives as a card in the chat. Click it to save the file to Downloads on your Mac or in your browser, or tap it on your iPhone to save it to Files or send it to another app. ([#1245](https://github.com/handlemotion/dorks/pull/1245))

- **Usage menu tracks Claude and Antigravity pacing** <!-- headline: Usage menu -->

  Open the usage menu from the sidebar footer or a dork's Details to switch between Claude, Antigravity and Compute limits. Each bar shows remaining quota against elapsed time, reserve or deficit, and whether the window will last until reset, read from the official CLIs without extra API calls. ([#1257](https://github.com/handlemotion/dorks/pull/1257))

### Patch Changes

- **Workers open other workers themselves instead of offloading**

  When a request belongs in another repository or on your computer, workers now start the right worker themselves with `dork_create` instead of telling you to open one. A Stop check catches replies that offload worker creation back to you. ([#1239](https://github.com/handlemotion/dorks/pull/1239))

## 0.13.1

### Patch Changes

- **Workers stay quiet on pull request status changes**

  Pull requests turning green, getting a plain approval, closing, or merging no longer wake a worker just to repeat the update in chat. The shipping card attaches straight to the bottom of the worker's reply, and those updates arrive quietly the next time the worker wakes. ([#1217](https://github.com/handlemotion/dorks/pull/1217))

## 0.13.0

### Minor Changes

- **Automated events split turns and shipping cards stay at the end** <!-- headline: Cleaner turn splits -->

  When a pull request merges, fails checks, or receives comments, the event that woke the agent appears as an outlined trigger bubble so each turn reads separately. Interrupted responses now show their copy and rating toolbar at the bottom, and shipping cards appear strictly after a finished response toolbar. ([#1196](https://github.com/handlemotion/dorks/pull/1196))

## 0.12.4

### Patch Changes

- **New Claude versions show in the Mac app without an update**

  The model picker now gets Claude's model names from Dorks Cloud, so the Mac app and the web list the same versions. A running worker shows the version it actually runs. ([#1078](https://github.com/handlemotion/dorks/pull/1078))

## 0.12.3

### Patch Changes

- **Opus 5.6 and Sonnet 5.6 replace 5.5 in the model list**

  The model picker, default roster, and default Claude models now use Claude Opus 5.6 and Sonnet 5.6 instead of 5.5. ([#1076](https://github.com/handlemotion/dorks/pull/1076))

## 0.12.2

### Patch Changes

- **Dorks follow Gemini model guides and pick up edits immediately**

  Model guides now recognize Helium, Hydrogen 4, and Carbon 4 on Antigravity, keep dorks on the models your guide names while they can run, and reload awake dorks as soon as you save or reset your guide in Settings. ([#1042](https://github.com/handlemotion/dorks/pull/1042))

- **Workers you open no longer wake your dork on every message**

  When you open a worker yourself or message a worker directly, your dork stays quiet instead of waking up to relay replies you already saw. Its reports wait until the next time you message the dork or another worker wakes it, so it stays caught up when you ask. ([#1043](https://github.com/handlemotion/dorks/pull/1043))

## 0.12.1

### Patch Changes

- **Subagents stop showing as running after they end**

  A subagent cut off by a Stop or a restart used to stay in the chat as running, with its timer still counting. It now ends with its turn or its agent, so the status line lists only subagents that are really at work. ([#1006](https://github.com/handlemotion/dorks/pull/1006))

## 0.12.0

### Minor Changes

- **Dictation is included with Dorks Teams**

  On a Teams workspace the mic works without a key. Settings › Connections says what your recordings run on: your plan, your own Google API key, or nothing yet. Your own key still works on any plan and is used first when you have saved one. ([#997](https://github.com/handlemotion/dorks/pull/997))

### Patch Changes

- **A worker whose turn dies restarts it, or says why it stopped**

  A worker that ran out of memory or lost its agent in the middle of a turn used to show as sleeping, with no message and no report to its coordinator. It now restarts the agent and carries on, up to twice. If that fails, the chat, the sidebar and the coordinator's report give the reason, such as "ran out of memory during a typecheck", and the next message starts it again. ([#1005](https://github.com/handlemotion/dorks/pull/1005))

- **Dictation without a key uses your browser's speech recognition**

  With no Teams plan and no Google API key, the mic now uses the speech recognition built into the browser, with the same live text, Cancel and Accept. Chrome, Edge and Safari have one. Firefox does not, and the Mac app does not use its own yet, so there the mic opens the Connect dialog as before. ([#1000](https://github.com/handlemotion/dorks/pull/1000))

## 0.11.0

### Minor Changes

- **Dictate a prompt instead of typing it**

  Press the mic in a composer, or ⇧⌘D, and your words appear in the field as you speak, with a live waveform under them. The check keeps the text so you can edit it before sending, and the X puts back what was there. It runs on your own Google API key, which you connect once in Settings › Connections under Dictation. ([#983](https://github.com/handlemotion/dorks/pull/983))

- **Workers move to a bigger machine when memory runs short**

  A worker on a small build could run out of memory during an install or a test run and lose its turn. Its machine now grows one size when memory runs short, the chat shows "Growing this machine to 8 GB…" while the turn waits and then carries on, and each build has a Grow on Demand switch with a Largest Size under Machine. ([#987](https://github.com/handlemotion/dorks/pull/987))

### Patch Changes

- **Merge stack is green only when the whole stack can merge**

  The merge button in a worker's pull request tab reads every pull request in the stack. When one has a conflict or failing checks, the button turns grey, a line under it names that pull request and the reason, and Resolve conflicts or Fix checks asks the worker to fix it. The merge card in chat follows the same rule, and a worker keeps being told about a conflict on its pull request until it has heard it. ([#981](https://github.com/handlemotion/dorks/pull/981))

## 0.10.1

### Patch Changes

- **Coordinators start a new worker for each new task**

  A coordinator now gives new work to a fresh worker instead of piling it onto one that has already run long, and keeps follow-ups on the same task with the worker that has them. A fresh worker starts with a small conversation, so each step costs far less of your usage. ([#962](https://github.com/handlemotion/dorks/pull/962))

- **Workers default to medium effort and Sonnet helpers**

  New model guides now give Opus, Sol and Neon medium effort, with high kept for hard or vague tasks, and a worker's picker lists medium first. When a worker runs on Opus or Fable, the helper agents it starts run on Sonnet. Both cut how fast Claude and Antigravity limits run out. ([#958](https://github.com/handlemotion/dorks/pull/958))

- **iOS simulators for Linux workers now run on Run Cloud**

  Linux workers lease their iPhone or iPad simulator from your Run Cloud account instead of Limrun. It costs $0.02 an active minute, with $15 a month free once a card is on file. Paste a Run Cloud API key under Settings, Connections, iOS Simulators. If you saved a Limrun key, connect again. ([#963](https://github.com/handlemotion/dorks/pull/963))

## 0.10.0

### Minor Changes

- **Dorks pick each worker's model from your own model guide**

  Settings › Models shows your subscriptions and one text box where you write which models to use for what, such as "Opus for code, Fable for polish, Astra for review, no max reasoning". Dorks follow it when they start workers, rules like "Claude writes all code" hold even when only Codex is connected, and each worker shows its model by name, like Sol 6.2 · High. ([#937](https://github.com/handlemotion/dorks/pull/937))

### Patch Changes

- **Dorks can start workers on any model you have connected**

  A coordinator can now start a worker on Neon 4, a Codex model or Claude by naming it. If that model's subscription is not connected, the worker is refused with the models you can run, instead of quietly running on another one. ([#955](https://github.com/handlemotion/dorks/pull/955))

- **A guide rule no longer stops work when its model isn't connected**

  If your model guide says "Claude writes all code" and only Codex is connected, dorks start the worker on the best model you do have and tell you once that Claude isn't connected. The worker's card shows the same line with a Connect link until you connect it. ([#953](https://github.com/handlemotion/dorks/pull/953))

- **New workers start with a shorter prompt**

  Each new worker now sends about 2,600 fewer tokens before it does any work. Dorks states each rule once and shows only the first 250 characters of each skill's description, which leaves more of your Claude usage for the work itself. ([#945](https://github.com/handlemotion/dorks/pull/945))

- **See how many tokens each turn used**

  A finished turn shows its token count next to "Worked for", and hovering it splits that into new, cached and output tokens with the price at API rates. This works for Claude Code workers and Pi dorks, and a worker's report to its coordinator says what its turn used. ([#935](https://github.com/handlemotion/dorks/pull/935))

## 0.9.2

### Patch Changes

- [#908](https://github.com/handlemotion/dorks/pull/908) [`79c61cb`](https://github.com/handlemotion/dorks/commit/79c61cbe4b6ac1d9fb7a63e0f41e35d6eb4f5191) Thanks [@handlemotion](https://github.com/handlemotion)! - Dork and worker faces draw every line (mouth, glasses, closed eyes) at one width with round caps, and faces on the ball keep a visible line at 16px. A worker's status line, its subagents, and its rows and title on the iPhone show the worker's face instead of the old stacked mark.

- [#919](https://github.com/handlemotion/dorks/pull/919) [`c19168c`](https://github.com/handlemotion/dorks/commit/c19168cfb63d361a38b99d2889caf32acad2eb83) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks attach a worker to a message as a card (`worker_share`), and the worker card in a thread is redesigned: the worker's face and live status, its repo, its PR with CI, and its last activity. Tap it to open the worker's chat.

## 0.9.1

### Patch Changes

- [#879](https://github.com/handlemotion/dorks/pull/879) [`df68a56`](https://github.com/handlemotion/dorks/commit/df68a563bc32593311ee453dd571cff15397a386) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks just do the obvious next step (fixing a bug they found, retrying, putting a worker on an obvious fix, going with their own pick on a minor choice) and tell you, instead of asking. They still ask before spending money, anything irreversible, outward-facing actions you have not approved, or a real product choice, and a coordinator message that ends on "Want me to…?" about a step it could take itself is sent back once.

- [#874](https://github.com/handlemotion/dorks/pull/874) [`81a4010`](https://github.com/handlemotion/dorks/commit/81a4010f20a7ca63532a40d26eb2b05debbd2dd6) Thanks [@handlemotion](https://github.com/handlemotion)! - A worker's sandbox no longer fails to connect when the connection to the message stream drops for a moment: requests that are safe to repeat are sent again, up to three times.

## 0.9.0

### Minor Changes

- [#853](https://github.com/handlemotion/dorks/pull/853) [`6f3d226`](https://github.com/handlemotion/dorks/commit/6f3d226db63f7aad4fa3492102ca53c01cf2722b) Thanks [@handlemotion](https://github.com/handlemotion)! - The Computer tab now shows a cloud worker's screen live. Codex and OpenCode workers can use logins and keys from the vault, and a dork can use vault keys in its own web requests and hand a task that needs a real computer to a worker. Every use still asks you first, and the value never shows in the chat.

- [#844](https://github.com/handlemotion/dorks/pull/844) [`38947c6`](https://github.com/handlemotion/dorks/commit/38947c6bbf83049c27730995d03828a86a62fe23) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks can share links as cards: a PR, a deploy or a doc shows in the chat with its page's title, description, image and domain instead of a bare URL. A page Dorks cannot read (private, or on the dork's own box) still shows as a card with the link's text and domain.

- [#848](https://github.com/handlemotion/dorks/pull/848) [`838729c`](https://github.com/handlemotion/dorks/commit/838729cad9e014a3722770190dd2b33329661f04) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks now know your local time and time zone with every message, so "tonight" or "tomorrow" means yours, and a dork asks where you are when a question needs it.

- [#870](https://github.com/handlemotion/dorks/pull/870) [`91aaaf2`](https://github.com/handlemotion/dorks/commit/91aaaf2515cef74f5b9dfcd20d890caff2015aeb) Thanks [@handlemotion](https://github.com/handlemotion)! - Codex, OpenCode and dork workers can now ask you for a login or key on a form, as Claude Code workers do. A dork sends a key only to the sites named on the card you allowed, and a key never reaches Codex or OpenCode in what their tools print back.

### Patch Changes

- [#845](https://github.com/handlemotion/dorks/pull/845) [`fba80c1`](https://github.com/handlemotion/dorks/commit/fba80c1c22cd58b1743db75565033c5661e107ee) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks show work as pictures. Workers add a screenshot of anything visible they changed or shipped to their report, and a coordinator forwards it to you as its own message instead of dropping it. `ship_verify` screenshots the live page it checked.

- [#842](https://github.com/handlemotion/dorks/pull/842) [`a8c847d`](https://github.com/handlemotion/dorks/commit/a8c847d8345597fdea120ec083f00888d190adb7) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks text more like a person: every dork, on any runtime, follows one set of texting rules that now also lists the common AI tells (not-X-but-Y, staged openers, forced triads, sales words, one-line closers), and a coordinator's message that shows one is sent back once to be rewritten.

- [#841](https://github.com/handlemotion/dorks/pull/841) [`52bf1cc`](https://github.com/handlemotion/dorks/commit/52bf1ccc9a49ccbada0e9603b5ce293611eb5de3) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork can describe a screenshot it took or an image it opened this turn without being sent back: what it says the image shows counts as seen.

- [#837](https://github.com/handlemotion/dorks/pull/837) [`9c64127`](https://github.com/handlemotion/dorks/commit/9c641278490cd7f85d2c56b807e5adbe2b5c1aa3) Thanks [@handlemotion](https://github.com/handlemotion)! - A dork can state what Dorks records about a worker (its state, how long since it was active, its live PR state) without being sent back: only the worker's own final answer counts as an unverified claim.

- [#865](https://github.com/handlemotion/dorks/pull/865) [`a4cb157`](https://github.com/handlemotion/dorks/commit/a4cb157624013ba31c5613f43831d22aa45a708b) Thanks [@handlemotion](https://github.com/handlemotion)! - Pi dorks see the images you attach: each reaches the model as an image, resized to fit, instead of a line of text.

- [#864](https://github.com/handlemotion/dorks/pull/864) [`ac2bd15`](https://github.com/handlemotion/dorks/commit/ac2bd15c3d849d8ce2efe0ccd0a0a160545f8d98) Thanks [@handlemotion](https://github.com/handlemotion)! - Pi dorks hold their replies to the same texting budget and voice as other dorks: a reply that is too long or reads as AI-written is sent back once to be rewritten, and only the rewrite is shown. Pi's own failures are reported to Sentry, and each turn's token use and cost is recorded.

- [#849](https://github.com/handlemotion/dorks/pull/849) [`8857b45`](https://github.com/handlemotion/dorks/commit/8857b45f4a5841b100ae8442419c2625cc4a611f) Thanks [@handlemotion](https://github.com/handlemotion)! - A sent message's row in the transcript carries the id its client sent it with, so the client swaps its optimistic message for it without drawing it again.

- [#852](https://github.com/handlemotion/dorks/pull/852) [`810c608`](https://github.com/handlemotion/dorks/commit/810c608565b8900bab0b8dd989b7010ef9aea50b) Thanks [@handlemotion](https://github.com/handlemotion)! - The ship card shows what shipped: after a merged PR goes live, the agent's screenshot of the live page appears under its verify note, and opens in the image viewer.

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
