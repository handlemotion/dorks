---
"@dorks/desktop": patch
---

Merge cards follow the pull request

A merge card in the chat now changes when its pull request does: it reads "#42 merged" or "closed" once that happens anywhere, including on GitHub, on another device or by a worker, and Merge is disabled with the reason when the pull request has a conflict, failing checks or new commits. Not now folds the card away and you can reopen it, and an older card for the same pull request stops asking once a newer one appears.
