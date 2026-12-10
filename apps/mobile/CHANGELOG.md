# @dorks/mobile

## 0.3.1

### Patch Changes

- [#836](https://github.com/handlemotion/dorks/pull/836) [`af3fd45`](https://github.com/handlemotion/dorks/commit/af3fd45c0da081b795ba254a2c695699ea98ad0c) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone composer now rides the keyboard smoothly and stays visible, the thread no longer jumps or lags as the keyboard moves, and a native glass button appears to jump back to the latest message once you scroll more than a screen up. Buttons, the settings screen and Sign in with Apple use Apple's native controls.
- Updated dependencies [[`225e56b`](https://github.com/handlemotion/dorks/commit/225e56b66507ab10a300c4489c9038da3f25af2e)]:
  - @dorks/shared@0.8.0

## 0.3.0

### Minor Changes

- [#822](https://github.com/handlemotion/dorks/pull/822) [`bd54450`](https://github.com/handlemotion/dorks/commit/bd544507d0eefadb5808782e492a141cc88cdea5) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app opens straight into your primary dork, and the inbox lists dorks only. Bars are gone: Back, More and the dork's name float as glass buttons over the conversation, which scrolls under them, and the composer floats at the bottom. Tap the dork's name for its Details sheet, with the workers it started.

- [#830](https://github.com/handlemotion/dorks/pull/830) [`dc509f5`](https://github.com/handlemotion/dorks/commit/dc509f550b19e0c2cdc49e144448b0efc78b966e) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone composer is the system's own text field in a glass pill: one line that grows as you type, with no model picker (the dork picks its model). The round buttons and menus are SwiftUI's, with Liquid Glass on iOS 26 and the bordered style before it. The title pill shows only the dork's face and name, Details drops the status line, and no text is heavier than medium.

### Patch Changes

- [#824](https://github.com/handlemotion/dorks/pull/824) [`f39f6bd`](https://github.com/handlemotion/dorks/commit/f39f6bd02a527a8fc51956e2c27660e13b35a5d9) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app opens straight into your primary dork's thread, with no slide over the inbox. The inbox has no title or workspace line: your avatar at the top left switches workspace. Details, Settings, the welcome screen and email sign-in lose their headings and explainer lines, and empty states are one short line.
- Updated dependencies [[`6c4ac27`](https://github.com/handlemotion/dorks/commit/6c4ac274b8d892ec40666e6c2dca4f939ef5ecfc), [`7865a2d`](https://github.com/handlemotion/dorks/commit/7865a2d1d27fc715241dac250b78b847e06ea0a1), [`d975fec`](https://github.com/handlemotion/dorks/commit/d975fec6ec3a812a2459ee06b044ac6e6cc05417), [`b484186`](https://github.com/handlemotion/dorks/commit/b484186cef748ed06e4c58b472dc744323f1661c), [`1325007`](https://github.com/handlemotion/dorks/commit/1325007184af6f3aef8853997eeda51b82ef837e), [`8ec387f`](https://github.com/handlemotion/dorks/commit/8ec387f6fcbe3149eebb9dd40469ead8befcaed0), [`2eee14e`](https://github.com/handlemotion/dorks/commit/2eee14e58ad250598498dd4ddb4b22c03ad278fb), [`8e5ab32`](https://github.com/handlemotion/dorks/commit/8e5ab3265f1ebaa2d9b1ed196dfc057f0b54b48f), [`7ee04ad`](https://github.com/handlemotion/dorks/commit/7ee04ad11e21f661bf2d3e42f39d096699be5502), [`f7222f8`](https://github.com/handlemotion/dorks/commit/f7222f85dadeea0bd46bd7e77db8a42a218efd13), [`c5f0e60`](https://github.com/handlemotion/dorks/commit/c5f0e60a4cf2c209e3e3ef40453935c75cbdc015)]:
  - @dorks/shared@0.7.0

## 0.2.0

### Minor Changes

- [#802](https://github.com/handlemotion/dorks/pull/802) [`8214c6d`](https://github.com/handlemotion/dorks/commit/8214c6d38d558296b29395dd267a14b40531c20b) Thanks [@handlemotion](https://github.com/handlemotion)! - On iPhone, your dorks are a messaging inbox: each with its face, its name, the last thing it said (or what it's doing) and when, a blue dot when unread and Needs you when it waits on you. A dork's thread shows its face beside its name, and Send wears its colour.

### Patch Changes

- [#800](https://github.com/handlemotion/dorks/pull/800) [`9871fcf`](https://github.com/handlemotion/dorks/commit/9871fcf67f61b6b70b3433285bff0ec204032f3d) Thanks [@handlemotion](https://github.com/handlemotion)! - The iPhone app's icon and splash are the dork face, as on desktop.

- [#801](https://github.com/handlemotion/dorks/pull/801) [`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc) Thanks [@handlemotion](https://github.com/handlemotion)! - The dork face's drawing (colours, traits, codes and `faceDrawing`) is in @dorks/shared, so the iPhone app draws the same face as the desktop.
- Updated dependencies [[`0332a4a`](https://github.com/handlemotion/dorks/commit/0332a4a72b07b34f6027ff4ef7b0d762bc3bdabc)]:
  - @dorks/shared@0.6.0

## 0.1.10

### Patch Changes

- Updated dependencies [[`0ca537f`](https://github.com/handlemotion/dorks/commit/0ca537fca3d7a6e9b88c761fa11f9bbd10cc31ed)]:
  - @dorks/shared@0.5.1

## 0.1.9

### Patch Changes

- Updated dependencies [[`88117d8`](https://github.com/handlemotion/dorks/commit/88117d81044360594e33d2b12db99714f77a6f27)]:
  - @dorks/shared@0.5.0

## 0.1.8

### Patch Changes

- Updated dependencies [[`0c8169d`](https://github.com/handlemotion/dorks/commit/0c8169d8e853d2103793af9b8cffb9b75298792b)]:
  - @dorks/shared@0.4.1

## 0.1.7

### Patch Changes

- Updated dependencies [[`1d23c97`](https://github.com/handlemotion/dorks/commit/1d23c97e3a9a3dec570f20a876574e2e7763b84e)]:
  - @dorks/shared@0.4.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`2a2cdb9`](https://github.com/handlemotion/dorks/commit/2a2cdb92ed595f9fca43b1a45892510d14c4c6a2), [`45f8cd6`](https://github.com/handlemotion/dorks/commit/45f8cd6955589c20c8e3bd50d50fc486555a98ba)]:
  - @dorks/shared@0.3.2

## 0.1.5

### Patch Changes

- Updated dependencies [[`4e02eae`](https://github.com/handlemotion/dorks/commit/4e02eae751c2bb5f8aaf8ad42d0a06c2babd818e)]:
  - @dorks/shared@0.3.1

## 0.1.4

### Patch Changes

- [#678](https://github.com/handlemotion/dorks/pull/678) [`68e34a6`](https://github.com/handlemotion/dorks/commit/68e34a6701710f61b0ca801e4fb5dac47da2511a) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Chats on iPhone use the home page's composer and the system back button, with New tab beside the title. Threads fill the screen with phone-sized margins, the build picker matches the model picker, and dictation moves to the keyboard's own.

- [#682](https://github.com/handlemotion/dorks/pull/682) [`ebfe9d7`](https://github.com/handlemotion/dorks/commit/ebfe9d72dfa6e016ebd476c14f216d722e929f08) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - The iPhone home page opens again when a chat has no repository, instead of failing to render.

## 0.1.3

### Patch Changes

- [#628](https://github.com/handlemotion/dorks/pull/628) [`a6c8548`](https://github.com/handlemotion/dorks/commit/a6c854830c42dbaadb6f2212a1663d5c64a60c5e) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Images in iPhone chats open full screen: they grow out of the tapped thumbnail, swipe between images, pinch or double-tap to zoom, pull down to close, and share from the viewer.

## 0.1.2

### Patch Changes

- Updated dependencies [[`397688f`](https://github.com/handlemotion/dorks/commit/397688f18facd3e0e42849b97110b9129317ec02)]:
  - @dorks/shared@0.3.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620), [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011), [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad)]:
  - @dorks/shared@0.2.0
