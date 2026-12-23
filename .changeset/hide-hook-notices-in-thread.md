---
"@dorks/web": patch
---

Keep PR and hook notices out of worker threads

Pull request, CI, and subscription notices no longer clutter the worker chat thread. Agents still receive them and wake up as before.
