---
"@dorks/desktop": patch
---

Shipping cards show right away on sleeping chats

Merging a pull request after its worker went to sleep used to hold the shipping card until something woke the worker. Shipping progress and merge cards now appear in the chat right away while the worker stays asleep.
