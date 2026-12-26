---
"@dorks/web": patch
---

Show one clean message when a worker hits a rate limit

Rate-limited turns now show only the single reply from the model instead of repeating it with two extra red error banners. When switching a worker to another runtime, queued messages also wait if configuration retries so they do not run on the old agent.
