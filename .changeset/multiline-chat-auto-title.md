---
"@dorks/desktop": patch
"@dorks/mobile": patch
---

Multi-line chats get short generated titles

Starting a worker with a multi-line message used to save the first line as a custom title, which kept Dorks from replacing it with a short generated name. The first line still shows while the worker starts, and the generated name replaces it once the agent is ready.
