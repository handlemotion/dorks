---
"@dorks/desktop": minor
"@dorks/core": minor
"@dorks/shared": minor
---

Workers move to a bigger machine when memory runs short

A worker on a small build could run out of memory during an install or a test run and lose its turn. Its machine now grows one size when memory runs short, the chat shows "Growing this machine to 8 GB…" while the turn waits and then carries on, and each build has a Grow on Demand switch with a Largest Size under Machine.
