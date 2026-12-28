---
"@dorks/desktop": patch
---

Long chats load older messages without getting stuck

Scrolling back through a chat with large tool outputs or diffs no longer hits a server memory limit that returns a 503 error. Failed older message loads now retry with backoff instead of resetting on each live update.
