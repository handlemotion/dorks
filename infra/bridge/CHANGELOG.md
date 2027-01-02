# @dorks/bridge

## 0.2.14

### Patch Changes

- **Workers open other workers themselves instead of offloading**

  When a request belongs in another repository or on your computer, workers now start the right worker themselves with `dork_create` instead of telling you to open one. A Stop check catches replies that offload worker creation back to you. ([#1239](https://github.com/handlemotion/dorks/pull/1239))

- Updated dependencies [[`6790666`](https://github.com/handlemotion/dorks/commit/67906669186bd70d93efeb85aa2659fa8af64ac3), [`744f7d9`](https://github.com/handlemotion/dorks/commit/744f7d99b8e244f00ee9792da4b56f90f0776c39), [`6d928dc`](https://github.com/handlemotion/dorks/commit/6d928dc06a1ba0575924676b66139dd68fdb3d4f), [`44536c0`](https://github.com/handlemotion/dorks/commit/44536c00b162cb83c5b0bb42a76ba7b5313ab1ec), [`916f265`](https://github.com/handlemotion/dorks/commit/916f265ec1e4ab8d0ea3675806b8223d10795c8d)]:
  - @dorks/shared@0.14.0
  - @dorks/core@0.4.1

## 0.2.13

### Patch Changes

- Updated dependencies [[`c7b22a0`](https://github.com/handlemotion/dorks/commit/c7b22a0c4e9141e227f61e798cdeab263c2bf2ea), [`e046e44`](https://github.com/handlemotion/dorks/commit/e046e4476d5f603c04a161ddd7fc1d541681e87d)]:
  - @dorks/core@0.4.0
  - @dorks/shared@0.13.1

## 0.2.12

### Patch Changes

- Updated dependencies [[`0be6ac4`](https://github.com/handlemotion/dorks/commit/0be6ac4b0d7bc3e533112267cde75f1479a622a2)]:
  - @dorks/shared@0.13.0
  - @dorks/core@0.3.8

## 0.2.11

### Patch Changes

- **Faster worker turns without long package manager waits**

  Workers no longer hang on Corepack download prompts or trigger full pnpm installs before running scripts, and tool hooks now run through a lightweight shim instead of loading the full bridge bundle on every call. Build images also finish warming Vite dependencies before shutting down, so dev servers and screenshots load right away. ([#1120](https://github.com/handlemotion/dorks/pull/1120))

- Updated dependencies [[`d243be6`](https://github.com/handlemotion/dorks/commit/d243be6d9109632a0f6567e5da24eb43d66295f5)]:
  - @dorks/core@0.3.7

## 0.2.10

### Patch Changes

- Updated dependencies [[`0cbe804`](https://github.com/handlemotion/dorks/commit/0cbe804f1e7f76869dcc658623d4950601be2488)]:
  - @dorks/core@0.3.6

## 0.2.9

### Patch Changes

- Updated dependencies [[`a1ccd16`](https://github.com/handlemotion/dorks/commit/a1ccd16bdc465c754279b42dc14d563e21f0eab4)]:
  - @dorks/shared@0.12.4
  - @dorks/core@0.3.5

## 0.2.8

### Patch Changes

- Updated dependencies [[`a9da4c0`](https://github.com/handlemotion/dorks/commit/a9da4c0ef3b36de93e97861ec162ccaceea5b2c8)]:
  - @dorks/shared@0.12.3
  - @dorks/core@0.3.4

## 0.2.7

### Patch Changes

- **Idle workers no longer grow to a larger machine**

  Workers only ask to grow while a turn is running, and the memory watcher keeps host swap in the calculation when user.slice still has headroom so background filesystem hydration on a 4 GB box does not trigger a resize to 8 GB. ([#1064](https://github.com/handlemotion/dorks/pull/1064))

## 0.2.6

### Patch Changes

- **Antigravity workers finish steered turns and send a final reply**

  Messaging an Antigravity worker while it is working used to end its turn ten seconds later without an answer. Steered turns now run until they finish, and a turn that stops silently right after a tool call gets one prompt to finish and reply. ([#1049](https://github.com/handlemotion/dorks/pull/1049))

## 0.2.5

### Patch Changes

- Updated dependencies [[`8336a0a`](https://github.com/handlemotion/dorks/commit/8336a0a00812938a6541c85ff3ebfdd176fec027), [`19bbc30`](https://github.com/handlemotion/dorks/commit/19bbc30e69aa02d00e6ae70bc783909ca64a8752)]:
  - @dorks/shared@0.12.2
  - @dorks/core@0.3.3

## 0.2.4

### Patch Changes

- **Subagents stop showing as running after they end**

  A subagent cut off by a Stop or a restart used to stay in the chat as running, with its timer still counting. It now ends with its turn or its agent, so the status line lists only subagents that are really at work. ([#1006](https://github.com/handlemotion/dorks/pull/1006))

- Updated dependencies [[`36b391e`](https://github.com/handlemotion/dorks/commit/36b391e31f2c11e218594aa5a806946f8bf2d3c3)]:
  - @dorks/shared@0.12.1
  - @dorks/core@0.3.2

## 0.2.3

### Patch Changes

- Updated dependencies [[`c1729b0`](https://github.com/handlemotion/dorks/commit/c1729b062e75e58995d658b0023b1daf805fefb8), [`373cca2`](https://github.com/handlemotion/dorks/commit/373cca2d8a60948a6ec2a50fa8ff042112453b98), [`106835b`](https://github.com/handlemotion/dorks/commit/106835b87e95817ad47796187cc15700c93046ee)]:
  - @dorks/core@0.3.1
  - @dorks/shared@0.12.0

## 0.2.2

### Patch Changes

- Updated dependencies [[`3606e4a`](https://github.com/handlemotion/dorks/commit/3606e4a53ca2482f353289d41fac024f19368f24), [`314abcf`](https://github.com/handlemotion/dorks/commit/314abcf798fe7bf722e7fb4baa7e99286c46150a), [`862c331`](https://github.com/handlemotion/dorks/commit/862c331f7a518236207cccb9e131a2fb1b00c855)]:
  - @dorks/shared@0.11.0
  - @dorks/core@0.3.0

## 0.2.1

### Patch Changes

- **Coordinators start a new worker for each new task**

  A coordinator now gives new work to a fresh worker instead of piling it onto one that has already run long, and keeps follow-ups on the same task with the worker that has them. A fresh worker starts with a small conversation, so each step costs far less of your usage. ([#962](https://github.com/handlemotion/dorks/pull/962))

- **Search helpers run on Haiku, editing helpers on Sonnet**

  When a worker hands a search or read-only job to a helper agent, that helper now runs on Haiku, and planning helpers on Sonnet. Helpers that edit use Sonnet when the worker runs on Opus or Fable. Search work costs about a fifth of what it did on Opus. ([#961](https://github.com/handlemotion/dorks/pull/961))

- **Workers default to medium effort and Sonnet helpers**

  New model guides now give Opus, Sol and Neon medium effort, with high kept for hard or vague tasks, and a worker's picker lists medium first. When a worker runs on Opus or Fable, the helper agents it starts run on Sonnet. Both cut how fast Claude and Antigravity limits run out. ([#958](https://github.com/handlemotion/dorks/pull/958))

- **iOS simulators for Linux workers now run on Run Cloud**

  Linux workers lease their iPhone or iPad simulator from your Run Cloud account instead of Limrun. It costs $0.02 an active minute, with $15 a month free once a card is on file. Paste a Run Cloud API key under Settings, Connections, iOS Simulators. If you saved a Limrun key, connect again. ([#963](https://github.com/handlemotion/dorks/pull/963))

- **Workers record every time a check sends them back**

  Each time the end-of-turn checks send a worker back, the box now writes one line with the check's name. That lets us count which checks cost the most usage and make those cheaper first. ([#959](https://github.com/handlemotion/dorks/pull/959))

- Updated dependencies [[`4654b50`](https://github.com/handlemotion/dorks/commit/4654b50ca3ac1ad5c499087c1d4b3ce3f5ad2ba9), [`41509f2`](https://github.com/handlemotion/dorks/commit/41509f2f911a6519518831dc30f78f4494919564), [`534c56d`](https://github.com/handlemotion/dorks/commit/534c56d48d592ca2bdaef320b1099e1128c0babb)]:
  - @dorks/shared@0.10.1
  - @dorks/core@0.2.15

## 0.2.0

### Minor Changes

- **Linux workers can try your iOS app on a simulator**

  Connect a Limrun key in Settings, Connections and a Linux worker can borrow an iPhone simulator to install a build, tap through it and take screenshots. The usage menu shows the minutes your Mac workers and simulators used this month and what they cost. ([#954](https://github.com/handlemotion/dorks/pull/954))

- **Workers can run on a Mac with Xcode**

  New session now offers Linux, Mac and Local. A Mac worker gets a macOS machine with Xcode on your own Namespace account, which you connect in Settings, Connections, and you can watch it on the Computer tab. ([#954](https://github.com/handlemotion/dorks/pull/954))

### Patch Changes

- **Antigravity dorks spend less of your Gemini and Claude quota**

  Naming a new chat and shortening a long answer now run on the lightest Gemini model at its lowest thinking level. They used to run on the model you picked for the dork. ([#933](https://github.com/handlemotion/dorks/pull/933))

- **Workers keep long command output out of their context**

  When a command prints more than 12,000 characters, a worker now sees the first 2 KB and reads the rest from a file as needed, so its later calls don't re-read the whole log. A task that reads twenty large files used about 64% less Claude usage in our benchmark. ([#947](https://github.com/handlemotion/dorks/pull/947))

- **New workers start with a shorter prompt**

  Each new worker now sends about 2,600 fewer tokens before it does any work. Dorks states each rule once and shows only the first 250 characters of each skill's description, which leaves more of your Claude usage for the work itself. ([#945](https://github.com/handlemotion/dorks/pull/945))

- **See how many tokens each turn used**

  A finished turn shows its token count next to "Worked for", and hovering it splits that into new, cached and output tokens with the price at API rates. This works for Claude Code workers and Pi dorks, and a worker's report to its coordinator says what its turn used. ([#935](https://github.com/handlemotion/dorks/pull/935))

- Updated dependencies [[`477a2c7`](https://github.com/handlemotion/dorks/commit/477a2c7ffddfbf12216da01a39a698505b6cad54), [`16d81b7`](https://github.com/handlemotion/dorks/commit/16d81b7dede9164044f23ea0f46a650597bedf1d), [`797e2c0`](https://github.com/handlemotion/dorks/commit/797e2c0d357ca8157c14865b107ec488c87a0885), [`45fd40d`](https://github.com/handlemotion/dorks/commit/45fd40d99f54c2a19c79b2e70b4819add55a78f1), [`914ade0`](https://github.com/handlemotion/dorks/commit/914ade0b60da43ba922fd8334c2213b81efdb9ca)]:
  - @dorks/shared@0.10.0
  - @dorks/core@0.2.14

## 0.1.16

### Patch Changes

- Updated dependencies [[`79c61cb`](https://github.com/handlemotion/dorks/commit/79c61cbe4b6ac1d9fb7a63e0f41e35d6eb4f5191), [`c19168c`](https://github.com/handlemotion/dorks/commit/c19168cfb63d361a38b99d2889caf32acad2eb83)]:
  - @dorks/shared@0.9.2
  - @dorks/core@0.2.13

## 0.1.15

### Patch Changes

- [#882](https://github.com/handlemotion/dorks/pull/882) [`d22a9cb`](https://github.com/handlemotion/dorks/commit/d22a9cb78ccb39e9fa15b55421f42e60cb29be6e) Thanks [@handlemotion](https://github.com/handlemotion)! - The PR gate judges a new branch made from main beside another branch on its own diff from main, instead of as undoing the other branch's change.

- [#881](https://github.com/handlemotion/dorks/pull/881) [`b314c11`](https://github.com/handlemotion/dorks/commit/b314c11a4ac175c330c172ca51fb6f7b7b4af059) Thanks [@handlemotion](https://github.com/handlemotion)! - The PR-conflict check no longer counts a PR that already merged (for example with `gh stack merge`) as open, and only names conflicts in files the new branch itself changes.

## 0.1.14

### Patch Changes

- [#879](https://github.com/handlemotion/dorks/pull/879) [`df68a56`](https://github.com/handlemotion/dorks/commit/df68a563bc32593311ee453dd571cff15397a386) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks just do the obvious next step (fixing a bug they found, retrying, putting a worker on an obvious fix, going with their own pick on a minor choice) and tell you, instead of asking. They still ask before spending money, anything irreversible, outward-facing actions you have not approved, or a real product choice, and a coordinator message that ends on "Want me to…?" about a step it could take itself is sent back once.

- [#880](https://github.com/handlemotion/dorks/pull/880) [`b3af3ab`](https://github.com/handlemotion/dorks/commit/b3af3aba12cd066a36e20635c1e1e0628dbaaa78) Thanks [@handlemotion](https://github.com/handlemotion)! - The PR gate no longer asks for a screenshot or web preview of a screen that only renders in a native app (Swift, Kotlin, or a React Native or Expo app with no web target), which this box cannot run: it asks for the behavior behind it instead.
- Updated dependencies [[`df68a56`](https://github.com/handlemotion/dorks/commit/df68a563bc32593311ee453dd571cff15397a386), [`81a4010`](https://github.com/handlemotion/dorks/commit/81a4010f20a7ca63532a40d26eb2b05debbd2dd6)]:
  - @dorks/shared@0.9.1
  - @dorks/core@0.2.12

## 0.1.13

### Patch Changes

- [#845](https://github.com/handlemotion/dorks/pull/845) [`fba80c1`](https://github.com/handlemotion/dorks/commit/fba80c1c22cd58b1743db75565033c5661e107ee) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks show work as pictures. Workers add a screenshot of anything visible they changed or shipped to their report, and a coordinator forwards it to you as its own message instead of dropping it. `ship_verify` screenshots the live page it checked.

- [#842](https://github.com/handlemotion/dorks/pull/842) [`a8c847d`](https://github.com/handlemotion/dorks/commit/a8c847d8345597fdea120ec083f00888d190adb7) Thanks [@handlemotion](https://github.com/handlemotion)! - Dorks text more like a person: every dork, on any runtime, follows one set of texting rules that now also lists the common AI tells (not-X-but-Y, staged openers, forced triads, sales words, one-line closers), and a coordinator's message that shows one is sent back once to be rewritten.

- [#865](https://github.com/handlemotion/dorks/pull/865) [`a4cb157`](https://github.com/handlemotion/dorks/commit/a4cb157624013ba31c5613f43831d22aa45a708b) Thanks [@handlemotion](https://github.com/handlemotion)! - Pi dorks see the images you attach: each reaches the model as an image, resized to fit, instead of a line of text.

- [#864](https://github.com/handlemotion/dorks/pull/864) [`ac2bd15`](https://github.com/handlemotion/dorks/commit/ac2bd15c3d849d8ce2efe0ccd0a0a160545f8d98) Thanks [@handlemotion](https://github.com/handlemotion)! - Pi dorks hold their replies to the same texting budget and voice as other dorks: a reply that is too long or reads as AI-written is sent back once to be rewritten, and only the rewrite is shown. Pi's own failures are reported to Sentry, and each turn's token use and cost is recorded.

- [#852](https://github.com/handlemotion/dorks/pull/852) [`810c608`](https://github.com/handlemotion/dorks/commit/810c608565b8900bab0b8dd989b7010ef9aea50b) Thanks [@handlemotion](https://github.com/handlemotion)! - The ship card shows what shipped: after a merged PR goes live, the agent's screenshot of the live page appears under its verify note, and opens in the image viewer.
- Updated dependencies [[`6f3d226`](https://github.com/handlemotion/dorks/commit/6f3d226db63f7aad4fa3492102ca53c01cf2722b), [`fba80c1`](https://github.com/handlemotion/dorks/commit/fba80c1c22cd58b1743db75565033c5661e107ee), [`a8c847d`](https://github.com/handlemotion/dorks/commit/a8c847d8345597fdea120ec083f00888d190adb7), [`52bf1cc`](https://github.com/handlemotion/dorks/commit/52bf1ccc9a49ccbada0e9603b5ce293611eb5de3), [`9c64127`](https://github.com/handlemotion/dorks/commit/9c641278490cd7f85d2c56b807e5adbe2b5c1aa3), [`38947c6`](https://github.com/handlemotion/dorks/commit/38947c6bbf83049c27730995d03828a86a62fe23), [`838729c`](https://github.com/handlemotion/dorks/commit/838729cad9e014a3722770190dd2b33329661f04), [`a4cb157`](https://github.com/handlemotion/dorks/commit/a4cb157624013ba31c5613f43831d22aa45a708b), [`ac2bd15`](https://github.com/handlemotion/dorks/commit/ac2bd15c3d849d8ce2efe0ccd0a0a160545f8d98), [`91aaaf2`](https://github.com/handlemotion/dorks/commit/91aaaf2515cef74f5b9dfcd20d890caff2015aeb), [`8857b45`](https://github.com/handlemotion/dorks/commit/8857b45f4a5841b100ae8442419c2625cc4a611f), [`810c608`](https://github.com/handlemotion/dorks/commit/810c608565b8900bab0b8dd989b7010ef9aea50b)]:
  - @dorks/shared@0.9.0
  - @dorks/core@0.2.11

## 0.1.12

### Patch Changes

- Updated dependencies [[`225e56b`](https://github.com/handlemotion/dorks/commit/225e56b66507ab10a300c4489c9038da3f25af2e)]:
  - @dorks/shared@0.8.0
  - @dorks/core@0.2.10

## 0.1.11

### Patch Changes

- Updated dependencies [[`6c4ac27`](https://github.com/handlemotion/dorks/commit/6c4ac274b8d892ec40666e6c2dca4f939ef5ecfc), [`7865a2d`](https://github.com/handlemotion/dorks/commit/7865a2d1d27fc715241dac250b78b847e06ea0a1), [`d975fec`](https://github.com/handlemotion/dorks/commit/d975fec6ec3a812a2459ee06b044ac6e6cc05417), [`b484186`](https://github.com/handlemotion/dorks/commit/b484186cef748ed06e4c58b472dc744323f1661c), [`1325007`](https://github.com/handlemotion/dorks/commit/1325007184af6f3aef8853997eeda51b82ef837e), [`8ec387f`](https://github.com/handlemotion/dorks/commit/8ec387f6fcbe3149eebb9dd40469ead8befcaed0), [`2eee14e`](https://github.com/handlemotion/dorks/commit/2eee14e58ad250598498dd4ddb4b22c03ad278fb), [`8e5ab32`](https://github.com/handlemotion/dorks/commit/8e5ab3265f1ebaa2d9b1ed196dfc057f0b54b48f), [`7ee04ad`](https://github.com/handlemotion/dorks/commit/7ee04ad11e21f661bf2d3e42f39d096699be5502), [`f7222f8`](https://github.com/handlemotion/dorks/commit/f7222f85dadeea0bd46bd7e77db8a42a218efd13), [`c5f0e60`](https://github.com/handlemotion/dorks/commit/c5f0e60a4cf2c209e3e3ef40453935c75cbdc015)]:
  - @dorks/shared@0.7.0
  - @dorks/core@0.2.9

## 0.1.10

### Patch Changes

- Updated dependencies [[`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc)]:
  - @dorks/shared@0.6.0
  - @dorks/core@0.2.8

## 0.1.9

### Patch Changes

- Updated dependencies [[`0ca537f`](https://github.com/handlemotion/dorks/commit/0ca537fca3d7a6e9b88c761fa11f9bbd10cc31ed)]:
  - @dorks/shared@0.5.1
  - @dorks/core@0.2.7

## 0.1.8

### Patch Changes

- Updated dependencies [[`88117d8`](https://github.com/handlemotion/dorks/commit/88117d81044360594e33d2b12db99714f77a6f27)]:
  - @dorks/shared@0.5.0
  - @dorks/core@0.2.6

## 0.1.7

### Patch Changes

- Updated dependencies [[`0c8169d`](https://github.com/handlemotion/dorks/commit/0c8169d8e853d2103793af9b8cffb9b75298792b)]:
  - @dorks/shared@0.4.1
  - @dorks/core@0.2.5

## 0.1.6

### Patch Changes

- Updated dependencies [[`1d23c97`](https://github.com/handlemotion/dorks/commit/1d23c97e3a9a3dec570f20a876574e2e7763b84e)]:
  - @dorks/shared@0.4.0
  - @dorks/core@0.2.4

## 0.1.5

### Patch Changes

- Updated dependencies [[`2a2cdb9`](https://github.com/handlemotion/dorks/commit/2a2cdb92ed595f9fca43b1a45892510d14c4c6a2), [`45f8cd6`](https://github.com/handlemotion/dorks/commit/45f8cd6955589c20c8e3bd50d50fc486555a98ba)]:
  - @dorks/shared@0.3.2
  - @dorks/core@0.2.3

## 0.1.4

### Patch Changes

- [#720](https://github.com/handlemotion/dorks/pull/720) [`26949c2`](https://github.com/handlemotion/dorks/commit/26949c2d682719041d60ddfe852dfa7f649262ab) Thanks [@handlemotion](https://github.com/handlemotion)! - Give Boat sessions a 30-minute auto-stop deadline and renew it while the agent is working. Retry failed idle pauses and keep automatic bridge recovery from waking a stopped machine.
- Updated dependencies [[`26949c2`](https://github.com/handlemotion/dorks/commit/26949c2d682719041d60ddfe852dfa7f649262ab), [`4e02eae`](https://github.com/handlemotion/dorks/commit/4e02eae751c2bb5f8aaf8ad42d0a06c2babd818e)]:
  - @dorks/core@0.2.2
  - @dorks/shared@0.3.1

## 0.1.3

### Patch Changes

- Updated dependencies [[`397688f`](https://github.com/handlemotion/dorks/commit/397688f18facd3e0e42849b97110b9129317ec02), [`4e36a41`](https://github.com/handlemotion/dorks/commit/4e36a41151e402fcfe7d702d34a2476abad97e47), [`6b9859a`](https://github.com/handlemotion/dorks/commit/6b9859a4fdc781ba3d93d935fcef530a4b076265)]:
  - @dorks/shared@0.3.0
  - @dorks/core@0.2.1

## 0.1.2

### Patch Changes

- Updated dependencies [[`4f09092`](https://github.com/handlemotion/dorks/commit/4f090926b17dcb22a563d0926a5c94ca2a4a6239)]:
  - @dorks/core@0.2.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620), [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011), [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad)]:
  - @dorks/shared@0.2.0
  - @dorks/core@0.1.1
