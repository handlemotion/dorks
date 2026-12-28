---
"@dorks/shared": patch
"@dorks/bridge": patch
---

Workers open other workers themselves instead of offloading

When a request belongs in another repository or on your computer, workers now start the right worker themselves with `dork_create` instead of telling you to open one. A Stop check catches replies that offload worker creation back to you.
