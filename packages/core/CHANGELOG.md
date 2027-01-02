# @dorks/core

## 0.4.1

### Patch Changes

- **Workers no longer fall asleep in the middle of a task**

  A message to a sleeping worker could start its work while Dorks still counted it as idle, so it went back to sleep about five minutes later with the task unfinished. It now stays awake until its turn ends. ([#1236](https://github.com/handlemotion/dorks/pull/1236))

- Updated dependencies [[`6790666`](https://github.com/handlemotion/dorks/commit/67906669186bd70d93efeb85aa2659fa8af64ac3), [`744f7d9`](https://github.com/handlemotion/dorks/commit/744f7d99b8e244f00ee9792da4b56f90f0776c39), [`6d928dc`](https://github.com/handlemotion/dorks/commit/6d928dc06a1ba0575924676b66139dd68fdb3d4f), [`44536c0`](https://github.com/handlemotion/dorks/commit/44536c00b162cb83c5b0bb42a76ba7b5313ab1ec)]:
  - @dorks/shared@0.14.0

## 0.4.0

### Minor Changes

- **Linux workers build iPhone apps directly on Run Cloud** <!-- headline: Cloud iPhone builds -->

  Workers on Linux can now compile and rebundle iPhone simulator apps on Run Cloud without a macOS CI workflow or an EAS build profile. JavaScript edits reuse the previous native build so simulator previews start faster, and machine setup agents now prepare mobile apps out of the box. ([#1219](https://github.com/handlemotion/dorks/pull/1219))

### Patch Changes

- Updated dependencies [[`e046e44`](https://github.com/handlemotion/dorks/commit/e046e4476d5f603c04a161ddd7fc1d541681e87d)]:
  - @dorks/shared@0.13.1

## 0.3.8

### Patch Changes

- Updated dependencies [[`0be6ac4`](https://github.com/handlemotion/dorks/commit/0be6ac4b0d7bc3e533112267cde75f1479a622a2)]:
  - @dorks/shared@0.13.0

## 0.3.7

### Patch Changes

- **Cloud workers start sooner**

  New cloud workers no longer wait for large tools to download before they connect, and Antigravity loads while your repository is being fetched. Machines rebuilt after this update also leave out about 700 MB of unused files. ([#1112](https://github.com/handlemotion/dorks/pull/1112))

## 0.3.6

### Patch Changes

- **Older workers run the newest Claude models after they wake**

  A worker made before a model update upgrades its Claude Code the next time it wakes, so it runs the same Opus and Sonnet as a new worker and its composer names that version. ([#1085](https://github.com/handlemotion/dorks/pull/1085))

## 0.3.5

### Patch Changes

- Updated dependencies [[`a1ccd16`](https://github.com/handlemotion/dorks/commit/a1ccd16bdc465c754279b42dc14d563e21f0eab4)]:
  - @dorks/shared@0.12.4

## 0.3.4

### Patch Changes

- Updated dependencies [[`a9da4c0`](https://github.com/handlemotion/dorks/commit/a9da4c0ef3b36de93e97861ec162ccaceea5b2c8)]:
  - @dorks/shared@0.12.3

## 0.3.3

### Patch Changes

- Updated dependencies [[`8336a0a`](https://github.com/handlemotion/dorks/commit/8336a0a00812938a6541c85ff3ebfdd176fec027), [`19bbc30`](https://github.com/handlemotion/dorks/commit/19bbc30e69aa02d00e6ae70bc783909ca64a8752)]:
  - @dorks/shared@0.12.2

## 0.3.2

### Patch Changes

- Updated dependencies [[`36b391e`](https://github.com/handlemotion/dorks/commit/36b391e31f2c11e218594aa5a806946f8bf2d3c3)]:
  - @dorks/shared@0.12.1

## 0.3.1

### Patch Changes

- **A worker whose turn dies restarts it, or says why it stopped**

  A worker that ran out of memory or lost its agent in the middle of a turn used to show as sleeping, with no message and no report to its coordinator. It now restarts the agent and carries on, up to twice. If that fails, the chat, the sidebar and the coordinator's report give the reason, such as "ran out of memory during a typecheck", and the next message starts it again. ([#1005](https://github.com/handlemotion/dorks/pull/1005))

- Updated dependencies [[`c1729b0`](https://github.com/handlemotion/dorks/commit/c1729b062e75e58995d658b0023b1daf805fefb8), [`373cca2`](https://github.com/handlemotion/dorks/commit/373cca2d8a60948a6ec2a50fa8ff042112453b98), [`106835b`](https://github.com/handlemotion/dorks/commit/106835b87e95817ad47796187cc15700c93046ee)]:
  - @dorks/shared@0.12.0

## 0.3.0

### Minor Changes

- **Workers move to a bigger machine when memory runs short**

  A worker on a small build could run out of memory during an install or a test run and lose its turn. Its machine now grows one size when memory runs short, the chat shows "Growing this machine to 8 GB…" while the turn waits and then carries on, and each build has a Grow on Demand switch with a Largest Size under Machine. ([#987](https://github.com/handlemotion/dorks/pull/987))

### Patch Changes

- Updated dependencies [[`3606e4a`](https://github.com/handlemotion/dorks/commit/3606e4a53ca2482f353289d41fac024f19368f24), [`314abcf`](https://github.com/handlemotion/dorks/commit/314abcf798fe7bf722e7fb4baa7e99286c46150a), [`862c331`](https://github.com/handlemotion/dorks/commit/862c331f7a518236207cccb9e131a2fb1b00c855)]:
  - @dorks/shared@0.11.0

## 0.2.15

### Patch Changes

- Updated dependencies [[`4654b50`](https://github.com/handlemotion/dorks/commit/4654b50ca3ac1ad5c499087c1d4b3ce3f5ad2ba9), [`41509f2`](https://github.com/handlemotion/dorks/commit/41509f2f911a6519518831dc30f78f4494919564), [`534c56d`](https://github.com/handlemotion/dorks/commit/534c56d48d592ca2bdaef320b1099e1128c0babb)]:
  - @dorks/shared@0.10.1

## 0.2.14

### Patch Changes

- **See how many tokens each turn used**

  A finished turn shows its token count next to "Worked for", and hovering it splits that into new, cached and output tokens with the price at API rates. This works for Claude Code workers and Pi dorks, and a worker's report to its coordinator says what its turn used. ([#935](https://github.com/handlemotion/dorks/pull/935))

- Updated dependencies [[`477a2c7`](https://github.com/handlemotion/dorks/commit/477a2c7ffddfbf12216da01a39a698505b6cad54), [`16d81b7`](https://github.com/handlemotion/dorks/commit/16d81b7dede9164044f23ea0f46a650597bedf1d), [`797e2c0`](https://github.com/handlemotion/dorks/commit/797e2c0d357ca8157c14865b107ec488c87a0885), [`45fd40d`](https://github.com/handlemotion/dorks/commit/45fd40d99f54c2a19c79b2e70b4819add55a78f1), [`914ade0`](https://github.com/handlemotion/dorks/commit/914ade0b60da43ba922fd8334c2213b81efdb9ca)]:
  - @dorks/shared@0.10.0

## 0.2.13

### Patch Changes

- Updated dependencies [[`79c61cb`](https://github.com/handlemotion/dorks/commit/79c61cbe4b6ac1d9fb7a63e0f41e35d6eb4f5191), [`c19168c`](https://github.com/handlemotion/dorks/commit/c19168cfb63d361a38b99d2889caf32acad2eb83)]:
  - @dorks/shared@0.9.2

## 0.2.12

### Patch Changes

- Updated dependencies [[`df68a56`](https://github.com/handlemotion/dorks/commit/df68a563bc32593311ee453dd571cff15397a386), [`81a4010`](https://github.com/handlemotion/dorks/commit/81a4010f20a7ca63532a40d26eb2b05debbd2dd6)]:
  - @dorks/shared@0.9.1

## 0.2.11

### Patch Changes

- Updated dependencies [[`6f3d226`](https://github.com/handlemotion/dorks/commit/6f3d226db63f7aad4fa3492102ca53c01cf2722b), [`fba80c1`](https://github.com/handlemotion/dorks/commit/fba80c1c22cd58b1743db75565033c5661e107ee), [`a8c847d`](https://github.com/handlemotion/dorks/commit/a8c847d8345597fdea120ec083f00888d190adb7), [`52bf1cc`](https://github.com/handlemotion/dorks/commit/52bf1ccc9a49ccbada0e9603b5ce293611eb5de3), [`9c64127`](https://github.com/handlemotion/dorks/commit/9c641278490cd7f85d2c56b807e5adbe2b5c1aa3), [`38947c6`](https://github.com/handlemotion/dorks/commit/38947c6bbf83049c27730995d03828a86a62fe23), [`838729c`](https://github.com/handlemotion/dorks/commit/838729cad9e014a3722770190dd2b33329661f04), [`a4cb157`](https://github.com/handlemotion/dorks/commit/a4cb157624013ba31c5613f43831d22aa45a708b), [`ac2bd15`](https://github.com/handlemotion/dorks/commit/ac2bd15c3d849d8ce2efe0ccd0a0a160545f8d98), [`91aaaf2`](https://github.com/handlemotion/dorks/commit/91aaaf2515cef74f5b9dfcd20d890caff2015aeb), [`8857b45`](https://github.com/handlemotion/dorks/commit/8857b45f4a5841b100ae8442419c2625cc4a611f), [`810c608`](https://github.com/handlemotion/dorks/commit/810c608565b8900bab0b8dd989b7010ef9aea50b)]:
  - @dorks/shared@0.9.0

## 0.2.10

### Patch Changes

- Updated dependencies [[`225e56b`](https://github.com/handlemotion/dorks/commit/225e56b66507ab10a300c4489c9038da3f25af2e)]:
  - @dorks/shared@0.8.0

## 0.2.9

### Patch Changes

- Updated dependencies [[`6c4ac27`](https://github.com/handlemotion/dorks/commit/6c4ac274b8d892ec40666e6c2dca4f939ef5ecfc), [`7865a2d`](https://github.com/handlemotion/dorks/commit/7865a2d1d27fc715241dac250b78b847e06ea0a1), [`d975fec`](https://github.com/handlemotion/dorks/commit/d975fec6ec3a812a2459ee06b044ac6e6cc05417), [`b484186`](https://github.com/handlemotion/dorks/commit/b484186cef748ed06e4c58b472dc744323f1661c), [`1325007`](https://github.com/handlemotion/dorks/commit/1325007184af6f3aef8853997eeda51b82ef837e), [`8ec387f`](https://github.com/handlemotion/dorks/commit/8ec387f6fcbe3149eebb9dd40469ead8befcaed0), [`2eee14e`](https://github.com/handlemotion/dorks/commit/2eee14e58ad250598498dd4ddb4b22c03ad278fb), [`8e5ab32`](https://github.com/handlemotion/dorks/commit/8e5ab3265f1ebaa2d9b1ed196dfc057f0b54b48f), [`7ee04ad`](https://github.com/handlemotion/dorks/commit/7ee04ad11e21f661bf2d3e42f39d096699be5502), [`f7222f8`](https://github.com/handlemotion/dorks/commit/f7222f85dadeea0bd46bd7e77db8a42a218efd13), [`c5f0e60`](https://github.com/handlemotion/dorks/commit/c5f0e60a4cf2c209e3e3ef40453935c75cbdc015)]:
  - @dorks/shared@0.7.0

## 0.2.8

### Patch Changes

- Updated dependencies [[`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc)]:
  - @dorks/shared@0.6.0

## 0.2.7

### Patch Changes

- Updated dependencies [[`0ca537f`](https://github.com/handlemotion/dorks/commit/0ca537fca3d7a6e9b88c761fa11f9bbd10cc31ed)]:
  - @dorks/shared@0.5.1

## 0.2.6

### Patch Changes

- Updated dependencies [[`88117d8`](https://github.com/handlemotion/dorks/commit/88117d81044360594e33d2b12db99714f77a6f27)]:
  - @dorks/shared@0.5.0

## 0.2.5

### Patch Changes

- Updated dependencies [[`0c8169d`](https://github.com/handlemotion/dorks/commit/0c8169d8e853d2103793af9b8cffb9b75298792b)]:
  - @dorks/shared@0.4.1

## 0.2.4

### Patch Changes

- Updated dependencies [[`1d23c97`](https://github.com/handlemotion/dorks/commit/1d23c97e3a9a3dec570f20a876574e2e7763b84e)]:
  - @dorks/shared@0.4.0

## 0.2.3

### Patch Changes

- Updated dependencies [[`2a2cdb9`](https://github.com/handlemotion/dorks/commit/2a2cdb92ed595f9fca43b1a45892510d14c4c6a2), [`45f8cd6`](https://github.com/handlemotion/dorks/commit/45f8cd6955589c20c8e3bd50d50fc486555a98ba)]:
  - @dorks/shared@0.3.2

## 0.2.2

### Patch Changes

- [#720](https://github.com/handlemotion/dorks/pull/720) [`26949c2`](https://github.com/handlemotion/dorks/commit/26949c2d682719041d60ddfe852dfa7f649262ab) Thanks [@handlemotion](https://github.com/handlemotion)! - Give Boat sessions a 30-minute auto-stop deadline and renew it while the agent is working. Retry failed idle pauses and keep automatic bridge recovery from waking a stopped machine.
- Updated dependencies [[`4e02eae`](https://github.com/handlemotion/dorks/commit/4e02eae751c2bb5f8aaf8ad42d0a06c2babd818e)]:
  - @dorks/shared@0.3.1

## 0.2.1

### Patch Changes

- [#572](https://github.com/handlemotion/dorks/pull/572) [`4e36a41`](https://github.com/handlemotion/dorks/commit/4e36a41151e402fcfe7d702d34a2476abad97e47) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Allow the Boat snapshot driver to read sandbox files directly.

- [#562](https://github.com/handlemotion/dorks/pull/562) [`6b9859a`](https://github.com/handlemotion/dorks/commit/6b9859a4fdc781ba3d93d935fcef530a4b076265) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Keep cloud workspaces recoverable when startup fails and wake Boat sandboxes sooner when a message arrives during sleep.
- Updated dependencies [[`397688f`](https://github.com/handlemotion/dorks/commit/397688f18facd3e0e42849b97110b9129317ec02)]:
  - @dorks/shared@0.3.0

## 0.2.0

### Minor Changes

- [#463](https://github.com/handlemotion/dorks/pull/463) [`4f09092`](https://github.com/handlemotion/dorks/commit/4f090926b17dcb22a563d0926a5c94ca2a4a6239) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Adds the modules the Dorks Cloud Worker shares with the server: `snapshot`, `boatSnapshots`, `skillRepo`, `skillSource`, `sentry`, `sentryWatch` and `github`. Removes the root entry (import a module, like `@dorks/core/boat`), `aad` and `unconfiguredBox`.

## 0.1.1

### Patch Changes

- [#270](https://github.com/handlemotion/dorks/pull/270) [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad) Thanks [@handlemotion](https://github.com/handlemotion)! - First npm release: `@dorks/core` (the server's runtime-neutral lifecycle reducer, Boat driver, secret envelopes, bridge auth, schedules, stream normalizer and notification renderer, moved out of `apps/server`) and `@dorks/shared`, built to `dist/` and checked to run on Cloudflare Workers.
- Updated dependencies [[`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620), [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011), [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad)]:
  - @dorks/shared@0.2.0
