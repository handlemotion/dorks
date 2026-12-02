---
"@dorks/desktop": patch
---

Open pull request tabs no longer use up GitHub's rate limit: unchanged PRs are re-read with conditional requests, and while a limit holds the tab says when to try again instead of GitHub's raw message.
