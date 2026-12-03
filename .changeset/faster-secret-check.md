---
"@dorks/desktop": patch
---

Image builds check for secrets much faster: the check no longer reads the machine's disk several times over through the sandbox's own mounts.
