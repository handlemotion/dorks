---
"@dorks/desktop": patch
"@dorks/shared": patch
---

Workers stay quiet on pull request status changes

Pull requests turning green, getting a plain approval, closing, or merging no longer wake a worker just to repeat the update in chat. The shipping card attaches straight to the bottom of the worker's reply, and those updates arrive quietly the next time the worker wakes.
