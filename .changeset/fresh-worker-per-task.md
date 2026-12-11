---
"@dorks/bridge": patch
"@dorks/shared": patch
"@dorks/desktop": patch
---

Coordinators start a new worker for each new task

A coordinator now gives new work to a fresh worker instead of piling it onto one that has already run long, and keeps follow-ups on the same task with the worker that has them. A fresh worker starts with a small conversation, so each step costs far less of your usage.
