---
"@dorks/bridge": patch
---

The PR-conflict check no longer counts a PR that already merged (for example with `gh stack merge`) as open, and only names conflicts in files the new branch itself changes.
