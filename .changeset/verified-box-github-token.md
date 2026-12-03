---
"@dorks/desktop": patch
---

Agents no longer hit an invalid GitHub token mid-push: a box checks its token with GitHub before git or gh use it and swaps in a fresh one when GitHub has revoked it.
