# @dorks/core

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
