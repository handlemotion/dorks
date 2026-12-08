---
"@dorks/desktop": minor
"@dorks/shared": minor
---

Stacks in a chat's pull requests are now GitHub's own stacks (`gh stack`), not guessed from branch names. A PR opened by hand on another PR's branch no longer shows as a stack or offers "Merge stack". Merging a stack marks every PR it merged as merged, and the PRs show as merging while GitHub finishes.
