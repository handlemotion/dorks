# @dorks/core

## 0.2.0

### Minor Changes

- [#463](https://github.com/handlemotion/dorks/pull/463) [`4f09092`](https://github.com/handlemotion/dorks/commit/4f090926b17dcb22a563d0926a5c94ca2a4a6239) Thanks [@dorks-agents](https://github.com/apps/dorks-agents)! - Adds the modules the Dorks Cloud Worker shares with the server: `snapshot`, `boatSnapshots`, `skillRepo`, `skillSource`, `sentry`, `sentryWatch` and `github`. Removes the root entry (import a module, like `@dorks/core/boat`), `aad` and `unconfiguredBox`.

## 0.1.1

### Patch Changes

- [#270](https://github.com/handlemotion/dorks/pull/270) [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad) Thanks [@handlemotion](https://github.com/handlemotion)! - First npm release: `@dorks/core` (the server's runtime-neutral lifecycle reducer, Boat driver, secret envelopes, bridge auth, schedules, stream normalizer and notification renderer, moved out of `apps/server`) and `@dorks/shared`, built to `dist/` and checked to run on Cloudflare Workers.
- Updated dependencies [[`c758922`](https://github.com/handlemotion/dorks/commit/c7589229b3a99e5b127c2a1e8f635db226516620), [`1cd82bc`](https://github.com/handlemotion/dorks/commit/1cd82bc3b53105abc205ab0e346c3aeaadfae011), [`467b690`](https://github.com/handlemotion/dorks/commit/467b6908f69de241fce6a724657ebe717489faad)]:
  - @dorks/shared@0.2.0
