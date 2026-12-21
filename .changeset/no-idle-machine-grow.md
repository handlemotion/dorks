---
"@dorks/bridge": patch
"@dorks/desktop": patch
---

Idle workers no longer grow to a larger machine

Workers only ask to grow while a turn is running, and the memory watcher keeps host swap in the calculation when user.slice still has headroom so background filesystem hydration on a 4 GB box does not trigger a resize to 8 GB.
