---
"@dorks/desktop": patch
"@dorks/shared": patch
---

A guide rule no longer stops work when its model isn't connected

If your model guide says "Claude writes all code" and only Codex is connected, dorks start the worker on the best model you do have and tell you once that Claude isn't connected. The worker's card shows the same line with a Connect link until you connect it.
