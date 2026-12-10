---
"@dorks/shared": patch
---

A worker's sandbox no longer fails to connect when the connection to the message stream drops for a moment: requests that are safe to repeat are sent again, up to three times.
