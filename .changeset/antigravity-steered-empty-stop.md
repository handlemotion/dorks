---
"@dorks/bridge": patch
"@dorks/desktop": patch
---

Antigravity workers finish steered turns and send a final reply

Messaging an Antigravity worker while it is working used to end its turn ten seconds later without an answer. Steered turns now run until they finish, and a turn that stops silently right after a tool call gets one prompt to finish and reply.
