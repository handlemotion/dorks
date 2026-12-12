---
"@dorks/desktop": patch
"@dorks/bridge": patch
"@dorks/shared": patch
---

Subagents stop showing as running after they end

A subagent cut off by a Stop or a restart used to stay in the chat as running, with its timer still counting. It now ends with its turn or its agent, so the status line lists only subagents that are really at work.
