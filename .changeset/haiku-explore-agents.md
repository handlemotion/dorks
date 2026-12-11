---
"@dorks/bridge": patch
"@dorks/desktop": patch
---

Search helpers run on Haiku, editing helpers on Sonnet

When a worker hands a search or read-only job to a helper agent, that helper now runs on Haiku, and planning helpers on Sonnet. Helpers that edit use Sonnet when the worker runs on Opus or Fable. Search work costs about a fifth of what it did on Opus.
