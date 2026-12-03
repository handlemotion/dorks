---
"@dorks/desktop": minor
---

Builds now notice when a merged pull request changes a lockfile or toolchain file and rebuild their image by themselves (at most once a day), so new sessions and verification start without installing what changed. Turn it off per build with "Rebuild when setup files change".
