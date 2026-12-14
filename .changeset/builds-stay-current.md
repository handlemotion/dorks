---
"@dorks/desktop": patch
---

Builds rebuild after every lockfile change

A build now rebuilds about ten minutes after each merged pull request that changes a lockfile or toolchain file, where before it rebuilt at most once a day. While it waits, its status says Updating soon; Out of date now means the automatic rebuild is off or failed.

Headline: Fresher builds
