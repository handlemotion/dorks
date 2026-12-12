---
"@dorks/desktop": patch
"@dorks/core": patch
"@dorks/shared": patch
---

A worker whose turn dies restarts it, or says why it stopped

A worker that ran out of memory or lost its agent in the middle of a turn used to show as sleeping, with no message and no report to its coordinator. It now restarts the agent and carries on, up to twice. If that fails, the chat, the sidebar and the coordinator's report give the reason, such as "ran out of memory during a typecheck", and the next message starts it again.
