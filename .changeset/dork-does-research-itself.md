---
"@dorks/desktop": patch
"@dorks/shared": patch
---

A dork now does lookups, research, questions about a repository's code and write-ups itself, in its thread, instead of starting a worker: it reads the web and a repository, sends invisible research helpers, and shows a document it wrote as a card you can open. Workers are only for changes that end in a pull request.
