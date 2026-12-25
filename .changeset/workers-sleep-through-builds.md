---
"@dorks/desktop": patch
---

Workers sleep while a long build runs

A worker that only has a GitHub Actions run left to wait for can now go to sleep, and it wakes up when the run ends. Before, it stayed awake and kept using its machine and your plan until the build was done.
