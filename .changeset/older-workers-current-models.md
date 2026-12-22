---
"@dorks/desktop": patch
"@dorks/core": patch
---

Older workers run the newest Claude models after they wake

A worker made before a model update upgrades its Claude Code the next time it wakes, so it runs the same Opus and Sonnet as a new worker and its composer names that version.
