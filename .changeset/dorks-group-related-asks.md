---
"@dorks/desktop": patch
---

Dorks group small related asks into one worker

A dork used to start a worker for every new request, so five small changes to one screen became five workers and five pull requests. It now sends related asks to the worker already on that area, starts a new one for independent or large work, and answers plain questions itself.
