---
"@dorks/desktop": patch
"@dorks/shared": patch
---

Workers you open no longer wake your dork on every message

When you open a worker yourself or message a worker directly, your dork stays quiet instead of waking up to relay replies you already saw. Its reports wait until the next time you message the dork or another worker wakes it, so it stays caught up when you ask.
