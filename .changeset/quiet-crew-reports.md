---
"@dorks/desktop": patch
---

Coordinators sleep through reports that need nothing from them

A worker that only answered PR comments, fixed CI or rebased no longer wakes its coordinator. The coordinator reads those reports the next time something does need it, and reports that arrive while it's busy are read together in one go. Each wake re-reads the coordinator's whole conversation, so this saves Claude usage on every crew.
