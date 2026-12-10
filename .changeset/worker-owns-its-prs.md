---
'@dorks/desktop': patch
---

A worker now owns the PRs it opens. CI, reviews, comments, merges and deploys on them wake the worker, not the dork that started it: the dork only watches them and hears the outcome in the worker's report. Dorks no longer relay those events to their workers or post a message for each one.
