---
"@dorks/desktop": patch
---

Verification is stricter and easier to set up: a run no longer passes when its requests only got 404s or 401s, a route your change broke with a 4xx fails the check, and pushing new commits to an open PR asks the agent to verify them. Agents can try a Verification plan in seconds with `verification_run` `check: true` before saving it.
