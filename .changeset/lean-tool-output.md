---
"@dorks/bridge": patch
"@dorks/desktop": patch
---

Workers keep long command output out of their context

When a command prints more than 12,000 characters, a worker now sees the first 2 KB and reads the rest from a file as needed, so its later calls don't re-read the whole log. A task that reads twenty large files used about 64% less Claude usage in our benchmark.
