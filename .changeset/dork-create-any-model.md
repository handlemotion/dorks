---
"@dorks/shared": patch
"@dorks/desktop": patch
---

Dorks can start workers on any model you have connected

A coordinator can now start a worker on Neon 4, a Codex model or Claude by naming it. If that model's subscription is not connected, the worker is refused with the models you can run, instead of quietly running on another one.
